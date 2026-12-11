import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { SourceParseError } from '../../src/ingest/sources/collect.js';
import { parseFeed } from '../../src/ingest/sources/feed.js';
import { parseListing } from '../../src/ingest/sources/html-listing.js';
import { parseSitemap } from '../../src/ingest/sources/sitemap.js';

const opts = { timeZone: 'Asia/Ho_Chi_Minh', now: new Date('2024-12-10T00:00:00Z') };
const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/ingest/${name}`, import.meta.url), 'utf8');

describe('parseFeed', () => {
  it('reads RSS items with absolute links and drops an item without one', () => {
    expect(parseFeed(fixture('feeds/rss.xml'), 'https://news.example.test/rss', opts)).toEqual([
      {
        url: 'https://news.example.test/thi-truong/gia-rau-101.html',
        title: 'Giá rau tại chợ đầu mối giảm nhẹ',
        publishedAt: new Date('2024-12-09T07:30:00Z'),
      },
      {
        url: 'https://news.example.test/van-hoa/thu-vien-102.html',
        title: 'Thư viện mới mở cửa & đón khách',
        publishedAt: new Date('2024-12-08T01:00:00Z'),
      },
    ]);
  });

  it('reads the alternate link and the published or updated date of Atom entries', () => {
    expect(parseFeed(fixture('feeds/atom.xml'), 'https://atom.example.test/feed', opts)).toEqual([
      {
        url: 'https://atom.example.test/do-thi/cau-di-bo-1.html',
        title: 'Cầu đi bộ mới được thông xe',
        publishedAt: new Date('2024-12-09T03:00:00Z'),
      },
      {
        url: 'https://atom.example.test/doi-song/lich-cat-dien-2.html',
        title: 'Lịch cắt điện tuần này',
        publishedAt: new Date('2024-12-08T07:15:00Z'),
      },
    ]);
  });

  it.each(['<html><body>Not found</body></html>', 'garbage', ''])('rejects "%s"', (text) => {
    expect(() => parseFeed(text, 'https://news.example.test/', opts)).toThrow(SourceParseError);
  });
});

describe('parseSitemap', () => {
  const base = 'https://news.example.test/sitemap.xml';

  it('reads a url set with lastmod', () => {
    const parsed = parseSitemap(fixture('sitemaps/urlset.xml'), base, opts);
    expect(parsed).toEqual({
      kind: 'urlset',
      entries: [
        {
          url: 'https://news.example.test/a/moi-nhat.html',
          title: null,
          publishedAt: new Date('2024-12-09T02:00:00Z'),
        },
        {
          url: 'https://news.example.test/a/cu.html',
          title: null,
          publishedAt: new Date('2024-10-31T17:00:00Z'),
        },
        { url: 'https://news.example.test/a/khong-ngay.html', title: null, publishedAt: null },
      ],
    });
  });

  it('prefers the news publication date and title', () => {
    expect(parseSitemap(fixture('sitemaps/news.xml'), base, opts)).toEqual({
      kind: 'urlset',
      entries: [
        {
          url: 'https://news.example.test/b/hoi-cho.html',
          title: 'Hội chợ sách cuối năm',
          publishedAt: new Date('2024-12-08T11:30:00Z'),
        },
      ],
    });
  });

  it('tells a sitemap index apart', () => {
    const parsed = parseSitemap(fixture('sitemaps/index.xml'), base, opts);
    expect(parsed.kind).toBe('index');
    if (parsed.kind !== 'index') return;
    expect(parsed.sitemaps).toHaveLength(3);
    expect(parsed.sitemaps[0]).toEqual({
      url: 'https://news.example.test/sitemap-2024-12.xml',
      lastmod: new Date('2024-12-09T02:00:00Z'),
    });
    expect(parsed.sitemaps[2]?.lastmod).toBeNull();
  });

  it('rejects XML that is not a sitemap', () => {
    expect(() => parseSitemap(fixture('feeds/rss.xml'), base, opts)).toThrow(SourceParseError);
  });
});

describe('parseListing', () => {
  const base = 'https://news.example.test/xa-hoi';
  const selectors = { item: 'li.story', link: 'a.link', title: 'h3', date: 'time, .date' };

  it('reads absolute links once, with titles and dates', () => {
    expect(parseListing(fixture('listings/listing.html'), base, selectors, opts)).toEqual([
      {
        url: 'https://news.example.test/xa-hoi/tuyen-xe-buyt-moi.html',
        title: 'Thêm tuyến xe buýt mới',
        publishedAt: new Date('2024-12-09T01:00:00Z'),
      },
      {
        url: 'https://news.example.test/xa-hoi/cong-vien.html',
        title: 'Công viên mở cửa trở lại',
        publishedAt: new Date('2024-12-09T07:30:00Z'),
      },
    ]);
  });

  it('gives null without a title or date selector, and lets the item be the link', () => {
    const links = parseListing(
      fixture('listings/listing.html'),
      base,
      { item: 'a.link', link: 'a.link' },
      opts,
    );
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ title: null, publishedAt: null });
  });

  it('rejects an invalid selector', () => {
    expect(() => parseListing('<p></p>', base, { item: 'li[', link: 'a' }, opts)).toThrow(
      SourceParseError,
    );
  });
});
