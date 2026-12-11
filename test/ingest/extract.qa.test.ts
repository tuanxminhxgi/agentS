// QA edge cases for T-025 that the developer tests do not cover.
import { describe, expect, it } from 'vitest';

import { extractArticle } from '../../src/ingest/extract.js';
import { normalizeUrl, urlHash } from '../../src/ingest/url.js';

const url = 'https://news.example.test/tin/bai-1.html';
const opts = {
  url,
  minTextChars: 400,
  timeZone: 'Asia/Ho_Chi_Minh',
  now: new Date('2024-12-10T00:00:00Z'),
};

const SENTENCE = 'Người dân trong khu phố cùng nhau dọn dẹp, trồng hoa và sơn lại tường.';
const body = `<p>${SENTENCE}</p>`.repeat(8);

function page(head: string, inner = body, title = '<title>Khu phố sạch</title>') {
  return `<!doctype html><html><head>${title}${head}</head>
    <body><article><h1>Khu phố sạch</h1>${inner}</article></body></html>`;
}

const jsonLd = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

function article(html: string, extra: Partial<Parameters<typeof extractArticle>[1]> = {}) {
  const result = extractArticle(html, { ...opts, ...extra });
  if (!result.ok) throw new Error(`skipped: ${result.reason}`);
  return result.article;
}

describe('extractArticle edge cases', () => {
  it('accepts a text of exactly minTextChars and rejects one character less', () => {
    const { length } = article(page('')).text;
    expect(extractArticle(page(''), { ...opts, minTextChars: length }).ok).toBe(true);
    expect(extractArticle(page(''), { ...opts, minTextChars: length + 1 })).toEqual({
      ok: false,
      reason: 'too-short',
    });
  });

  it('normalises decomposed Vietnamese in title, author and text to NFC', () => {
    const html = page(
      jsonLd({ '@type': 'NewsArticle', headline: 'Khu phố sạch', author: 'Trần Văn Mẫu' }),
      body,
    ).normalize('NFD');
    const result = article(html);
    expect(result.title).toBe('Khu phố sạch'.normalize('NFC'));
    expect(result.author).toBe('Trần Văn Mẫu'.normalize('NFC'));
    expect(result.text).toContain(SENTENCE.normalize('NFC'));
    expect(result.text).toBe(result.text.normalize('NFC'));
  });

  it('survives a broken JSON-LD block and reads the next one', () => {
    const head =
      '<script type="application/ld+json">{ not json</script>' +
      jsonLd([{ '@type': ['Thing', 'NewsArticle'], datePublished: '2024-12-03T00:00:00Z' }]);
    expect(article(page(head)).publishedAt).toEqual(new Date('2024-12-03T00:00:00Z'));
  });

  it('rejects dates before 1995 and falls through the cascade', () => {
    const head =
      '<meta property="article:published_time" content="1970-01-01T00:00:00Z">' +
      '<meta itemprop="datePublished" content="2024-12-02T00:00:00Z">';
    expect(article(page(head)).publishedAt).toEqual(new Date('2024-12-02T00:00:00Z'));
  });

  it('does not take a date written in the body text', () => {
    expect(article(page('', `<p>Vụ án ngày 2/3/2024 vẫn đang được xử.</p>${body}`))).toMatchObject({
      publishedAt: null,
      dateUnknown: true,
    });
  });

  it('uses og:url when the canonical link is empty', () => {
    const head = '<link rel="canonical" href=""><meta property="og:url" content="/b.html#x">';
    expect(article(page(head)).canonicalUrl).toBe('https://news.example.test/b.html');
  });

  it('uses hint.title only when the page names no title', () => {
    const html = `<!doctype html><html><body><article>${body}</article></body></html>`;
    expect(article(html, { hint: { title: 'Từ nguồn tin' } }).title).toBe('Từ nguồn tin');
    expect(extractArticle(html, opts)).toEqual({ ok: false, reason: 'not-article' });
    expect(article(page(''), { hint: { title: 'Từ nguồn tin' } }).title).toBe('Khu phố sạch');
  });
});

describe('normalizeUrl edge cases', () => {
  it('is stable when applied twice', () => {
    for (const input of [
      'https://example.vn//a//?b=%C3%A1&a=x+y&utm_source=1',
      'https://example.vn/tin tức/bài.html?q=cà phê#x',
      'https://example.vn/?&&',
    ]) {
      const once = normalizeUrl(input);
      expect(normalizeUrl(once)).toBe(once);
      expect(urlHash(once)).toBe(urlHash(input));
    }
  });

  it('removes a percent-encoded tracking parameter name', () => {
    expect(normalizeUrl('https://example.vn/a?utm%5Fsource=x&id=1')).toBe(
      'https://example.vn/a?id=1',
    );
  });
});
