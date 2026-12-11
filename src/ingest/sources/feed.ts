// RSS 2.0 and Atom 1.0 feeds. The XML helpers here are shared with the other source readers.
import { XMLParser } from 'fast-xml-parser';

import { parseLooseDate } from '../dates.js';
import type { CandidateLink } from '../types.js';
import { SourceParseError } from './collect.js';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: false,
  parseTagValue: false,
  // Without this numeric references such as `&#233;` stay undecoded.
  htmlEntities: true,
});

export function parseXml(xml: string): unknown {
  try {
    return parser.parse(xml) as unknown;
  } catch (error) {
    throw new SourceParseError(`invalid XML: ${error instanceof Error ? error.message : 'unknown'}`);
  }
}

export function child(node: unknown, key: string): unknown {
  if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key)) return undefined;
  return (node as Record<string, unknown>)[key];
}

export function toArray(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? (value as unknown[]) : [value];
}

export function textOf(node: unknown): string | null {
  const first = toArray(node)[0];
  const value = typeof first === 'string' ? first : child(first, '#text');
  if (typeof value !== 'string') return null;
  return value.replace(/\s+/g, ' ').trim() || null;
}

/** Absolute http(s) URL, or null. */
export function resolveUrl(href: string | null | undefined, baseUrl: string): string | null {
  const value = href?.trim();
  if (!value || value.startsWith('#')) return null;
  try {
    const url = new URL(value, baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function atomHref(entry: unknown): string | null {
  const alternates = toArray(child(entry, 'link')).filter((link) => {
    const rel = child(link, '@_rel');
    return rel === undefined || rel === 'alternate';
  });
  const link = alternates.find((item) => child(item, '@_type') === 'text/html') ?? alternates[0];
  const href = child(link, '@_href');
  return typeof href === 'string' ? href : null;
}

export function parseFeed(
  xml: string,
  baseUrl: string,
  opts: { timeZone: string; now?: Date },
): CandidateLink[] {
  const document = parseXml(xml);
  const channel = child(child(document, 'rss'), 'channel');
  const atom = child(document, 'feed');
  if (channel === undefined && atom === undefined) {
    throw new SourceParseError('not an RSS or Atom feed');
  }

  const entries =
    channel !== undefined
      ? toArray(channel)
          .flatMap((node) => toArray(child(node, 'item')))
          .map((item) => ({
            href: textOf(child(item, 'link')),
            title: textOf(child(item, 'title')),
            dates: [child(item, 'pubDate'), child(item, 'dc:date')],
          }))
      : toArray(child(atom, 'entry')).map((entry) => ({
          href: atomHref(entry),
          title: textOf(child(entry, 'title')),
          dates: [child(entry, 'published'), child(entry, 'updated')],
        }));

  return entries.flatMap(({ href, title, dates }) => {
    const url = resolveUrl(href, baseUrl);
    if (url === null) return [];
    const publishedAt =
      dates.map((node) => parseLooseDate(textOf(node), opts)).find((date) => date !== null) ?? null;
    return [{ url, title, publishedAt }];
  });
}
