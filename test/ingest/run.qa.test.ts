import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { listSources } from '../../src/db/repositories/sources.js';
import { createPoliteFetcher } from '../../src/ingest/fetch/polite-fetcher.js';
import { ingestPage, type IngestMode } from '../../src/ingest/run.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import { createFakeClock, createFixtureFetch } from '../helpers/fixture-fetch.js';

const SITE = fileURLToPath(new URL('../fixtures/ingest/site/', import.meta.url));
const HOST = 'https://tin-a.example';
const NOW = new Date('2024-12-10T05:00:00Z');
const app = AppConfigSchema.parse({});
const SITEMAP = `${HOST}/sitemap.xml`;
const html = { headers: { 'content-type': 'text/html; charset=utf-8' } };

describe.skipIf(!hasTestDb())('ingestPage (qa edge cases)', () => {
  let db: Db;
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  const clock = createFakeClock();
  const routes = {
    [`${HOST}/robots.txt`]: { file: 'robots.txt', headers: { 'content-type': 'text/plain' } },
    [SITEMAP]: {
      file: 'sitemap.xml',
      headers: { 'content-type': 'application/xml', etag: '"sm-v1"' },
    },
    [`${HOST}/lich-su/cau-cu-1.html`]: { file: 'cau-cu-1.html', ...html },
    [`${HOST}/lich-su/cho-dem-2.html`]: { file: 'cho-dem-2.html', ...html },
    [`${HOST}/lich-su/doi-ngay-3.html`]: { file: 'doi-ngay-3.html', ...html },
    [`${HOST}/lich-su/khong-ngay-5.html`]: { file: 'khong-ngay-5.html', ...html },
  };
  const fetch = createFixtureFetch(routes, { root: SITE, clock });

  beforeAll(async () => {
    testDb = await withTestDb();
    db = testDb.db;
  });
  afterAll(async () => {
    await testDb.drop();
  });

  async function ingest(profile: ReturnType<typeof profileOf>, mode: IngestMode) {
    const fetcher = createPoliteFetcher({
      config: app.ingest,
      fetch,
      sleep: clock.sleep,
      now: clock.now,
    });
    let finished = false;
    const pending = ingestPage(
      { db, fetcher, llm: null, app, runId: newRunId(NOW), now: () => NOW },
      profile,
      mode,
    ).finally(() => {
      finished = true;
    });
    while (!finished) {
      await clock.advance(5_000);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return pending;
  }

  function profileOf(key: string) {
    return {
      ...PageProfileSchema.parse({
        facebookPageId: '7001',
        name: key,
        niche: 'Tin địa phương',
        persona: 'Người dẫn chuyện thân thiện',
        voiceRules: ['Ngắn gọn'],
        sources: [{ kind: 'sitemap', url: SITEMAP }],
        postingWindows: [{ start: '08:00', end: '09:00' }],
        postsPerDay: 1,
        imageTemplates: ['mau-1'],
      }),
      key: asPageId(key),
    };
  }

  it('keeps the etag a run stored when a backfill reads the same sitemap', async () => {
    const page = profileOf('qa-sitemap');

    await ingest(page, { mode: 'run' });
    const [afterRun] = await listSources(db, page.key);
    expect(afterRun?.etag).toBe('"sm-v1"');

    await ingest(page, {
      mode: 'backfill',
      from: new Date('2024-12-01T00:00:00+07:00'),
      to: new Date('2024-12-07T23:59:59+07:00'),
    });

    const [afterBackfill] = await listSources(db, page.key);
    expect(afterBackfill?.etag).toBe('"sm-v1"');
  });
});
