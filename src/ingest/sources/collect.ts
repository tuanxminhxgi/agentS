// One source -> a bounded list of candidate article links. Everything is fetched through `PageFetcher`.
import type { IngestConfig } from '../../core/config/app-schema.js';
import { zonedTimeToUtc } from '../dates.js';
import type { CandidateLink, FetchOutcome, PageFetcher } from '../types.js';
import { parseFeed } from './feed.js';
import { parseListing } from './html-listing.js';
import { parseSitemap } from './sitemap.js';

export class SourceParseError extends Error {}

export type CollectWindow =
  | { mode: 'run'; now: Date }
  | { mode: 'backfill'; from: Date; to: Date };

export interface CollectSource {
  kind: 'rss' | 'sitemap' | 'html';
  url: string;
  maxItems?: number;
  selectors?: { item: string; link: string; title?: string; date?: string };
  archiveUrl?: string;
  etag?: string | null;
  lastModified?: string | null;
}

export type CollectResult =
  | { skipped: 'not-used-in-backfill' }
  | {
      fetch: {
        status: FetchOutcome['status'];
        reason?: string;
        etag: string | null;
        lastModified: string | null;
      };
      candidates: CandidateLink[];
      parseError?: string;
    };

interface Deps {
  fetcher: PageFetcher;
  config: IngestConfig;
  timeZone: string;
}

type Failure = Exclude<FetchOutcome, { status: 'ok' }>;
type Validators = { etag: string | null; lastModified: string | null };

const DAY_MS = 86_400_000;
const URL_MONTH = /(?<!\d)((?:19|20)\d{2})[-/](0[1-9]|1[0-2])(?!\d)/;

function bounds(deps: Deps, window: CollectWindow): { start: number; end: number } {
  if (window.mode === 'backfill') return { start: window.from.getTime(), end: window.to.getTime() };
  const end = window.now.getTime();
  return { start: end - deps.config.runLookbackDays * DAY_MS, end };
}

/** Candidates of one source, unique by URL and inside the window. Undated ones are kept. */
class Candidates {
  private readonly byUrl = new Map<string, CandidateLink>();

  constructor(
    private readonly deps: Deps,
    private readonly source: CollectSource,
    private readonly window: CollectWindow,
  ) {}

  add(links: CandidateLink[]): void {
    const { start, end } = bounds(this.deps, this.window);
    for (const link of links) {
      const time = link.publishedAt?.getTime();
      // Run mode has no upper limit: the date parser already rejects the future.
      const tooNew = this.window.mode === 'backfill' && time !== undefined && time > end;
      if (tooNew || (time !== undefined && time < start) || this.byUrl.has(link.url)) continue;
      this.byUrl.set(link.url, link);
    }
  }

  private get limit(): number {
    const { config } = this.deps;
    if (this.window.mode === 'backfill') return config.backfill.maxArticles;
    return this.source.maxItems ?? config.maxItemsPerSource;
  }

  /** Backfill stops fetching once it has enough. Run mode reads everything to find the newest. */
  get full(): boolean {
    return this.window.mode === 'backfill' && this.byUrl.size >= this.limit;
  }

  /** Newest first, undated last in source order. */
  list(): CandidateLink[] {
    const time = (link: CandidateLink) => link.publishedAt?.getTime() ?? -Infinity;
    return [...this.byUrl.values()]
      .sort((a, b) => (time(a) === time(b) ? 0 : time(b) - time(a)))
      .slice(0, this.limit);
  }
}

function failed(outcome: Failure, kept: Validators): CollectResult {
  return {
    fetch: {
      status: outcome.status,
      ...(outcome.status === 'not-modified' ? {} : { reason: outcome.reason }),
      ...kept,
    },
    candidates: [],
  };
}

function read(candidates: CandidateLink[], kept: Validators, parseError?: string): CollectResult {
  return {
    fetch: { status: 'ok', ...kept },
    candidates,
    ...(parseError === undefined ? {} : { parseError }),
  };
}

function parseErrorMessage(error: unknown): string {
  if (error instanceof SourceParseError) return error.message;
  throw error;
}

function parserOptions(deps: Deps, window: CollectWindow): { timeZone: string; now?: Date } {
  return { timeZone: deps.timeZone, ...(window.mode === 'run' ? { now: window.now } : {}) };
}

function listing(
  deps: Deps,
  source: CollectSource,
  window: CollectWindow,
  page: { text: string; finalUrl: string },
): CandidateLink[] {
  if (!source.selectors) throw new SourceParseError('html source without selectors');
  return parseListing(page.text, page.finalUrl, source.selectors, parserOptions(deps, window));
}

/** The calendar day of an instant in the time zone, as UTC midnight of that day. */
function localDay(date: Date, timeZone: string): number {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  return Date.parse(`${day}T00:00:00Z`);
}

/** One URL per day, month or year of the range, as the template asks. `{page}` is left in place. */
function archiveTemplates(
  template: string,
  window: { from: Date; to: Date },
  timeZone: string,
  max: number,
): string[] {
  const urls = new Set<string>();
  const last = localDay(window.to, timeZone);
  for (let day = localDay(window.from, timeZone); day <= last && urls.size < max; day += DAY_MS) {
    const iso = new Date(day).toISOString();
    urls.add(
      template
        .replaceAll('{yyyy}', iso.slice(0, 4))
        .replaceAll('{mm}', iso.slice(5, 7))
        .replaceAll('{dd}', iso.slice(8, 10)),
    );
  }
  return [...urls];
}

async function collectArchive(
  deps: Deps,
  source: CollectSource,
  archiveUrl: string,
  window: Extract<CollectWindow, { mode: 'backfill' }>,
  kept: Validators,
): Promise<CollectResult> {
  const max = deps.config.backfill.maxListingPages;
  const found = new Candidates(deps, source, window);
  let fetches = 0;
  let pagesRead = 0;
  let failure: Failure | undefined;

  for (const template of archiveTemplates(archiveUrl, window, deps.timeZone, max)) {
    const linked = new Set<string>();
    for (let page = 1; fetches < max && !found.full; page += 1) {
      fetches += 1;
      const url = template.replaceAll('{page}', String(page));
      const outcome = await deps.fetcher.fetchText(url, { accept: 'html' });
      if (outcome.status !== 'ok') {
        failure ??= outcome;
        break;
      }
      pagesRead += 1;

      let links: CandidateLink[];
      try {
        links = listing(deps, source, window, outcome);
      } catch (error) {
        // A bad selector fails the same way on every page.
        return read(found.list(), kept, parseErrorMessage(error));
      }
      // "New" ignores the date window: the first pages of a listing can all be newer than `to`.
      const fresh = links.filter((link) => !linked.has(link.url));
      for (const link of fresh) linked.add(link.url);
      found.add(fresh);
      if (!template.includes('{page}') || fresh.length === 0) break;
    }
  }

  if (pagesRead === 0 && failure) return failed(failure, kept);
  return read(found.list(), kept);
}

/** Child sitemaps that can hold entries of the window, newest first. */
function childSitemaps(
  deps: Deps,
  window: CollectWindow,
  sitemaps: { url: string; lastmod: Date | null }[],
): string[] {
  const { start, end } = bounds(deps, window);
  const monthStart = (year: number, month: number) =>
    zonedTimeToUtc({ year, month, day: 1 }, deps.timeZone).getTime();

  return sitemaps
    .flatMap(({ url, lastmod }) => {
      // A day of slack: a date-only `lastmod` parses as the start of that day.
      if (lastmod && lastmod.getTime() < start - DAY_MS) return [];
      const { pathname, search } = new URL(url);
      const match = URL_MONTH.exec(pathname + search);
      let from: number | null = null;
      if (match) {
        const year = Number(match[1]);
        const month = Number(match[2]);
        from = monthStart(year, month);
        const next = month === 12 ? monthStart(year + 1, 1) : monthStart(year, month + 1);
        if (from > end || next <= start) return [];
      }
      return [{ url, age: lastmod?.getTime() ?? from ?? Infinity }];
    })
    .sort((a, b) => (a.age === b.age ? 0 : b.age - a.age))
    .slice(0, deps.config.backfill.maxListingPages)
    .map(({ url }) => url);
}

async function collectIndex(
  deps: Deps,
  source: CollectSource,
  window: CollectWindow,
  sitemaps: { url: string; lastmod: Date | null }[],
  kept: Validators,
): Promise<CollectResult> {
  const found = new Candidates(deps, source, window);
  let sitemapsRead = 0;
  let failure: Failure | undefined;
  let parseError: string | undefined;

  for (const url of childSitemaps(deps, window, sitemaps)) {
    if (found.full) break;
    const outcome = await deps.fetcher.fetchText(url, { accept: 'xml' });
    if (outcome.status !== 'ok') {
      failure ??= outcome;
      continue;
    }
    sitemapsRead += 1;
    try {
      const parsed = parseSitemap(outcome.text, outcome.finalUrl, parserOptions(deps, window));
      // One level only: an index inside an index is not followed.
      if (parsed.kind === 'urlset') found.add(parsed.entries);
    } catch (error) {
      parseError ??= `${url}: ${parseErrorMessage(error)}`;
    }
  }

  if (sitemapsRead === 0 && failure) return failed(failure, kept);
  return read(found.list(), kept, parseError);
}

export async function collectCandidates(
  deps: { fetcher: PageFetcher; config: IngestConfig; timeZone: string },
  source: CollectSource,
  window: CollectWindow,
): Promise<CollectResult> {
  const stored = { etag: source.etag ?? null, lastModified: source.lastModified ?? null };
  const none = { etag: null, lastModified: null };

  if (window.mode === 'backfill') {
    if (source.kind === 'html' && source.archiveUrl !== undefined) {
      return collectArchive(deps, source, source.archiveUrl, window, stored);
    }
    if (source.kind !== 'sitemap') return { skipped: 'not-used-in-backfill' };
  }

  // Backfill needs the full document, and must leave the run mode's validators as they are.
  const outcome = await deps.fetcher.fetchText(source.url, {
    ...(window.mode === 'run' ? stored : {}),
    accept: source.kind === 'html' ? 'html' : 'xml',
  });
  if (outcome.status !== 'ok') return failed(outcome, stored);
  const fresh =
    window.mode === 'run'
      ? { etag: outcome.etag, lastModified: outcome.lastModified }
      : stored;

  const found = new Candidates(deps, source, window);
  try {
    if (source.kind === 'rss') {
      found.add(parseFeed(outcome.text, outcome.finalUrl, parserOptions(deps, window)));
    } else if (source.kind === 'html') {
      found.add(listing(deps, source, window, outcome));
    } else {
      const parsed = parseSitemap(outcome.text, outcome.finalUrl, parserOptions(deps, window));
      if (parsed.kind === 'index') {
        // No validators for an index: its children change while the index itself may not.
        const kept = window.mode === 'run' ? none : stored;
        return await collectIndex(deps, source, window, parsed.sitemaps, kept);
      }
      found.add(parsed.entries);
    }
  } catch (error) {
    // No new validators either, so an unreadable document is fetched in full next time.
    return read([], window.mode === 'run' ? none : stored, parseErrorMessage(error));
  }
  return read(found.list(), fresh);
}
