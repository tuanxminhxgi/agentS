// One page, start to finish: sources -> candidates -> fetched, extracted, deduplicated, stored
// articles -> triage. Safe to re-run: every handled URL is recorded and never fetched again.
import type { AppConfig } from '../core/config/app-schema.js';
import type { PageProfile } from '../core/config/page-schema.js';
import type { PageId, RunId } from '../core/ids.js';
import { withContext, type Logger } from '../core/logger.js';
import type { Db } from '../db/connection.js';
import { insertArticle, recentFingerprints } from '../db/repositories/articles.js';
import { appendEvent } from '../db/repositories/events.js';
import { markSeen, seenUrlHashes } from '../db/repositories/ingest-seen.js';
import { getPage, upsertPage } from '../db/repositories/pages.js';
import {
  listSources,
  recordFetch,
  syncSources,
  type SourceRow,
  type SourceSpec,
} from '../db/repositories/sources.js';
import type { LlmGateway } from '../llm/types.js';
import { findNearDuplicate, simhash64 } from './dedupe.js';
import { extractArticle } from './extract.js';
import { collectCandidates, type CollectSource, type CollectWindow } from './sources/collect.js';
import { triagePending, type TriageCounts } from './triage-pending.js';
import type { CandidateLink, IngestOrigin, PageFetcher } from './types.js';
import { urlHash } from './url.js';

export type IngestMode = { mode: 'run' } | { mode: 'backfill'; from: Date; to: Date };

export interface IngestDeps {
  db: Db;
  fetcher: PageFetcher;
  /** `null`: nothing is triaged. */
  llm: LlmGateway | null;
  app: AppConfig;
  runId: RunId;
  logger?: Logger;
  now?: () => Date;
}

export interface IngestReport {
  pageId: PageId;
  runId: RunId;
  mode: 'run' | 'backfill';
  sources: {
    url: string;
    kind: string;
    status: string;
    reason?: string;
    candidates: number;
  }[];
  /** Links found by all sources, before any filtering. */
  candidates: number;
  /** Links an earlier run already handled. */
  alreadySeen: number;
  /** Article pages that robots.txt or a host back-off kept us from requesting. */
  blocked: number;
  fetchErrors: number;
  /** Pages dropped by reason: `paywalled`, `too-short`, `not-article`, `date-unknown`, `out-of-range`. */
  skipped: Record<string, number>;
  duplicates: { url: number; text: number };
  inserted: number;
  triage: TriageCounts | null;
}

type Profile = PageProfile & { key: PageId };
type SourceEntry = Profile['sources'][number];

function sourceSpec(source: SourceEntry): SourceSpec {
  const { kind, url, enabled, ...settings } = source;
  return { kind, url, enabled, settings };
}

function collectSource(
  source: SourceEntry,
  row: SourceRow | undefined,
  mode: IngestMode,
): CollectSource {
  return {
    kind: source.kind,
    url: source.url,
    ...(source.maxItems === undefined ? {} : { maxItems: source.maxItems }),
    ...(source.kind === 'html'
      ? {
          selectors: source.selectors,
          ...(source.archiveUrl === undefined ? {} : { archiveUrl: source.archiveUrl }),
        }
      : {}),
    // Backfill needs whole documents, so it sends no validators.
    ...(mode.mode === 'run'
      ? { etag: row?.etag ?? null, lastModified: row?.lastModified ?? null }
      : {}),
  };
}

function hashOf(url: string): string | null {
  try {
    return urlHash(url);
  } catch {
    return null;
  }
}

async function ensurePage(db: Db, profile: Profile): Promise<void> {
  if (await getPage(db, profile.key)) return;
  await upsertPage(db, {
    id: profile.key,
    fbPageId: profile.facebookPageId,
    name: profile.name,
    niche: profile.niche,
  });
}

export async function ingestPage(
  deps: IngestDeps,
  profile: Profile,
  mode: IngestMode,
  opts: { triage?: boolean } = {},
): Promise<IngestReport> {
  const { db, fetcher, app, runId } = deps;
  const pageId = profile.key;
  const config = app.ingest;
  const now = deps.now ?? (() => new Date());
  const log = deps.logger
    ? withContext(deps.logger, { pageId, runId, stage: 'ingest' })
    : undefined;
  const origin: IngestOrigin = mode.mode;

  const report: IngestReport = {
    pageId,
    runId,
    mode: mode.mode,
    sources: [],
    candidates: 0,
    alreadySeen: 0,
    blocked: 0,
    fetchErrors: 0,
    skipped: {},
    duplicates: { url: 0, text: 0 },
    inserted: 0,
    triage: null,
  };
  const skip = (reason: string) => {
    report.skipped[reason] = (report.skipped[reason] ?? 0) + 1;
  };

  await ensurePage(db, profile);
  await syncSources(db, pageId, profile.sources.map(sourceSpec));
  const rows = new Map(
    (await listSources(db, pageId, { enabledOnly: true })).map((r) => [r.url, r]),
  );

  const startedAt = now();
  const window: CollectWindow =
    mode.mode === 'run'
      ? { mode: 'run', now: startedAt }
      : { mode: 'backfill', from: mode.from, to: mode.to };
  const lookbackStart = new Date(startedAt.getTime() - config.dedupe.lookbackDays * 86_400_000);
  // Fingerprints of this page's stored articles, plus every article inserted by this run.
  let fingerprints: { id: string; fingerprint: string }[] | null = null;
  // URL hashes met in this run (candidate or canonical), so a repeat is never fetched twice.
  const metThisRun = new Set<string>();

  async function handleCandidate(
    link: CandidateLink,
    hash: string,
    sourceId: string,
  ): Promise<void> {
    const fetched = await fetcher.fetchText(link.url, { accept: 'html' });
    if (fetched.status === 'blocked') {
      report.blocked += 1;
      return;
    }
    if (fetched.status !== 'ok') {
      // Not marked seen: the next run tries again.
      report.fetchErrors += 1;
      return;
    }

    const extracted = extractArticle(fetched.text, {
      url: fetched.finalUrl,
      minTextChars: config.minTextChars,
      timeZone: app.timezone,
      hint: { title: link.title, publishedAt: link.publishedAt },
      now: startedAt,
    });
    if (!extracted.ok) {
      skip(extracted.reason);
      await markSeen(db, pageId, {
        urlHash: hash,
        url: link.url,
        outcome: 'skipped',
        reason: extracted.reason,
      });
      return;
    }
    const { article } = extracted;

    if (mode.mode === 'backfill') {
      // An undated page is not old news and not fresh news either.
      const time =
        article.dateUnknown || !article.publishedAt ? null : article.publishedAt.getTime();
      const reason =
        time === null
          ? 'date-unknown'
          : time < mode.from.getTime() || time > mode.to.getTime()
            ? 'out-of-range'
            : null;
      if (reason) {
        skip(reason);
        await markSeen(db, pageId, {
          urlHash: hash,
          url: link.url,
          outcome: 'skipped',
          reason,
        });
        return;
      }
    }

    const canonicalHash = urlHash(article.canonicalUrl);
    const handled = async (
      outcome: 'inserted' | 'duplicate',
      articleId: string | null,
    ): Promise<void> => {
      for (const seen of new Set([hash, canonicalHash])) {
        metThisRun.add(seen);
        await markSeen(db, pageId, {
          urlHash: seen,
          url: link.url,
          outcome,
          articleId,
        });
      }
    };

    // The page says it is another URL that was already handled.
    if (
      canonicalHash !== hash &&
      (metThisRun.has(canonicalHash) ||
        (await seenUrlHashes(db, pageId, [canonicalHash])).has(canonicalHash))
    ) {
      report.duplicates.url += 1;
      await handled('duplicate', null);
      return;
    }

    fingerprints ??= await recentFingerprints(db, pageId, lookbackStart);
    const fingerprint = simhash64(article.text, {
      shingleWords: config.dedupe.shingleWords,
    });
    const near = findNearDuplicate(fingerprint, fingerprints, config.dedupe.maxHammingDistance);
    if (near) {
      report.duplicates.text += 1;
      await handled('duplicate', near.id);
      return;
    }

    const stored = await insertArticle(db, pageId, {
      sourceId,
      url: article.url,
      canonicalUrl: article.canonicalUrl,
      urlHash: canonicalHash,
      title: article.title,
      author: article.author,
      publishedAt: article.publishedAt,
      dateUnknown: article.dateUnknown,
      language: article.language,
      body: article.text,
      fingerprint,
      origin,
    });
    if (!stored.inserted) {
      report.duplicates.url += 1;
      await handled('duplicate', stored.existingId);
      return;
    }
    fingerprints.push({ id: stored.id, fingerprint });
    report.inserted += 1;
    await handled('inserted', stored.id);
  }

  for (const source of profile.sources) {
    const row = rows.get(source.url);
    if (!source.enabled || !row) continue;

    const result = await collectCandidates(
      { fetcher, config, timeZone: app.timezone },
      collectSource(source, row, mode),
      window,
    );

    if ('skipped' in result) {
      report.sources.push({
        url: source.url,
        kind: source.kind,
        status: result.skipped,
        candidates: 0,
      });
      continue;
    }

    const { fetch, candidates, parseError } = result;
    const reason = fetch.reason ?? parseError;
    // An unreadable document is recorded as fetched (it carries no validators, see collect.ts).
    // Backfill sent no validators, so what it got back says nothing: keep the run mode's.
    await recordFetch(db, pageId, row.id, {
      status: fetch.status,
      etag: mode.mode === 'run' ? fetch.etag : (row.etag ?? null),
      lastModified: mode.mode === 'run' ? fetch.lastModified : (row.lastModified ?? null),
      error: reason ?? null,
      at: now(),
    });
    report.sources.push({
      url: source.url,
      kind: source.kind,
      status: parseError === undefined ? fetch.status : 'parse-error',
      ...(reason === undefined ? {} : { reason }),
      candidates: candidates.length,
    });
    report.candidates += candidates.length;

    const hashes = candidates.map((link) => hashOf(link.url));
    const seen = await seenUrlHashes(
      db,
      pageId,
      hashes.filter((h): h is string => h !== null),
    );
    for (const [index, link] of candidates.entries()) {
      const hash = hashes[index];
      if (hash === null || hash === undefined) {
        skip('invalid-url');
      } else if (seen.has(hash)) {
        report.alreadySeen += 1;
      } else if (metThisRun.has(hash)) {
        report.duplicates.url += 1;
      } else {
        metThisRun.add(hash);
        await handleCandidate(link, hash, row.id);
      }
    }
  }

  if (opts.triage !== false && deps.llm && config.triage.enabled) {
    report.triage = await triagePending(
      { db, llm: deps.llm, runId, ...(deps.logger ? { logger: log } : {}) },
      profile,
      {
        maxPerRun: config.triage.maxPerRun,
        maxBodyChars: config.triage.maxBodyChars,
      },
    );
  }

  await appendEvent(db, {
    pageId,
    runId,
    type: `ingest.${mode.mode}`,
    stage: 'ingest',
    payload: { ...report },
  });
  log?.info(
    {
      inserted: report.inserted,
      duplicates: report.duplicates,
      blocked: report.blocked,
      fetchErrors: report.fetchErrors,
    },
    'ingest finished',
  );
  return report;
}
