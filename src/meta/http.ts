// The one HTTP path to the Graph API: authentication, error mapping, retry and throttling.
// Nothing here may put a token in a URL, a log line or an error message.
import type { MetaConfig } from '../core/config/app-schema.js';
import type { Logger } from '../core/logger.js';
import {
  type MetaError,
  MetaRateLimitError,
  MetaTransientError,
  isRetryable,
  mapGraphError,
  transientFromNetwork,
} from './errors.js';
import { withRetry } from './retry.js';
import { type AccessToken, appSecretProof } from './token.js';
import { UsageGovernor, type UsageSnapshot, parseUsageHeaders } from './usage.js';

export type RetryMode = 'safe' | 'rate-limit-only' | 'none';

export interface GraphRequest {
  method: 'GET' | 'POST' | 'DELETE';
  /** Starts with '/', without the API version and without a query string. */
  path: string;
  token: AccessToken;
  query?: Record<string, string | number | boolean>;
  form?: Record<string, string> | FormData;
  /** Default: GET 'safe', POST and DELETE 'rate-limit-only'. */
  retry?: RetryMode;
}

export interface GraphClientOptions {
  config: MetaConfig;
  appSecret: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  logger?: Logger;
}

interface ListPage<T> {
  data?: T[];
  paging?: { cursors?: { after?: string }; next?: string };
}

const RETRY_ON: Record<RetryMode, (e: unknown) => boolean> = {
  safe: isRetryable,
  'rate-limit-only': (e) => e instanceof MetaRateLimitError,
  none: () => false,
};

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function hasError(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'error' in body;
}

/** Meta may echo request values in an error message. */
function scrub(error: MetaError, secrets: string[]): MetaError {
  const clean = (text: string) =>
    secrets.reduce((result, secret) => result.replaceAll(secret, '[REDACTED]'), text);
  error.message = clean(error.message);
  if (error.stack !== undefined) error.stack = clean(error.stack);
  return error;
}

export class GraphClient {
  readonly usage: UsageGovernor;
  readonly #config: MetaConfig;
  readonly #appSecret: string;
  readonly #fetch: typeof fetch;
  readonly #sleep: ((ms: number) => Promise<void>) | undefined;
  readonly #random: (() => number) | undefined;
  readonly #logger: Logger | undefined;

  constructor(opts: GraphClientOptions) {
    if (opts.appSecret === '') throw new TypeError('empty app secret');
    this.#config = opts.config;
    this.#appSecret = opts.appSecret;
    this.#fetch = opts.fetch ?? fetch;
    this.#sleep = opts.sleep;
    this.#random = opts.random;
    this.#logger = opts.logger;
    this.usage = new UsageGovernor(opts.config.rateLimit, { sleep: opts.sleep });
  }

  /** For the code built on this client, so that its warnings go where the request log goes. */
  get logger(): Logger | undefined {
    return this.#logger;
  }

  async request<T>(req: GraphRequest): Promise<T> {
    if (!req.path.startsWith('/') || /[?#]/.test(req.path)) {
      throw new TypeError('a Graph path starts with "/" and has no query string');
    }
    const retryOn = RETRY_ON[req.retry ?? (req.method === 'GET' ? 'safe' : 'rate-limit-only')];
    const { maxWaitMs } = this.#config.rateLimit;
    const body = await withRetry((attempt) => this.#send(req, attempt), {
      policy: this.#config.retry,
      // A block longer than we are willing to wait goes to the caller instead of being slept.
      retryOn: (e) =>
        retryOn(e) && !(e instanceof MetaRateLimitError && (e.retryAfterMs ?? 0) > maxWaitMs),
      sleep: this.#sleep,
      random: this.#random,
    });
    return body as T;
  }

  /** Pages with `cursors.after`. `paging.next` only says that there is more: it contains the token. */
  async getPaged<T>(
    req: Omit<GraphRequest, 'method' | 'form'> & { maxItems?: number },
  ): Promise<T[]> {
    const { maxItems = 1000, ...rest } = req;
    const items: T[] = [];
    let after: string | undefined;
    while (items.length < maxItems) {
      const page = await this.request<ListPage<T>>({
        ...rest,
        method: 'GET',
        query: after === undefined ? rest.query : { ...rest.query, after },
      });
      if (!Array.isArray(page.data)) {
        throw new MetaTransientError('Graph API transient error: list response without data');
      }
      items.push(...page.data);
      const next = page.paging?.cursors?.after;
      if (!page.paging?.next || !next || next === after) break;
      after = next;
    }
    return items.slice(0, maxItems);
  }

  async #send(req: GraphRequest, attempt: number): Promise<unknown> {
    await this.usage.waitBeforeRequest();

    const { baseUrl, graphApiVersion, requestTimeoutMs } = this.#config;
    const proof = appSecretProof(req.token, this.#appSecret);
    const url = new URL(`${baseUrl}/${graphApiVersion}${req.path}`);
    for (const [name, value] of Object.entries(req.query ?? {})) {
      url.searchParams.set(name, String(value));
    }
    url.searchParams.set('appsecret_proof', proof);

    const started = Date.now();
    let status: number | null = null;
    let usage: UsageSnapshot | null = null;
    let text: string;
    try {
      const doFetch = this.#fetch;
      const response = await doFetch(url, {
        method: req.method,
        headers: { authorization: `Bearer ${req.token.reveal()}` },
        body:
          req.form === undefined || req.form instanceof FormData
            ? req.form
            : new URLSearchParams(req.form),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      status = response.status;
      usage = parseUsageHeaders(response.headers);
      this.usage.observe(usage);
      text = await response.text();
    } catch (cause) {
      throw transientFromNetwork(cause);
    } finally {
      this.#logger?.debug({
        msg: 'meta.request',
        method: req.method,
        path: req.path,
        status,
        ms: Date.now() - started,
        attempt,
        usagePercent: usage?.maxPercent ?? null,
      });
    }

    const body = parseBody(text);
    const ok = status >= 200 && status < 300;
    if (!ok || hasError(body)) {
      const error = mapGraphError({ httpStatus: status, body, usage: usage ?? undefined });
      throw scrub(error, [req.token.reveal(), this.#appSecret, proof]);
    }
    // Meta accepted the request but the answer is lost: the outcome of a write is unknown.
    if (body === undefined) {
      throw new MetaTransientError(`Graph API transient error: unreadable body, HTTP ${status}`, {
        httpStatus: status,
      });
    }
    return body;
  }
}
