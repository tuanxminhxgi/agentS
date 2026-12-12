import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asPageId } from '../../src/core/ids.js';
import { listPlannableArticles } from '../../src/db/repositories/article-picks.js';
import { insertArticle, saveTriage } from '../../src/db/repositories/articles.js';
import {
  getBrief,
  insertBrief,
  listBriefsBySlotKeys,
  setBriefStatus,
} from '../../src/db/repositories/briefs.js';
import {
  getDraft,
  insertDraft,
  listDrafts,
  recentPostedCaptions,
  setDraftStatus,
} from '../../src/db/repositories/drafts.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { insertReview, listReviews } from '../../src/db/repositories/reviews.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const SLOT = new Date('2026-03-01T03:00:00Z');

describe.skipIf(!hasTestDb())('pipeline repositories - edge cases', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let counter = 0;

  const newBrief = (slotKey: string, articleIds: string[] = [], pageId = alpha) =>
    insertBrief(testDb.db, pageId, {
      slotKey,
      slotAt: SLOT,
      articleIds,
      content: { n: 1 },
      attributes: {},
      status: 'briefed',
    });

  const newDraft = (briefId: string, version: number, pageId = alpha) =>
    insertDraft(testDb.db, pageId, {
      briefId,
      version,
      text: 't',
      caption: 'c',
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });

  const article = async (
    pageId: typeof alpha,
    opts: { relevance: number; timeliness: 'timely' | 'evergreen'; publishedAt: Date },
  ) => {
    counter += 1;
    const inserted = await insertArticle(testDb.db, pageId, {
      sourceId: null,
      url: `https://example.com/e/${pageId}/${counter}`,
      canonicalUrl: `https://example.com/e/${pageId}/${counter}`,
      urlHash: `edge-${pageId}-${counter}`,
      title: `t${counter}`,
      author: null,
      publishedAt: opts.publishedAt,
      dateUnknown: false,
      language: 'vi',
      body: 'b',
      fingerprint: null,
      origin: 'run',
    });
    if (!inserted.inserted) throw new Error('duplicate');
    await saveTriage(testDb.db, pageId, inserted.id, {
      relevance: opts.relevance,
      timeliness: opts.timeliness,
      sensitivity: [],
      summary: 's',
      reason: 'r',
      model: 'm',
      promptVersion: 'v',
    });
    return inserted.id;
  };

  beforeAll(async () => {
    testDb = await withTestDb();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('lets exactly one of two concurrent insertBrief calls create the slot', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => newBrief('race#1')),
    );

    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.row.id)).size).toBe(1);
  });

  it('lets exactly one of two concurrent insertDraft calls create the version', async () => {
    const { row } = await newBrief('race#2');

    const results = await Promise.all(Array.from({ length: 6 }, () => newDraft(row.id, 1)));

    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await listDrafts(testDb.db, alpha, row.id)).toHaveLength(1);
  });

  it('round-trips awkward text: diacritics, quotes, braces, commas in hashtags and jsonb', async () => {
    const { row } = await newBrief('awkward#1');
    const hashtags = ['#tin tức', '#a,b', '#{x}', '#"q"', "#it's", '#\\back'];
    const created = await insertDraft(testDb.db, alpha, {
      briefId: row.id,
      version: 1,
      text: 'Đà Nẵng "quote" \\ \n line',
      caption: "Thủ đô 'Hà Nội' {1,2}",
      hashtags,
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'pending-review',
    });

    const read = await getDraft(testDb.db, alpha, created.row.id);
    expect(read?.hashtags).toEqual(hashtags);
    expect(read?.text).toBe('Đà Nẵng "quote" \\ \n line');
    expect(read?.caption).toBe("Thủ đô 'Hà Nội' {1,2}");

    const { row: b } = await insertBrief(testDb.db, alpha, {
      slotKey: 'awkward#2',
      slotAt: SLOT,
      articleIds: [],
      content: { nested: { list: [1, 'hai', null, { x: 'ba "4"' }] }, vi: 'ơ' },
      attributes: { empty: [] },
      status: 'briefed',
    });
    expect((await getBrief(testDb.db, alpha, b.id))?.content).toEqual({
      nested: { list: [1, 'hai', null, { x: 'ba "4"' }] },
      vi: 'ơ',
    });
  });

  it('keeps an earlier drop reason when a later status change gives none', async () => {
    const { row } = await newBrief('reason#1');
    await setBriefStatus(testDb.db, alpha, row.id, 'dropped', { droppedReason: 'guards-failed' });
    await setBriefStatus(testDb.db, alpha, row.id, 'dropped');

    expect((await getBrief(testDb.db, alpha, row.id))?.droppedReason).toBe('guards-failed');
  });

  it('throws not-found for an unknown brief id', async () => {
    const missing = '999999'; // brief ids are bigint
    await expect(setBriefStatus(testDb.db, alpha, missing, 'dropped')).rejects.toThrow(
      `brief ${missing} not found for page ${alpha}`,
    );
    expect(await getBrief(testDb.db, alpha, missing)).toBeUndefined();
  });

  it('lists slot keys with duplicates once and in slot order', async () => {
    await insertBrief(testDb.db, alpha, {
      slotKey: 'order#2',
      slotAt: new Date('2026-03-09T10:00:00Z'),
      articleIds: [],
      content: {},
      attributes: {},
      status: 'briefed',
    });
    await insertBrief(testDb.db, alpha, {
      slotKey: 'order#1',
      slotAt: new Date('2026-03-09T05:00:00Z'),
      articleIds: [],
      content: {},
      attributes: {},
      status: 'briefed',
    });

    const rows = await listBriefsBySlotKeys(testDb.db, alpha, ['order#2', 'order#1', 'order#2']);

    expect(rows.map((r) => r.slotKey)).toEqual(['order#1', 'order#2']);
  });

  it('treats since as inclusive and skips accepted drafts without a caption', async () => {
    const { row: b } = await insertBrief(testDb.db, alpha, {
      slotKey: 'since#1',
      slotAt: SLOT,
      articleIds: [],
      content: {},
      attributes: {},
      status: 'scheduled',
    });
    const { row: d } = await newDraft(b.id, 1);
    const { row: noCaptionBrief } = await insertBrief(testDb.db, alpha, {
      slotKey: 'since#2',
      slotAt: SLOT,
      articleIds: [],
      content: {},
      attributes: {},
      status: 'scheduled',
    });
    await insertDraft(testDb.db, alpha, {
      briefId: noCaptionBrief.id,
      version: 1,
      text: 't',
      caption: null,
      hashtags: [],
      promptVersion: null,
      model: null,
      fingerprint: null,
      status: 'accepted',
    });

    const atCreation = await recentPostedCaptions(testDb.db, alpha, d.createdAt);
    const justAfter = await recentPostedCaptions(
      testDb.db,
      alpha,
      new Date(d.createdAt.getTime() + 1),
    );

    expect(atCreation.map((c) => c.draftId)).toContain(d.id);
    expect(justAfter.map((c) => c.draftId)).not.toContain(d.id);
    expect(atCreation.every((c) => typeof c.caption === 'string')).toBe(true);
  });

  it('does not let a status change of a draft of another page through', async () => {
    const { row: b } = await newBrief('iso#1');
    const { row: d } = await newDraft(b.id, 1);

    await expect(setDraftStatus(testDb.db, beta, d.id, 'rejected')).rejects.toThrow(/not found/);

    expect((await getDraft(testDb.db, alpha, d.id))?.status).toBe('accepted');
  });

  it('keeps reviews of the same draft in insertion order and keeps score decimals', async () => {
    const { row: b } = await newBrief('rev#1');
    const { row: d } = await newDraft(b.id, 1);
    for (const score of [3.25, 10, 0]) {
      await insertReview(testDb.db, alpha, {
        draftId: d.id,
        score,
        issues: [],
        model: 'm',
        promptVersion: 'p',
        passed: score >= 5,
      });
    }

    const reviews = await listReviews(testDb.db, alpha, d.id);

    expect(reviews.map((r) => r.score)).toEqual([3.25, 10, 0]);
    expect(reviews.map((r) => r.passed)).toEqual([false, true, false]);
  });

  it('plannable boundaries: relevance equal to the minimum and published_at equal to timelySince count', async () => {
    const since = new Date('2026-02-26T00:00:00Z');
    const edgeTimely = await article(alpha, {
      relevance: 7,
      timeliness: 'timely',
      publishedAt: since,
    });
    const justBefore = await article(alpha, {
      relevance: 7,
      timeliness: 'timely',
      publishedAt: new Date(since.getTime() - 1),
    });

    const found = (
      await listPlannableArticles(testDb.db, alpha, {
        minRelevance: 7,
        timelySince: since,
        limit: 100,
      })
    ).map((a) => a.id);

    expect(found).toContain(edgeTimely);
    expect(found).not.toContain(justBefore);
  });

  it('a brief that names several articles uses up each of them, at any position', async () => {
    const a1 = await article(alpha, {
      relevance: 9,
      timeliness: 'evergreen',
      publishedAt: new Date('2026-02-20T00:00:00Z'),
    });
    const a2 = await article(alpha, {
      relevance: 9,
      timeliness: 'evergreen',
      publishedAt: new Date('2026-02-21T00:00:00Z'),
    });
    const a3 = await article(alpha, {
      relevance: 9,
      timeliness: 'evergreen',
      publishedAt: new Date('2026-02-22T00:00:00Z'),
    });
    await newBrief('multi#1', [a1, a2]);

    const found = (
      await listPlannableArticles(testDb.db, alpha, {
        minRelevance: 0,
        timelySince: new Date(0),
        limit: 500,
      })
    ).map((a) => a.id);

    expect(found).not.toContain(a1);
    expect(found).not.toContain(a2);
    expect(found).toContain(a3);
  });

  it('limit 0 returns nothing', async () => {
    expect(
      await listPlannableArticles(testDb.db, alpha, {
        minRelevance: 0,
        timelySince: new Date(0),
        limit: 0,
      }),
    ).toEqual([]);
  });
});
