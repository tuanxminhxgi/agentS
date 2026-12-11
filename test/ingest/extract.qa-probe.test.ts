// QA repro for B-T025-2: a page whose heading sits in no article/main element loses its date.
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
const expected = new Date('2024-12-09T07:30:00Z');

function publishedAt(markup: string) {
  const html = `<!doctype html><html><head><title>Khu phố sạch</title></head><body>${markup}</body></html>`;
  const result = extractArticle(html, opts);
  if (!result.ok) throw new Error(`skipped: ${result.reason}`);
  return result.article.publishedAt;
}

describe('date on a page without article or main element', () => {
  it('reads a date label written in the header that holds the h1', () => {
    expect(
      publishedAt(
        `<div class="post"><header><h1>Khu phố sạch</h1><span class="date">9/12/2024 14:30</span></header>${body}</div>`,
      ),
    ).toEqual(expected);
  });

  it('reads a time element next to the h1', () => {
    expect(
      publishedAt(
        `<div class="post"><h1>Khu phố sạch</h1><time datetime="2024-12-09T07:30:00Z">hôm qua</time>${body}</div>`,
      ),
    ).toEqual(expected);
  });
});
