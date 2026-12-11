// QA probe for T-025: a plain layout must not take the site header's date as the publication date.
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

function publishedAt(markup: string) {
  const html = `<!doctype html><html><head><title>Khu phố sạch</title></head><body>${markup}</body></html>`;
  const result = extractArticle(html, opts);
  if (!result.ok) throw new Error(`skipped: ${result.reason}`);
  return result.article.publishedAt;
}

describe('plain layout without article or main', () => {
  it('ignores the date of the site header when the h1 is a child of the page wrapper', () => {
    expect(
      publishedAt(
        `<div id="page"><header class="site"><span class="date">Thứ ba, 1/10/2024</span></header><h1>Khu phố sạch</h1>${body}</div>`,
      ),
    ).toBeNull();
  });

  it('ignores a dated site header time element when the h1 is a child of the page wrapper', () => {
    expect(
      publishedAt(
        `<div id="page"><header class="site"><time datetime="2024-10-01T00:00:00Z">hôm nay</time></header><h1>Khu phố sạch</h1>${body}</div>`,
      ),
    ).toBeNull();
  });
});
