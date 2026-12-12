import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asPageId, type PageId } from '../../src/core/ids.js';
import { listPlannableArticles } from '../../src/db/repositories/article-picks.js';
import { insertArticle, markTriageFailed, saveTriage } from '../../src/db/repositories/articles.js';
import {
  type BriefStatus,
  getBrief,
  insertBrief,
  listBriefsBySlotKeys,
  setBriefStatus,
} from '../../src/db/repositories/briefs.js';
import {
  type DraftStatus,
  getDraft,
  insertDraft,
  latestDraft,
  listAwaitingApproval,
  listDrafts,
  recentPostedCaptions,
  setDraftCaption,
  setDraftGuard,
  setDraftImage,
  setDraftStatus,
} from '../../src/db/repositories/drafts.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import {
  insertReview,
  listReviews,
  listReviewsForBrief,
} from '../../src/db/repositories/reviews.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');
const SLOT = new Date('2026-03-01T03:00:00Z');
const EPOCH = new Date('2020-01-01T00:00:00Z');
const TIMELY_SINCE = new Date('2026-02-26T00:00:00Z');

describe.skipIf(!hasTestDb())('pipeline repositories', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;
  let counter = 0;

  const brief = (
    pageId: PageId,
    slotKey: string,
    extra: { status?: BriefStatus; articleIds?: string[] } = {},
  ) =>
    insertBrief(testDb.db, pageId, {
      slotKey,
      slotAt: SLOT,
      articleIds: extra.articleIds ?? [],
      content: { angle: 'a' },
      attributes: { arm: 'x' },
      status: extra.status ?? 'briefed',
    });

  const draft = (
    pageId: PageId,
    briefId: string,
    version = 1,
    status: DraftStatus = 'pending-review',
  ) =>
    insertDraft(testDb.db, pageId, {
      briefId,
      version,
      text: `text v${version}`,
      caption: `caption v${version}`,
      hashtags: ['#tin'],
      promptVersion: 'writer-v1',
      model: 'm',
      fingerprint: 'f'.repeat(16),
      status,
    });

  const article = async (
    pageId: PageId,
    opts: {
      relevance?: number;
      timeliness?: 'timely' | 'evergreen';
      publishedAt?: Date | null;
      dateUnknown?: boolean;
      triage?: 'done' | 'pending' | 'failed';
      sensitivity?: string[];
    } = {},
  ) => {
    counter += 1;
    const inserted = await insertArticle(testDb.db, pageId, {
      sourceId: null,
      url: `https://example.com/${pageId}/${counter}`,
      canonicalUrl: `https://example.com/${pageId}/${counter}`,
      urlHash: `hash-${pageId}-${counter}`,
      title: `title ${counter}`,
      author: null,
      publishedAt: opts.publishedAt === undefined ? new Date('2026-02-28T00:00:00Z') : opts.publishedAt,
      dateUnknown: opts.dateUnknown ?? false,
      language: 'vi',
      body: `body ${counter}`,
      fingerprint: null,
      origin: 'run',
    });
    if (!inserted.inserted) throw new Error('duplicate article in test');
    const triage = opts.triage ?? 'done';
    if (triage === 'done') {
      await saveTriage(testDb.db, pageId, inserted.id, {
        relevance: opts.relevance ?? 8,
        timeliness: opts.timeliness ?? 'evergreen',
        sensitivity: opts.sensitivity ?? [],
        summary: `summary ${counter}`,
        reason: 'r',
        model: 'm',
        promptVersion: 'triage-v1',
      });
    } else if (triage === 'failed') {
      await markTriageFailed(testDb.db, pageId, inserted.id, 'boom');
    }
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

  describe('briefs', () => {
    it('creates a slot once and returns the first row afterwards', async () => {
      const first = await brief(alpha, '2026-03-01#1');
      const second = await insertBrief(testDb.db, alpha, {
        slotKey: '2026-03-01#1',
        slotAt: new Date('2026-03-01T09:00:00Z'),
        articleIds: [],
        content: { other: true },
        attributes: {},
        status: 'dropped',
        droppedReason: 'x',
      });

      expect(first.created).toBe(true);
      expect(first.row).toMatchObject({
        pageId: alpha,
        slotKey: '2026-03-01#1',
        slotAt: SLOT,
        articleIds: [],
        content: { angle: 'a' },
        attributes: { arm: 'x' },
        status: 'briefed',
        droppedReason: null,
      });
      expect(second).toEqual({ row: first.row, created: false });
    });

    it('gives the same slot key of another page its own row', async () => {
      const a = await brief(alpha, '2026-03-02#1');
      const b = await brief(beta, '2026-03-02#1');

      expect(b.created).toBe(true);
      expect(b.row.id).not.toBe(a.row.id);
      expect(b.row.pageId).toBe(beta);
    });

    it('rejects an unknown status', async () => {
      await expect(brief(alpha, '2026-03-03#1', { status: 'bogus' as BriefStatus })).rejects.toMatchObject({
        code: '23514',
      });
    });

    it('stores article ids and a drop reason', async () => {
      const id = await article(alpha);
      const { row } = await insertBrief(testDb.db, alpha, {
        slotKey: '2026-03-04#1',
        slotAt: SLOT,
        articleIds: [id],
        content: {},
        attributes: {},
        status: 'dropped',
        droppedReason: 'no-fit',
      });

      expect(row.articleIds).toEqual([id]);
      expect(row.droppedReason).toBe('no-fit');
    });

    it('sets a status with its reason and slot time, only for its own page', async () => {
      const { row } = await brief(alpha, '2026-03-05#1');
      const later = new Date('2026-03-05T12:00:00Z');

      await setBriefStatus(testDb.db, alpha, row.id, 'dropped', {
        droppedReason: 'review-below-threshold',
        slotAt: later,
      });

      const stored = await getBrief(testDb.db, alpha, row.id);
      expect(stored).toMatchObject({
        status: 'dropped',
        droppedReason: 'review-below-threshold',
        slotAt: later,
      });
      expect(stored!.updatedAt.getTime()).toBeGreaterThanOrEqual(row.updatedAt.getTime());
      await expect(setBriefStatus(testDb.db, beta, row.id, 'scheduled')).rejects.toThrow(
        `brief ${row.id} not found for page ${beta}`,
      );
      expect(await getBrief(testDb.db, beta, row.id)).toBeUndefined();
      expect((await getBrief(testDb.db, alpha, row.id))?.status).toBe('dropped');
    });

    it('lists only the page rows for the given slot keys', async () => {
      await brief(alpha, '2026-03-06#1');
      await brief(alpha, '2026-03-06#2');
      await brief(beta, '2026-03-06#1');

      const rows = await listBriefsBySlotKeys(testDb.db, alpha, ['2026-03-06#1', '2026-03-06#9']);

      expect(rows.map((r) => [r.pageId, r.slotKey])).toEqual([[alpha, '2026-03-06#1']]);
      expect(await listBriefsBySlotKeys(testDb.db, alpha, [])).toEqual([]);
    });
  });

  describe('drafts', () => {
    it('keeps versions apart and returns the existing row for a repeated version', async () => {
      const { row: b } = await brief(alpha, '2026-03-10#1');
      const v1 = await draft(alpha, b.id, 1);
      const v2 = await draft(alpha, b.id, 2);
      const again = await insertDraft(testDb.db, alpha, {
        briefId: b.id,
        version: 1,
        text: 'other',
        caption: null,
        hashtags: [],
        promptVersion: null,
        model: null,
        fingerprint: null,
        status: 'rejected',
      });

      expect([v1.created, v2.created, again.created]).toEqual([true, true, false]);
      expect(v1.row).toMatchObject({
        pageId: alpha,
        briefId: b.id,
        version: 1,
        text: 'text v1',
        caption: 'caption v1',
        hashtags: ['#tin'],
        guard: null,
        image: null,
        imagePath: null,
        promptVersion: 'writer-v1',
        model: 'm',
        status: 'pending-review',
      });
      expect(again.row).toEqual(v1.row);
      expect((await listDrafts(testDb.db, alpha, b.id)).map((d) => d.version)).toEqual([1, 2]);
      expect((await latestDraft(testDb.db, alpha, b.id))?.id).toBe(v2.row.id);
      expect(await latestDraft(testDb.db, beta, b.id)).toBeUndefined();
      expect(await listDrafts(testDb.db, beta, b.id)).toEqual([]);
    });

    it('refuses a draft for a brief of another page', async () => {
      const { row: b } = await brief(alpha, '2026-03-11#1');

      await expect(draft(beta, b.id)).rejects.toThrow(`brief ${b.id} not found for page ${beta}`);
    });

    it('rejects an unknown status', async () => {
      const { row: b } = await brief(alpha, '2026-03-12#1');

      await expect(draft(alpha, b.id, 1, 'bogus' as DraftStatus)).rejects.toMatchObject({
        code: '23514',
      });
    });

    it('updates guard, status, caption and image of the own page only', async () => {
      const { row: b } = await brief(alpha, '2026-03-13#1');
      const { row } = await draft(alpha, b.id);
      const guard = { ok: false, findings: [{ rule: 'length', detail: 'short' }] };
      const image = { template: 'headline-card', background: 'solid' };

      await setDraftGuard(testDb.db, alpha, row.id, guard, 'guard-failed');
      await setDraftCaption(testDb.db, alpha, row.id, 'new caption', 'a'.repeat(16));
      await setDraftImage(testDb.db, alpha, row.id, 'data/images/1.png', image);
      expect(await getDraft(testDb.db, alpha, row.id)).toMatchObject({
        guard,
        status: 'guard-failed',
        caption: 'new caption',
        fingerprint: 'a'.repeat(16),
        imagePath: 'data/images/1.png',
        image,
      });

      await setDraftStatus(testDb.db, alpha, row.id, 'accepted');
      expect((await getDraft(testDb.db, alpha, row.id))?.status).toBe('accepted');

      const missing = `draft ${row.id} not found for page ${beta}`;
      await expect(setDraftGuard(testDb.db, beta, row.id, {}, 'accepted')).rejects.toThrow(missing);
      await expect(setDraftStatus(testDb.db, beta, row.id, 'rejected')).rejects.toThrow(missing);
      await expect(setDraftCaption(testDb.db, beta, row.id, 'x', null)).rejects.toThrow(missing);
      await expect(setDraftImage(testDb.db, beta, row.id, 'x', {})).rejects.toThrow(missing);
      expect(await getDraft(testDb.db, beta, row.id)).toBeUndefined();
      expect(await getDraft(testDb.db, alpha, row.id)).toMatchObject({
        caption: 'new caption',
        imagePath: 'data/images/1.png',
        status: 'accepted',
      });
    });

    describe('recentPostedCaptions and listAwaitingApproval', () => {
      const accepted = async (pageId: PageId, slotKey: string, status: BriefStatus, slotAt: Date) => {
        const { row: b } = await insertBrief(testDb.db, pageId, {
          slotKey,
          slotAt,
          articleIds: [],
          content: {},
          attributes: {},
          status,
        });
        const { row: d } = await draft(pageId, b.id, 1, 'accepted');
        return { brief: b, draft: d };
      };

      it('returns accepted drafts of scheduled or awaiting briefs since the date, per page', async () => {
        const scheduled = await accepted(alpha, '2026-04-01#1', 'scheduled', SLOT);
        const awaiting = await accepted(alpha, '2026-04-01#2', 'awaiting-approval', SLOT);
        await accepted(alpha, '2026-04-01#3', 'dropped', SLOT);
        await accepted(alpha, '2026-04-01#4', 'briefed', SLOT);
        const other = await accepted(beta, '2026-04-01#1', 'scheduled', SLOT);
        // A draft that was not accepted does not count, whatever its brief says.
        const { row: b } = await brief(alpha, '2026-04-01#5', { status: 'scheduled' });
        await draft(alpha, b.id, 1, 'rejected');

        const found = await recentPostedCaptions(testDb.db, alpha, EPOCH);

        expect(found.map((f) => f.draftId)).toEqual(
          expect.arrayContaining([scheduled.draft.id, awaiting.draft.id]),
        );
        expect(found.map((f) => f.draftId)).not.toContain(other.draft.id);
        const own = found.filter((f) => [scheduled.draft.id, awaiting.draft.id].includes(f.draftId));
        expect(own).toHaveLength(2);
        expect(own[0]).toEqual({
          draftId: scheduled.draft.id,
          caption: 'caption v1',
          fingerprint: 'f'.repeat(16),
        });
        expect(found).toHaveLength(2);
        expect(await recentPostedCaptions(testDb.db, alpha, new Date('2999-01-01T00:00:00Z'))).toEqual([]);
        expect((await recentPostedCaptions(testDb.db, beta, EPOCH)).map((f) => f.draftId)).toEqual([
          other.draft.id,
        ]);
      });

      it('lists briefs waiting for approval with their latest accepted draft, oldest slot first', async () => {
        const late = await accepted(alpha, '2026-05-01#1', 'awaiting-approval', new Date('2026-05-01T12:00:00Z'));
        const early = await accepted(alpha, '2026-05-01#2', 'awaiting-approval', new Date('2026-05-01T06:00:00Z'));
        await draft(alpha, early.brief.id, 2, 'pending-review');
        const v3 = await draft(alpha, early.brief.id, 3, 'accepted');
        const otherPage = await accepted(beta, '2026-05-01#1', 'awaiting-approval', new Date('2026-05-01T01:00:00Z'));
        // Awaiting approval without an accepted draft is not listed.
        const { row: bare } = await brief(alpha, '2026-05-01#3', { status: 'awaiting-approval' });

        const list = await listAwaitingApproval(testDb.db, alpha);
        const mine = list.filter((p) => p.brief.slotKey.startsWith('2026-05-01'));

        expect(mine.map((p) => [p.brief.id, p.draft.id])).toEqual([
          [early.brief.id, v3.row.id],
          [late.brief.id, late.draft.id],
        ]);
        expect(mine.map((p) => p.brief.id)).not.toContain(bare.id);
        expect(list.map((p) => p.brief.id)).not.toContain(otherPage.brief.id);
        expect(list.every((p) => p.brief.pageId === alpha && p.draft.pageId === alpha)).toBe(true);
        expect((await listAwaitingApproval(testDb.db, beta)).map((p) => p.brief.id)).toEqual([
          otherPage.brief.id,
        ]);
      });
    });
  });

  describe('reviews', () => {
    it('round-trips score, issues and passed, and lists by draft and by brief', async () => {
      const { row: b } = await brief(alpha, '2026-06-01#1');
      const { row: v1 } = await draft(alpha, b.id, 1);
      const { row: v2 } = await draft(alpha, b.id, 2);
      const issues = [{ kind: 'voice', detail: 'too formal', blocking: true }];

      const first = await insertReview(testDb.db, alpha, {
        draftId: v1.id,
        score: 6.5,
        issues,
        model: 'reviewer',
        promptVersion: 'reviewer-v1',
        passed: false,
      });
      await insertReview(testDb.db, alpha, {
        draftId: v2.id,
        score: 9,
        issues: [],
        model: 'reviewer',
        promptVersion: 'reviewer-v1',
        passed: true,
      });

      const forDraft = await listReviews(testDb.db, alpha, v1.id);
      expect(forDraft).toEqual([
        expect.objectContaining({
          id: first.id,
          pageId: alpha,
          draftId: v1.id,
          score: 6.5,
          issues,
          model: 'reviewer',
          promptVersion: 'reviewer-v1',
          passed: false,
        }),
      ]);
      const forBrief = await listReviewsForBrief(testDb.db, alpha, b.id);
      expect(forBrief.map((r) => [r.draftId, r.score, r.passed])).toEqual([
        [v1.id, 6.5, false],
        [v2.id, 9, true],
      ]);
      expect(await listReviews(testDb.db, beta, v1.id)).toEqual([]);
      expect(await listReviewsForBrief(testDb.db, beta, b.id)).toEqual([]);
    });

    it('refuses a review of a draft of another page', async () => {
      const { row: b } = await brief(alpha, '2026-06-02#1');
      const { row: d } = await draft(alpha, b.id);

      await expect(
        insertReview(testDb.db, beta, {
          draftId: d.id,
          score: 5,
          issues: [],
          model: 'm',
          promptVersion: 'reviewer-v1',
          passed: false,
        }),
      ).rejects.toThrow(`draft ${d.id} not found for page ${beta}`);
    });
  });

  describe('listPlannableArticles', () => {
    // Pages get their own articles here so that earlier tests' articles do not interfere.
    const opts = { minRelevance: 6, timelySince: TIMELY_SINCE, limit: 50 };
    const ids = async (pageId: PageId, o = opts) =>
      (await listPlannableArticles(testDb.db, pageId, o)).map((a) => a.id);

    it('offers only triaged, dated articles with enough relevance', async () => {
      const ok = await article(alpha, { relevance: 6 });
      const low = await article(alpha, { relevance: 5 });
      const pending = await article(alpha, { triage: 'pending' });
      const failed = await article(alpha, { triage: 'failed' });
      const unknownDate = await article(alpha, { dateUnknown: true });
      const noDate = await article(alpha, { publishedAt: null });

      const found = await ids(alpha);

      expect(found).toContain(ok);
      for (const excluded of [low, pending, failed, unknownDate, noDate]) {
        expect(found).not.toContain(excluded);
      }
    });

    it('drops a timely article older than the limit but keeps an old evergreen one', async () => {
      const old = new Date('2024-01-01T00:00:00Z');
      const oldTimely = await article(alpha, { timeliness: 'timely', publishedAt: old });
      const freshTimely = await article(alpha, { timeliness: 'timely' });
      const oldEvergreen = await article(alpha, { timeliness: 'evergreen', publishedAt: old });

      const found = await ids(alpha);

      expect(found).not.toContain(oldTimely);
      expect(found).toContain(freshTimely);
      expect(found).toContain(oldEvergreen);
    });

    it('orders by relevance, then newest, and applies the limit', async () => {
      const bestOld = await article(alpha, { relevance: 10, publishedAt: new Date('2026-02-20T00:00:00Z') });
      const bestNew = await article(alpha, { relevance: 10, publishedAt: new Date('2026-02-27T00:00:00Z') });

      const found = await ids(alpha);

      expect(found.slice(0, 2)).toEqual([bestNew, bestOld]);
      expect(await ids(alpha, { ...opts, limit: 1 })).toEqual([bestNew]);
    });

    it('maps the row, reading sensitivity and summary from the triage record', async () => {
      const id = await article(alpha, { relevance: 10, sensitivity: ['crime'], timeliness: 'timely' });
      const found = (await listPlannableArticles(testDb.db, alpha, opts)).find((a) => a.id === id);

      expect(found).toMatchObject({
        id,
        relevance: 10,
        timeliness: 'timely',
        sensitivity: ['crime'],
        publishedAt: new Date('2026-02-28T00:00:00Z'),
      });
      expect(found?.summary).toMatch(/^summary /);
      expect(found?.title).toMatch(/^title /);
      expect(found?.canonicalUrl).toMatch(/^https:\/\/example\.com\/alpha-news\//);
      expect(found?.body).toMatch(/^body /);
      expect(found?.fetchedAt).toBeInstanceOf(Date);
    });

    it('defaults sensitivity and summary when the triage record lacks them', async () => {
      const id = await article(alpha, { relevance: 10 });
      await testDb.db
        .updateTable('articles')
        .set({ triage: JSON.stringify({}) })
        .where('id', '=', id)
        .execute();

      const found = (await listPlannableArticles(testDb.db, alpha, opts)).find((a) => a.id === id);

      expect(found).toMatchObject({ sensitivity: [], summary: '' });
    });

    it('never offers another page its articles, and only its own briefs use them up', async () => {
      const betaArticle = await article(beta, { relevance: 10 });
      const shared = await article(alpha, { relevance: 10 });

      expect(await ids(alpha)).not.toContain(betaArticle);
      expect(await ids(beta)).toContain(betaArticle);
      expect(await ids(beta)).not.toContain(shared);

      // A brief of beta that names alpha's article id must not use it up for alpha.
      await brief(beta, '2026-07-01#1', { articleIds: [shared] });
      expect(await ids(alpha)).toContain(shared);

      await brief(alpha, '2026-07-01#1', { articleIds: [shared], status: 'dropped' });
      expect(await ids(alpha)).not.toContain(shared);
    });
  });
});
