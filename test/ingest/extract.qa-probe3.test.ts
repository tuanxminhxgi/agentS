// QA probe for T-025 after the B-T025-3 fix: the story's own date on a plain layout still counts.
import { describe, expect, it } from 'vitest';

import { extractArticle } from '../../src/ingest/extract.js';
import { normalizeUrl } from '../../src/ingest/url.js';

const opts = {
  url: 'https://news.example.test/tin/bai-1.html',
  minTextChars: 400,
  timeZone: 'Asia/Ho_Chi_Minh',
  now: new Date('2024-12-10T00:00:00Z'),
};
const body =
  '<p>Người dân trong khu phố cùng nhau dọn dẹp, trồng hoa và sơn lại tường.</p>'.repeat(8);
const expected = new Date('2024-12-09T07:30:00Z');

function result(markup: string, head = '') {
  const html = `<!doctype html><html><head><title>Khu phố sạch</title>${head}</head><body>${markup}</body></html>`;
  const r = extractArticle(html, opts);
  if (!r.ok) throw new Error(`skipped: ${r.reason}`);
  return r.article;
}

describe('plain layout after the site-header fix', () => {
  it('skips the site header but reads the story date written after the h1', () => {
    expect(
      result(
        `<div id="page"><header class="site"><span class="date">Thứ ba, 1/10/2024</span></header><h1>Khu phố sạch</h1><span class="date">9/12/2024 14:30</span>${body}</div>`,
      ).publishedAt,
    ).toEqual(expected);
  });

  it('skips the site header and reads a story time element after the h1', () => {
    expect(
      result(
        `<div id="page"><header class="site"><time datetime="2024-10-01T00:00:00Z">x</time></header><div class="post"><h1>Khu phố sạch</h1><time datetime="2024-12-09T07:30:00Z">x</time>${body}</div></div>`,
      ).publishedAt,
    ).toEqual(expected);
  });

  it('reads a JSON-LD string author and a lower-case false paywall flag', () => {
    const ld = (extra: string) =>
      `<script type="application/ld+json">{"@type":"NewsArticle"${extra}}</script>`;
    expect(result(`<article><h1>Khu phố sạch</h1>${body}</article>`, ld(',"author":"Lê Mẫu"')).author).toBe(
      'Lê Mẫu',
    );
    expect(
      extractArticle(
        `<html><head>${ld(',"isAccessibleForFree":"false"')}</head><body><article><h1>x</h1>${body}</article></body></html>`,
        opts,
      ),
    ).toEqual({ ok: false, reason: 'paywalled' });
  });

  it('resolves a protocol-relative canonical and rejects a data: canonical', () => {
    const canon = (href: string) =>
      result(`<article><h1>Khu phố sạch</h1>${body}</article>`, `<link rel="canonical" href="${href}">`)
        .canonicalUrl;
    expect(canon('//news.example.test/x/')).toBe('https://news.example.test/x');
    expect(canon('data:text/html,hi')).toBe('https://news.example.test/tin/bai-1.html');
  });
});

describe('normalizeUrl probes', () => {
  it('handles uppercase tracking names as distinct and an empty-name pair', () => {
    expect(normalizeUrl('HTTP://EXAMPLE.VN:80/a/?b=1&a=2')).toBe('http://example.vn/a?a=2&b=1');
    expect(normalizeUrl('https://example.vn/a?=x&id=1')).toBe('https://example.vn/a?=x&id=1');
  });
});
