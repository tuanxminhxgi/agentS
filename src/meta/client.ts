// The one entry point to the Meta module: wires the HTTP client, the page tokens and the three
// capabilities, so that a caller can take only the one it needs.
import type { MetaConfig } from '../core/config/app-schema.js';
import type { LoadedConfig } from '../core/config/loader.js';
import type { PageId } from '../core/ids.js';
import type { Logger } from '../core/logger.js';
import { readSecret } from '../core/secrets.js';
import type { Db } from '../db/connection.js';
import { type MetaModerator, type PostComment, createMetaModerator, listComments } from './comments.js';
import { GraphClient } from './http.js';
import { type PageInsights, type PostInsights, getPageInsights, getPostInsights } from './insights.js';
import { type ManagedPage, type PageSyncReport, PageTokenStore, syncPages } from './pages.js';
import { type MetaPublisher, type PostStore, createMetaPublisher } from './publish.js';
import { type RemotePostStatus, getPostStatus, refreshPostStatus } from './status.js';
import { AccessToken } from './token.js';

export interface MetaReader {
  getPostStatus(fbPostId: string): Promise<RemotePostStatus>;
  refreshPostStatus(
    store: Pick<PostStore, 'updateRemoteStatus'>,
    pageId: PageId,
    fbPostId: string,
  ): Promise<RemotePostStatus & { updated: boolean }>;
  getPostInsights(fbPostId: string, metrics?: string[]): Promise<PostInsights>;
  getPageInsights(
    fbPageId: string,
    range: { since: Date; until: Date },
    metrics?: string[],
  ): Promise<PageInsights>;
  listComments(fbPostId: string, opts?: { since?: Date; limit?: number }): Promise<PostComment[]>;
}

export interface MetaClient {
  graph: GraphClient;
  pages: {
    list(): Promise<ManagedPage[]>;
    sync(db: Db, profiles: LoadedConfig['pages']): Promise<PageSyncReport>;
  };
  tokens: PageTokenStore;
  reader: MetaReader;
  publisher(store: PostStore): MetaPublisher;
  moderator: MetaModerator;
}

export function createMetaClient(opts: {
  config: MetaConfig;
  env: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  logger?: Logger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}): MetaClient {
  const { config, env, logger, sleep, now } = opts;
  const systemToken = new AccessToken(readSecret('META_SYSTEM_USER_TOKEN', env), 'system user');
  const graph = new GraphClient({
    config,
    appSecret: readSecret('META_APP_SECRET', env),
    fetch: opts.fetch,
    sleep,
    logger,
  });
  const tokens = new PageTokenStore(graph, systemToken);
  const read = { graph, tokens, config, now };

  return {
    graph,
    tokens,
    pages: {
      list: () => tokens.list(),
      sync: async (db, profiles) => syncPages(db, profiles, await tokens.list()),
    },
    reader: {
      getPostStatus: (fbPostId) => getPostStatus(read, fbPostId),
      refreshPostStatus: (store, pageId, fbPostId) =>
        refreshPostStatus({ ...read, store }, pageId, fbPostId),
      getPostInsights: (fbPostId, metrics) => getPostInsights(read, fbPostId, metrics),
      getPageInsights: (fbPageId, range, metrics) =>
        getPageInsights(read, fbPageId, range, metrics),
      listComments: (fbPostId, options) => listComments(read, fbPostId, options),
    },
    publisher: (store) => createMetaPublisher({ graph, tokens, store, config, now }),
    moderator: createMetaModerator(read),
  };
}
