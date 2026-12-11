import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { extractArticle } from '../../src/ingest/extract.js';
import type { ExtractedArticle } from '../../src/ingest/types.js';

const url = 'https://news.example.test/tin/bai-1.html?utm_source=feed';
const opts = {
  url,
  minTextChars: 400,
  timeZone: 'Asia/Ho_Chi_Minh',
  now: new Date('2024-12-10T00:00:00Z'),
};
const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/ingest/articles/${name}`, import.meta.url), 'utf8');

function article(html: string, extra: Partial<Parameters<typeof extractArticle>[1]> = {}) {
  const result = extractArticle(html, { ...opts, ...extra });
  if (!result.ok) throw new Error(`skipped: ${result.reason}`);
  return result.article satisfies ExtractedArticle;
}

/** An article long enough to pass, with the given extra head and body markup. */
function page(head: string, body = '', html = '<html>') {
  const text = '<p>Người dân trong khu phố cùng nhau dọn dẹp, trồng hoa và sơn lại tường.</p>';
  return `<!doctype html>${html}<head><title>Khu phố sạch</title>${head}</head>
    <body><article><h1>Khu phố sạch</h1>${body}${text.repeat(8)}</article></body></html>`;
}

const jsonLd = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('extractArticle', () => {
  it('reads every field of a JSON-LD article', () => {
    const result = article(fixture('jsonld-article.html'));
    expect(result).toMatchObject({
      url,
      canonicalUrl: 'https://news.example.test/doi-song/cho-dau-moi-201.html',
      title: 'Chợ đầu mối mở thêm khu rau sạch',
      author: 'Nguyễn Thị Mẫu',
      publishedAt: new Date('2024-12-09T07:30:00Z'),
      dateUnknown: false,
      language: 'vi',
    });
    expect(result.text).toContain('Ban quản lý chợ đầu mối phía đông');
    expect(result.text).toMatch(/lối vào chính\.\n\n/);
    expect(result.text).not.toMatch(/MENU-ĐIỀU-HƯỚNG|BÌNH-LUẬN|CHÂN-TRANG/);
    expect(result.text).not.toMatch(/img\.example\.test|\.jpg/);
    expect(result.text).not.toMatch(/\n{3}| {2}|\t/);
    expect(result.text).toBe(result.text.normalize('NFC'));
  });

  it('takes the date and the canonical URL from meta tags', () => {
    expect(article(fixture('meta-article.html'))).toMatchObject({
      canonicalUrl: 'https://news.example.test/van-hoa/thu-vien-202.html',
      title: 'Thư viện phường kéo dài giờ mở cửa',
      author: null,
      publishedAt: new Date('2024-12-08T01:00:00Z'),
      language: null,
    });
  });

  it('reads a visible Vietnamese date, not the one of the site header or a sidebar', () => {
    expect(article(fixture('vn-date-article.html'))).toMatchObject({
      publishedAt: new Date('2024-12-09T07:30:00Z'),
      dateUnknown: false,
    });
  });

  it('says date unknown, or uses the feed hint', () => {
    const html = fixture('no-date-article.html');
    expect(article(html)).toMatchObject({ publishedAt: null, dateUnknown: true });
    const hinted = new Date('2024-12-07T03:00:00Z');
    expect(article(html, { hint: { publishedAt: hinted } })).toMatchObject({
      publishedAt: hinted,
      dateUnknown: false,
    });
  });

  it('rejects a future or invalid hint', () => {
    for (const publishedAt of [new Date('2025-06-01T00:00:00Z'), new Date('x')]) {
      expect(article(page(''), { hint: { publishedAt } })).toMatchObject({ dateUnknown: true });
    }
  });

  it('walks the date cascade past values that do not parse', () => {
    const meta = '<meta name="DC.date" content="2024-12-05">';
    const time = '<time datetime="2024-12-06T10:00:00Z">hôm đó</time>';
    const bad = jsonLd({ '@type': 'NewsArticle', datePublished: '2030-01-01' });
    expect(article(page(bad + meta, time)).publishedAt).toEqual(new Date('2024-12-04T17:00:00Z'));
    expect(article(page(bad, time)).publishedAt).toEqual(new Date('2024-12-06T10:00:00Z'));
  });

  it('ignores the date of a comment', () => {
    const head = jsonLd({ '@type': 'Comment', datePublished: '2024-12-01' });
    expect(article(page(head)).dateUnknown).toBe(true);
  });

  it('skips a paywalled page', () => {
    expect(extractArticle(fixture('paywall-article.html'), opts)).toEqual({
      ok: false,
      reason: 'paywalled',
    });
    const nested = jsonLd({ '@graph': [{ hasPart: [{ isAccessibleForFree: 'False' }] }] });
    expect(extractArticle(page(nested), opts)).toEqual({ ok: false, reason: 'paywalled' });
  });

  it('skips a page that is too short or is no article', () => {
    expect(extractArticle(fixture('short-page.html'), opts)).toEqual({
      ok: false,
      reason: 'too-short',
    });
    expect(extractArticle('<!doctype html><html><body></body></html>', opts)).toEqual({
      ok: false,
      reason: 'not-article',
    });
  });

  it('runs no script and requests nothing', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const result = article(fixture('script-article.html'));
    expect(result.title).toBe('Công viên ven sông trồng thêm cây bóng mát');
    expect(result.text).toContain('hơn một trăm cây bóng mát');
    expect(result.text).not.toContain('SCRIPT');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to the fetched URL for an invalid canonical and resolves a relative one', () => {
    const canonical = (href: string) =>
      article(page(`<link rel="canonical" href="${href}">`)).canonicalUrl;
    expect(canonical('javascript:alert(1)')).toBe('https://news.example.test/tin/bai-1.html');
    expect(canonical('http://[')).toBe('https://news.example.test/tin/bai-1.html');
    expect(canonical('/khu-pho-9.html')).toBe('https://news.example.test/khu-pho-9.html');
  });

  it('reduces the language to its primary subtag', () => {
    expect(article(page('', '', '<html lang="vi-VN">')).language).toBe('vi');
    expect(article(page('')).language).toBeNull();
  });

  it('takes the author from meta and cuts it to 200 characters', () => {
    expect(article(page(`<meta name="author" content="  ${'a'.repeat(300)} ">`)).author).toBe(
      'a'.repeat(200),
    );
  });
});
