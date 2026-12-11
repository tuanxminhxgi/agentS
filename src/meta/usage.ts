// Meta's usage headers, and the waiting that keeps us below the limit all pages of the app share.
import { setTimeout as delay } from 'node:timers/promises';
import type { MetaConfig } from '../core/config/app-schema.js';
import { MetaRateLimitError } from './errors.js';

export interface UsageSnapshot {
  appPercent: number | null;
  businessPercent: number | null;
  pagePercent: number | null;
  regainAccessMinutes: number | null;
  /** The largest percentage seen in any header, 0 if none. */
  maxPercent: number;
}

const PERCENT_FIELDS = ['call_count', 'total_cputime', 'total_time'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function largest(entries: unknown[], fields: string[]): number | null {
  const values = entries
    .filter(isRecord)
    .flatMap((entry) => fields.map((field) => entry[field]))
    .filter((value) => typeof value === 'number');
  return values.length === 0 ? null : Math.max(...values);
}

export function parseUsageHeaders(headers: Headers): UsageSnapshot | null {
  const app = headers.get('x-app-usage');
  const business = headers.get('x-business-use-case-usage');
  const page = headers.get('x-page-usage');
  if (app === null && business === null && page === null) return null;

  // `{ "<business id>": [entry, ...], ... }`
  const parsed = parseJson(business);
  const businessEntries: unknown[] = isRecord(parsed) ? Object.values(parsed).flat() : [];

  const appPercent = largest([parseJson(app)], PERCENT_FIELDS);
  const businessPercent = largest(businessEntries, PERCENT_FIELDS);
  const pagePercent = largest([parseJson(page)], PERCENT_FIELDS);
  return {
    appPercent,
    businessPercent,
    pagePercent,
    regainAccessMinutes: largest(businessEntries, ['estimated_time_to_regain_access']),
    maxPercent: Math.max(0, appPercent ?? 0, businessPercent ?? 0, pagePercent ?? 0),
  };
}

export class UsageGovernor {
  readonly #cfg: MetaConfig['rateLimit'];
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  // A point in time, not a duration: time already spent elsewhere (a retry backoff) counts, and
  // a long block ends by itself even though no request is sent that could report lower usage.
  #blockedUntil = 0;
  #percent = 0;

  constructor(
    cfg: MetaConfig['rateLimit'],
    deps: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
  ) {
    this.#cfg = cfg;
    this.#sleep = deps.sleep ?? ((ms) => delay(ms));
    this.#now = deps.now ?? Date.now;
  }

  observe(s: UsageSnapshot | null): void {
    // Headers that could not be read say nothing, so they must not lift an earlier block.
    if (s === null || (s.appPercent ?? s.businessPercent ?? s.pagePercent) === null) return;
    this.#percent = s.maxPercent;
    this.#blockedUntil = this.#now() + this.#delayFor(s);
  }

  /** Returns the milliseconds waited. Throws, without waiting, when that would exceed `maxWaitMs`. */
  async waitBeforeRequest(): Promise<number> {
    const wait = Math.ceil(this.#blockedUntil - this.#now());
    if (wait <= 0) return 0;
    if (wait > this.#cfg.maxWaitMs) {
      throw new MetaRateLimitError(
        `Graph API rate-limit error: usage at ${this.#percent}% needs a wait of ${wait} ms, ` +
          `more than maxWaitMs ${this.#cfg.maxWaitMs}`,
        { retryAfterMs: wait },
      );
    }
    await this.#sleep(wait);
    return wait;
  }

  #delayFor(s: UsageSnapshot): number {
    const { slowDownAtPercent, stopAtPercent, slowDownMaxDelayMs, stopWaitMs } = this.#cfg;
    if (s.maxPercent >= stopAtPercent) {
      const minutes = s.regainAccessMinutes ?? 0;
      return minutes > 0 ? minutes * 60_000 : stopWaitMs;
    }
    if (s.maxPercent < slowDownAtPercent) return 0;
    const share = (s.maxPercent - slowDownAtPercent) / (stopAtPercent - slowDownAtPercent);
    return share * slowDownMaxDelayMs;
  }
}
