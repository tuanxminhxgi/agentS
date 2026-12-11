// The Facebook pages the System User manages, and their page tokens. Tokens are kept in memory
// only: nothing here may put one in the DB, a log line or the sync report.
import type { LoadedConfig } from '../core/config/loader.js';
import type { PageId } from '../core/ids.js';
import type { Db } from '../db/connection.js';
import { upsertPage } from '../db/repositories/pages.js';
import { MetaPermissionError } from './errors.js';
import type { GraphClient } from './http.js';
import { AccessToken, type PageTokenProvider } from './token.js';

export interface ManagedPage {
  fbPageId: string;
  name: string;
  tasks: string[];
  /** `tasks` includes CREATE_CONTENT or MANAGE. */
  canPublish: boolean;
  token: AccessToken;
}

export interface PageSyncReport {
  matched: { key: PageId; fbPageId: string; remoteName: string; canPublish: boolean }[];
  noAccess: { key: PageId; fbPageId: string }[];
  unmapped: { fbPageId: string; name: string }[];
}

interface AccountRow {
  id: string;
  name: string;
  access_token?: string;
  tasks?: string[];
}

const PUBLISH_TASKS = ['CREATE_CONTENT', 'MANAGE'];

export async function listManagedPages(
  graph: GraphClient,
  systemToken: AccessToken,
  opts: { maxPages?: number } = {},
): Promise<ManagedPage[]> {
  const rows = await graph.getPaged<AccountRow>({
    path: '/me/accounts',
    token: systemToken,
    query: { fields: 'id,name,access_token,tasks', limit: 100 },
    maxItems: opts.maxPages ?? 500,
  });

  const managed: ManagedPage[] = [];
  for (const { id, name, access_token: value, tasks = [] } of rows) {
    if (!value) {
      graph.logger?.warn({ msg: 'meta.pages.no_token', fbPageId: id });
      continue;
    }
    managed.push({
      fbPageId: id,
      name,
      tasks,
      canPublish: tasks.some((task) => PUBLISH_TASKS.includes(task)),
      token: new AccessToken(value, `page ${id}`),
    });
  }
  return managed;
}

export class PageTokenStore implements PageTokenProvider {
  readonly #graph: GraphClient;
  readonly #systemToken: AccessToken;
  /** Shared by concurrent callers; kept until `invalidate()`. */
  #listing: Promise<ManagedPage[]> | null = null;

  constructor(graph: GraphClient, systemToken: AccessToken) {
    this.#graph = graph;
    this.#systemToken = systemToken;
  }

  async tokenFor(fbPageId: string): Promise<AccessToken> {
    const page = (await this.list()).find((candidate) => candidate.fbPageId === fbPageId);
    if (!page) {
      throw new MetaPermissionError(
        `no access token for Facebook page ${fbPageId}: the System User does not manage it`,
      );
    }
    return page.token;
  }

  list(): Promise<ManagedPage[]> {
    if (this.#listing) return this.#listing;

    const listing = listManagedPages(this.#graph, this.#systemToken);
    this.#listing = listing;
    // A failure is not cached: the next caller lists again.
    listing.catch(() => {
      if (this.#listing === listing) this.#listing = null;
    });
    return listing;
  }

  invalidate(): void {
    this.#listing = null;
  }
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function matchPages(
  profiles: LoadedConfig['pages'],
  managed: ManagedPage[],
): PageSyncReport {
  const byFbId = new Map(managed.map((page) => [page.fbPageId, page]));
  const report: PageSyncReport = { matched: [], noAccess: [], unmapped: [] };
  const mapped = new Set<string>();

  for (const { key, facebookPageId: fbPageId } of profiles.values()) {
    const page = byFbId.get(fbPageId);
    if (page) {
      mapped.add(fbPageId);
      report.matched.push({ key, fbPageId, remoteName: page.name, canPublish: page.canPublish });
    } else {
      report.noAccess.push({ key, fbPageId });
    }
  }
  for (const { fbPageId, name } of byFbId.values()) {
    if (!mapped.has(fbPageId)) report.unmapped.push({ fbPageId, name });
  }

  report.matched.sort((a, b) => compare(a.key, b.key));
  report.noAccess.sort((a, b) => compare(a.key, b.key));
  report.unmapped.sort((a, b) => compare(a.fbPageId, b.fbPageId));
  return report;
}

/** Records the matched pages. The profile, not Meta, says what a page is called. */
export async function syncPages(
  db: Db,
  profiles: LoadedConfig['pages'],
  managed: ManagedPage[],
): Promise<PageSyncReport> {
  const report = matchPages(profiles, managed);
  for (const { key, fbPageId } of report.matched) {
    // `matched` is built from `profiles`, so the key is there.
    const { name, niche } = profiles.get(key)!;
    await upsertPage(db, { id: key, fbPageId, name, niche });
  }
  return report;
}
