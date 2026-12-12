// The owner audit: a small daily sample of posts for the owner to score, and how those scores
// compare with the reviewer's. Reads across pages (an admin report).
import { createHash } from 'node:crypto';

import { asPageId, type PageId } from '../core/ids.js';
import type { Db } from '../db/connection.js';
import { upsertAuditScore } from '../db/repositories/audit-scores.js';
import { zonedTimeToUtc } from '../ingest/dates.js';

export interface AuditSampleItem {
  postId: string;
  pageId: PageId;
  permalink: string | null;
  scheduledAt: Date;
  reviewerScore: number | null;
}

export class NotFoundError extends Error {}

export interface CalibrationReport {
  since: Date;
  n: number;
  meanAbsDiff: number | null;
  spearman: number | null;
  byPage: Record<string, number>;
  lenient: { postId: string; pageId: PageId; owner: number; reviewer: number }[];
}

const DAY_MS = 86_400_000;
const LENIENT_OWNER_MAX = 2;
const LENIENT_LISTED = 10;

/** The score of each draft's latest passing review; drafts without one are absent. */
async function latestPassingScores(db: Db, draftIds: string[]): Promise<Map<string, number>> {
  if (draftIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('reviews')
    .select(['draft_id', 'score'])
    .where('draft_id', 'in', draftIds)
    .where('passed', '=', true)
    .orderBy('id')
    .execute();
  // Later entries replace earlier ones.
  return new Map(rows.map((row) => [row.draft_id, Number(row.score)]));
}

function dayRange(date: string, timeZone: string): { from: Date; to: Date } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError(`not a YYYY-MM-DD date: ${date}`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return {
    from: zonedTimeToUtc({ year, month, day }, timeZone),
    to: zonedTimeToUtc({ year, month, day: day + 1 }, timeZone),
  };
}

/**
 * The same posts in the same order for the same date and data. Each post's place in the draw
 * depends only on the date and its id, so a post leaving the candidates does not reshuffle the rest.
 */
export async function pickAuditSample(
  db: Db,
  date: string,
  opts: { timezone: string; share: number },
): Promise<AuditSampleItem[]> {
  const { from, to } = dayRange(date, opts.timezone);
  const candidates = await db
    .selectFrom('posts')
    .leftJoin('audit_scores', 'audit_scores.post_id', 'posts.id')
    .select([
      'posts.id',
      'posts.page_id',
      'posts.draft_id',
      'posts.permalink',
      'posts.scheduled_at',
    ])
    .where('posts.status', 'in', ['scheduled', 'published'])
    .where('posts.draft_id', 'is not', null)
    .where('posts.scheduled_at', '>=', from)
    .where('posts.scheduled_at', '<', to)
    .where('audit_scores.id', 'is', null)
    .$narrowType<{ draft_id: string; scheduled_at: Date }>()
    .execute();
  if (candidates.length === 0 || opts.share <= 0) return [];

  const size = Math.max(1, Math.round(candidates.length * opts.share));
  const picked = candidates
    .map((post) => ({ post, key: createHash('sha256').update(`${date}:${post.id}`).digest('hex') }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(0, size)
    .map(({ post }) => post);
  const scores = await latestPassingScores(
    db,
    picked.map((post) => post.draft_id),
  );
  return picked.map((post) => ({
    postId: post.id,
    pageId: asPageId(post.page_id),
    permalink: post.permalink,
    scheduledAt: post.scheduled_at,
    reviewerScore: scores.get(post.draft_id) ?? null,
  }));
}

export async function recordAuditScore(
  db: Db,
  postId: string,
  score: number,
  note: string | null,
): Promise<{ pageId: PageId; created: boolean }> {
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    throw new RangeError(`score must be a whole number from 1 to 5, got ${score}`);
  }
  // Anything that is not a bigint would make the database reject the query instead.
  const post = /^\d{1,18}$/.test(postId)
    ? await db.selectFrom('posts').select('page_id').where('id', '=', postId).executeTakeFirst()
    : undefined;
  if (!post) throw new NotFoundError(`post ${postId} not found`);

  const pageId = asPageId(post.page_id);
  const { created } = await upsertAuditScore(db, pageId, { postId, score, note });
  return { pageId, created };
}

/** 1-based ranks; equal values share the mean of their places. */
function ranks(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((value) => (sorted.indexOf(value) + sorted.lastIndexOf(value)) / 2 + 1);
}

/** Null below three pairs, and when one side gave every post the same score. */
function spearmanCorrelation(pairs: { owner: number; reviewer: number }[]): number | null {
  if (pairs.length < 3) return null;
  const owner = ranks(pairs.map((pair) => pair.owner));
  const reviewer = ranks(pairs.map((pair) => pair.reviewer));
  const mean = (pairs.length + 1) / 2;
  let covariance = 0;
  let ownerVariance = 0;
  let reviewerVariance = 0;
  owner.forEach((rank, i) => {
    const x = rank - mean;
    const y = (reviewer[i] ?? mean) - mean;
    covariance += x * y;
    ownerVariance += x * x;
    reviewerVariance += y * y;
  });
  if (ownerVariance === 0 || reviewerVariance === 0) return null;
  return covariance / Math.sqrt(ownerVariance * reviewerVariance);
}

/** Pairs are the posts scored in the last `days` days that have a passing review. */
export async function buildCalibrationReport(
  db: Db,
  opts: { now: Date; days: number; threshold: number },
): Promise<CalibrationReport> {
  const since = new Date(opts.now.getTime() - opts.days * DAY_MS);
  const rows = await db
    .selectFrom('audit_scores')
    .innerJoin('posts', 'posts.id', 'audit_scores.post_id')
    .select(['posts.id', 'posts.page_id', 'posts.draft_id', 'audit_scores.score'])
    .where('audit_scores.updated_at', '>=', since)
    .where('posts.draft_id', 'is not', null)
    .orderBy('posts.id')
    .$narrowType<{ draft_id: string }>()
    .execute();
  const scores = await latestPassingScores(
    db,
    rows.map((row) => row.draft_id),
  );
  const pairs = rows.flatMap((row) => {
    const reviewer = scores.get(row.draft_id);
    if (reviewer === undefined) return [];
    return [{ postId: row.id, pageId: asPageId(row.page_id), owner: row.score, reviewer }];
  });

  const byPage: Record<string, number> = {};
  for (const pair of pairs) byPage[pair.pageId] = (byPage[pair.pageId] ?? 0) + 1;
  // The owner's 1-5 on the reviewer's 0-10 scale.
  const totalDiff = pairs.reduce(
    (sum, pair) => sum + Math.abs((pair.owner - 1) * 2.5 - pair.reviewer),
    0,
  );
  return {
    since,
    n: pairs.length,
    meanAbsDiff: pairs.length === 0 ? null : totalDiff / pairs.length,
    spearman: spearmanCorrelation(pairs),
    byPage,
    // Worst first, so that a shortened list keeps the worst.
    lenient: pairs
      .filter((pair) => pair.owner <= LENIENT_OWNER_MAX && pair.reviewer >= opts.threshold)
      .sort((a, b) => a.owner - b.owner || b.reviewer - a.reviewer),
  };
}

export function renderCalibration(r: CalibrationReport): string {
  const lines = ['## Reviewer calibration', ''];
  if (r.n === 0) return [...lines, 'No owner scores yet.'].join('\n');

  const fixed = (value: number | null) => (value === null ? 'n/a' : value.toFixed(2));
  lines.push(
    `- n: ${r.n}`,
    `- Mean absolute difference (0-10 scale): ${fixed(r.meanAbsDiff)}`,
    `- Spearman correlation: ${fixed(r.spearman)}`,
  );
  if (r.lenient.length > 0) {
    lines.push('', 'Passed by the reviewer, scored low by the owner:', '');
    for (const p of r.lenient.slice(0, LENIENT_LISTED)) {
      lines.push(`- post ${p.postId} (${p.pageId}): owner ${p.owner}/5, reviewer ${p.reviewer}/10`);
    }
  }
  return lines.join('\n');
}
