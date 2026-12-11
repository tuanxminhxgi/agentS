// QA repro for B-T025-1: a date inside the article area must not be dropped.
import { describe, expect, it } from 'vitest';

import { extractArticle } from '../../src/ingest/extract.js';

const opts = {
  url: 'https://news.example.test/tin/bai-1.html',
  minTextChars: 400,
  timeZone: 'Asia/Ho_Chi_Minh',
  now: new Date('2024-12-10T00:00:00Z'),
};

const body =
  '<p>Người dân trong khu phố cùng nhau dọn dẹp, trồng hoa và sơn lại tường.</p>'.repeat(8);
const heading = '<h1>Khu phố sạch</h1>';
const label = '<span class="date">Thứ hai, 9/12/2024, 14:30 (GMT+7)</span>';
const time = '<time datetime="2024-12-09T14:30:00+07:00">hôm qua</time>';
const expected = new Date('2024-12-09T07:30:00Z');

function publishedAt(markup: string) {
  const html = `<!doctype html><html><head><title>Khu phố sạch</title></head><body>${markup}</body></html>`;
  const result = extractArticle(html, opts);
  if (!result.ok) throw new Error(`skipped: ${result.reason}`);
  return result.article.publishedAt;
}

describe('date inside the article area', () => {
  it('reads a date label in the only article element when the heading sits in main', () => {
    expect(publishedAt(`<main>${heading}<article>${label}${body}</article></main>`)).toEqual(
      expected,
    );
  });

  it('reads a time element in the only article element when the heading sits in main', () => {
    expect(publishedAt(`<main>${heading}<article>${time}${body}</article></main>`)).toEqual(
      expected,
    );
  });

  it("reads a time element in the article's own footer", () => {
    expect(publishedAt(`<article>${heading}${body}<footer>${time}</footer></article>`)).toEqual(
      expected,
    );
  });
});
