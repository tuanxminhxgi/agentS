import { randomBytes } from 'node:crypto';

export type PageId = string & { readonly __brand: 'PageId' };
export type RunId = string & { readonly __brand: 'RunId' };

const PAGE_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PAGE_ID_MAX_LENGTH = 64;

export function asPageId(value: string): PageId {
  if (value.length > PAGE_ID_MAX_LENGTH || !PAGE_ID_PATTERN.test(value)) {
    throw new TypeError(`invalid page id: ${JSON.stringify(value)}`);
  }
  return value as PageId;
}

/** `run-YYYYMMDD-HHMMSS-<6 hex>`, timestamp in UTC. */
export function newRunId(now: Date = new Date()): RunId {
  const [date, time] = now.toISOString().slice(0, 19).replace(/[-:]/g, '').split('T');
  return `run-${date}-${time}-${randomBytes(3).toString('hex')}` as RunId;
}
