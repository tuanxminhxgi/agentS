// URL canonicalisation: one stable key for an article reached through tracking or fragment variants.
import { createHash } from 'node:crypto';

const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'zarsrc', 'zalo_source', '_ga']);

const paramName = (pair: string) => new URLSearchParams(pair).keys().next().value ?? '';

const isTracking = (name: string) => name.startsWith('utm_') || TRACKING_PARAMS.has(name);

export function normalizeUrl(url: string, base?: string): string {
  // WHATWG URL already lower-cases the scheme and host and drops default ports.
  const parsed = new URL(url, base);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError(`not an http(s) URL: ${url}`);
  }
  parsed.hash = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  // The raw pairs are kept: URLSearchParams would re-encode the values the site sent.
  parsed.search = parsed.search
    .slice(1)
    .split('&')
    .map((pair) => ({ pair, name: paramName(pair) }))
    .filter(({ pair, name }) => pair !== '' && !isTracking(name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ pair }) => pair)
    .join('&');
  return parsed.href;
}

export function urlHash(url: string): string {
  return createHash('sha256').update(normalizeUrl(url)).digest('hex');
}
