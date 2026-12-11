// The one way ingestion reads the web: robots.txt first, one request per host at a time with a pause
// between them, bounded time and size. A transport problem is a `FetchOutcome`, never a throw.
import type { IngestConfig } from '../../core/config/app-schema.js';
import type { Logger } from '../../core/logger.js';
import type { FetchOutcome, PageFetcher } from '../types.js';
import { decodeText, readCapped } from './decode.js';
import { RobotsCache } from './robots.js';

export interface PoliteFetcher extends PageFetcher {
  stats(): { requests: number; byHost: Record<string, number>; blocked: number };
}

const ACCEPT = {
  html: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
  xml: 'application/rss+xml,application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.1',
};
const CONTENT_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'application/xml',
  'text/xml',
  'application/rss+xml',
  'application/atom+xml',
  'text/plain',
]);
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const BACKOFF_STATUS = new Set([429, 503]);

type FetchOptions = NonNullable<Parameters<PageFetcher['fetchText']>[1]>;
type BlockedReason = Extract<FetchOutcome, { status: 'blocked' }>['reason'];
type ErrorReason = Extract<FetchOutcome, { status: 'error' }>['reason'];

interface Host {
  /** The end of the queue: the next request starts after this settles. */
  queue: Promise<unknown>;
  lastEnd: number | null;
  delayMs: number;
  backedOff: boolean;
}

/** `body` is null when it was not wanted and so never read. */
type Reply =
  | { status: number; headers: Headers; body: Awaited<ReturnType<typeof readCapped>> | null }
  | 'timeout'
  | 'network'
  | 'host-backoff';

/** An absolute http(s) URL, or null. Other schemes (`data:`, `file:`) are never fetched. */
function httpUrl(href: string, base?: URL): URL | null {
  try {
    const url = new URL(href, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function redirectTarget(status: number, headers: Headers, from: URL): URL | null {
  const location = headers.get('location');
  return REDIRECT_STATUS.has(status) && location !== null ? httpUrl(location, from) : null;
}

function acceptedType(contentType: string | null): boolean {
  const type = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  return type === '' || CONTENT_TYPES.has(type);
}

export function createPoliteFetcher(opts: {
  config: IngestConfig;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logger?: Logger;
}): PoliteFetcher {
  const { config, logger } = opts;
  const send = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const hosts = new Map<string, Host>();
  const sent = new Map<string, number>();
  let blocked = 0;

  function hostOf(url: URL): Host {
    let host = hosts.get(url.host);
    if (!host) {
      host = {
        queue: Promise.resolve(),
        lastEnd: null,
        delayMs: config.domainDelayMs,
        backedOff: false,
      };
      hosts.set(url.host, host);
    }
    return host;
  }

  function requestHeaders(options: FetchOptions): Record<string, string> {
    return {
      'User-Agent': config.userAgent,
      Accept: ACCEPT[options.accept ?? 'html'],
      'Accept-Language': 'vi,en;q=0.7',
      ...(options.etag ? { 'If-None-Match': options.etag } : {}),
      ...(options.lastModified ? { 'If-Modified-Since': options.lastModified } : {}),
    };
  }

  // An injected sleep also drives the timeout, so tests never wait on a real timer.
  function deadline(): AbortSignal {
    if (!opts.sleep) return AbortSignal.timeout(config.requestTimeoutMs);
    const controller = new AbortController();
    void opts.sleep(config.requestTimeoutMs).then(() => controller.abort());
    return controller.signal;
  }

  async function exchange(
    url: URL,
    headers: Record<string, string>,
    wanted: (response: Response) => boolean,
  ): Promise<Reply> {
    const startedAt = now();
    const signal = deadline();
    sent.set(url.host, (sent.get(url.host) ?? 0) + 1);

    let reply: Reply;
    try {
      const response = await send(url.href, { headers, redirect: 'manual', signal });
      let body = null;
      if (wanted(response)) body = await readCapped(response.body, config.maxResponseBytes);
      else void response.body?.cancel().catch(() => undefined);
      reply = { status: response.status, headers: response.headers, body };
    } catch {
      reply = signal.aborted ? 'timeout' : 'network';
    }

    const status = typeof reply === 'string' ? reply : reply.status;
    logger?.debug({ host: url.host, status, ms: now() - startedAt }, 'fetch');
    return reply;
  }

  /** One request, in its host's turn and after the host's pause. */
  function queued(
    url: URL,
    headers: Record<string, string>,
    wanted: (response: Response) => boolean,
  ): Promise<Reply> {
    const host = hostOf(url);
    const turn = host.queue.then(async (): Promise<Reply> => {
      if (host.backedOff) return 'host-backoff';
      if (host.lastEnd !== null) {
        const wait = host.lastEnd + host.delayMs - now();
        if (wait > 0) await sleep(wait);
      }
      const reply = await exchange(url, headers, wanted);
      host.lastEnd = now();
      if (typeof reply !== 'string' && BACKOFF_STATUS.has(reply.status)) {
        host.backedOff = true;
        logger?.warn({ host: url.host, status: reply.status }, 'host backed off');
      }
      return reply;
    });
    host.queue = turn.catch(() => undefined);
    return turn;
  }

  const robots = new RobotsCache({
    agent: config.robotsAgent,
    async load(robotsUrl) {
      let url = new URL(robotsUrl);
      for (let hops = 0; ; hops += 1) {
        const reply = await queued(url, requestHeaders({}), (response) => response.ok);
        if (typeof reply === 'string') return { status: 'unreachable' };

        const next = redirectTarget(reply.status, reply.headers, url);
        if (next && hops < config.maxRedirects) {
          url = next;
          continue;
        }
        if (reply.status < 200 || reply.status >= 300) return { status: reply.status, text: '' };
        // A file too big to read may hold rules we would miss, so the origin stays closed.
        if (!reply.body?.ok) return { status: 'unreachable' };
        const text = decodeText(reply.body.bytes, reply.headers.get('content-type'));
        return { status: reply.status, text };
      }
    },
  });

  /** Why this URL must not be requested, or null. */
  async function refusal(url: URL): Promise<BlockedReason | null> {
    const host = hostOf(url);
    if (host.backedOff) return 'host-backoff';
    const verdict = await robots.check(url.href);
    if (!verdict.allowed) return verdict.reason;
    const crawlDelayMs = verdict.crawlDelayMs ?? 0;
    if (crawlDelayMs > config.maxCrawlDelayMs) return 'crawl-delay-too-long';
    host.delayMs = Math.max(host.delayMs, crawlDelayMs);
    return null;
  }

  /** Follows redirects; every hop is checked and queued like a first request. */
  async function follow(url: string, options: FetchOptions): Promise<FetchOutcome> {
    const failed = (reason: ErrorReason, httpStatus: number | null = null): FetchOutcome => ({
      status: 'error',
      url,
      reason,
      httpStatus,
    });
    let current = httpUrl(url);
    if (!current) return failed('network');
    const headers = requestHeaders(options);

    for (let hops = 0; ; hops += 1) {
      const reason = await refusal(current);
      if (reason) return { status: 'blocked', url, reason };

      const reply = await queued(
        current,
        headers,
        (response) => response.ok && acceptedType(response.headers.get('content-type')),
      );
      if (reply === 'host-backoff') return { status: 'blocked', url, reason: reply };
      if (reply === 'timeout' || reply === 'network') return failed(reply);

      const { status } = reply;
      if (status === 304) return { status: 'not-modified', url };
      const next = redirectTarget(status, reply.headers, current);
      if (next) {
        if (hops >= config.maxRedirects) return failed('too-many-redirects', status);
        current = next;
        continue;
      }
      if (status < 200 || status >= 300) return failed('http', status);

      const contentType = reply.headers.get('content-type');
      if (!acceptedType(contentType)) return failed('unsupported-content-type', status);
      if (!reply.body?.ok) return failed('too-large', status);
      return {
        status: 'ok',
        url,
        finalUrl: current.href,
        httpStatus: status,
        contentType,
        text: decodeText(reply.body.bytes, contentType),
        etag: reply.headers.get('etag'),
        lastModified: reply.headers.get('last-modified'),
      };
    }
  }

  return {
    async fetchText(url, options = {}) {
      const outcome = await follow(url, options);
      if (outcome.status === 'blocked') blocked += 1;
      return outcome;
    },
    stats: () => ({
      requests: [...sent.values()].reduce((sum, count) => sum + count, 0),
      byHost: Object.fromEntries(sent),
      blocked,
    }),
  };
}
