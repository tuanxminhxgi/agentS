// sitemaps.org url sets and indexes, with the Google News extension.
import { parseLooseDate } from '../dates.js';
import type { CandidateLink } from '../types.js';
import { SourceParseError } from './collect.js';
import { child, parseXml, resolveUrl, textOf, toArray } from './feed.js';

export function parseSitemap(
  xml: string,
  baseUrl: string,
  opts: { timeZone: string; now?: Date },
):
  | { kind: 'urlset'; entries: CandidateLink[] }
  | { kind: 'index'; sitemaps: { url: string; lastmod: Date | null }[] } {
  const document = parseXml(xml);
  const dateOf = (node: unknown) => parseLooseDate(textOf(node), opts);

  const index = child(document, 'sitemapindex');
  if (index !== undefined) {
    const sitemaps = toArray(child(index, 'sitemap')).flatMap((item) => {
      const url = resolveUrl(textOf(child(item, 'loc')), baseUrl);
      return url === null ? [] : [{ url, lastmod: dateOf(child(item, 'lastmod')) }];
    });
    return { kind: 'index', sitemaps };
  }

  const urlset = child(document, 'urlset');
  if (urlset === undefined) throw new SourceParseError('not a sitemap');
  const entries = toArray(child(urlset, 'url')).flatMap((item) => {
    const url = resolveUrl(textOf(child(item, 'loc')), baseUrl);
    if (url === null) return [];
    const news = child(item, 'news:news');
    const publishedAt = dateOf(child(news, 'news:publication_date')) ?? dateOf(child(item, 'lastmod'));
    return [{ url, title: textOf(child(news, 'news:title')), publishedAt }];
  });
  return { kind: 'urlset', entries };
}
