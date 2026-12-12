// Insight numbers per post and window: what is still to collect, and what was collected.
import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import { selectForPage } from './scope.js';

const HOUR_MS = 3_600_000;

export interface DuePost {
  postId: string;
  fbPostId: string;
  scheduledAt: Date;
  status: 'scheduled' | 'published';
  due: { window: string; dueAt: Date }[];
}

/**
 * Posts with at least one window that is due and has no row yet, oldest first. A window is due
 * `hours` after `scheduledAt`, and stays due however late it is, up to `maxPostAgeDays`.
 */
export async function listDuePosts(
  db: Db,
  pageId: PageId,
  opts: {
    now: Date;
    windows: { name: string; hours: number }[];
    maxPostAgeDays: number;
    limit: number;
  },
): Promise<DuePost[]> {
  const before = (hours: number) => new Date(opts.now.getTime() - hours * HOUR_MS);

  const posts = await selectForPage(db, 'posts', pageId)
    .select(['id', 'fb_post_id', 'scheduled_at', 'status'])
    .where('fb_post_id', 'is not', null)
    .where('status', 'in', ['scheduled', 'published'])
    .where('scheduled_at', '>=', before(opts.maxPostAgeDays * 24))
    // In the query, not afterwards, so that `limit` counts only posts with something to collect.
    .where((eb) =>
      eb.or(
        opts.windows.map((window) =>
          eb.and([
            eb('scheduled_at', '<=', before(window.hours)),
            eb.not(
              eb.exists(
                eb
                  .selectFrom('post_metrics')
                  .select('post_metrics.id')
                  .where('post_metrics.page_id', '=', pageId)
                  .whereRef('post_metrics.post_id', '=', 'posts.id')
                  .where('post_metrics.window', '=', window.name),
              ),
            ),
          ]),
        ),
      ),
    )
    .orderBy('scheduled_at')
    .orderBy('id')
    .limit(opts.limit)
    .$narrowType<{ fb_post_id: string; scheduled_at: Date }>()
    .execute();
  if (posts.length === 0) return [];

  const rows = await selectForPage(db, 'post_metrics', pageId)
    .select(['post_id', 'window'])
    .where(
      'post_id',
      'in',
      posts.map((post) => post.id),
    )
    .execute();
  const collected = new Set(rows.map((row) => `${row.post_id} ${row.window}`));

  return posts.map((post) => ({
    postId: post.id,
    fbPostId: post.fb_post_id,
    scheduledAt: post.scheduled_at,
    status: post.status as DuePost['status'],
    due: opts.windows
      .filter((window) => !collected.has(`${post.id} ${window.name}`))
      .map((window) => ({
        window: window.name,
        dueAt: new Date(post.scheduled_at.getTime() + window.hours * HOUR_MS),
      }))
      .filter((window) => window.dueAt <= opts.now),
  }));
}

/** Stores one window of a post; a stored row is never changed. The post has to belong to the page. */
export async function insertPostMetrics(
  db: Db,
  pageId: PageId,
  m: { postId: string; window: string; metrics: Record<string, unknown>; collectedAt: Date },
): Promise<{ created: boolean }> {
  const post = await selectForPage(db, 'posts', pageId)
    .select('id')
    .where('id', '=', m.postId)
    .executeTakeFirst();
  if (!post) throw new Error(`post ${m.postId} not found for page ${pageId}`);

  const inserted = await db
    .insertInto('post_metrics')
    .values({
      page_id: pageId,
      post_id: m.postId,
      window: m.window,
      metrics: JSON.stringify(m.metrics),
      collected_at: m.collectedAt,
    })
    .onConflict((oc) => oc.columns(['post_id', 'window']).doNothing())
    .returning('id')
    .executeTakeFirst();
  return { created: inserted !== undefined };
}

/**
 * The posts that reached Facebook (so not `pending` or `failed`) and were scheduled from `since`
 * to `until` inclusive, oldest first, each with its brief's attributes, the length of its caption
 * and the metrics of one window.
 */
export async function listPostFacts(
  db: Db,
  pageId: PageId,
  opts: { window: string; since: Date; until: Date },
): Promise<
  {
    postId: string;
    scheduledAt: Date;
    status: string;
    attributes: Record<string, unknown> | null;
    captionChars: number | null;
    metrics: Record<string, unknown> | null;
  }[]
> {
  // Subqueries rather than joins: the page filter of `selectForPage` is an unqualified `page_id`.
  const rows = await selectForPage(db, 'posts', pageId)
    .select((eb) => [
      'id',
      'scheduled_at',
      'status',
      eb
        .selectFrom('drafts')
        .innerJoin('briefs', 'briefs.id', 'drafts.brief_id')
        .select('briefs.attributes')
        .where('drafts.page_id', '=', pageId)
        .where('briefs.page_id', '=', pageId)
        .whereRef('drafts.id', '=', 'posts.draft_id')
        .as('attributes'),
      eb
        .selectFrom('drafts')
        .select((draft) => draft.fn<number | null>('char_length', ['drafts.caption']).as('chars'))
        .where('drafts.page_id', '=', pageId)
        .whereRef('drafts.id', '=', 'posts.draft_id')
        .as('caption_chars'),
      eb
        .selectFrom('post_metrics')
        .select('post_metrics.metrics')
        .where('post_metrics.page_id', '=', pageId)
        .whereRef('post_metrics.post_id', '=', 'posts.id')
        .where('post_metrics.window', '=', opts.window)
        .as('metrics'),
    ])
    .where('status', 'in', ['scheduled', 'published', 'deleted'])
    .where('scheduled_at', '>=', opts.since)
    .where('scheduled_at', '<=', opts.until)
    .orderBy('scheduled_at')
    .orderBy('id')
    .$narrowType<{ scheduled_at: Date }>()
    .execute();

  return rows.map((row) => {
    const attributes = row.attributes as Record<string, unknown> | null;
    return {
      postId: row.id,
      scheduledAt: row.scheduled_at,
      status: row.status,
      attributes: attributes && Object.keys(attributes).length > 0 ? attributes : null,
      captionChars: row.caption_chars,
      metrics: row.metrics as Record<string, unknown> | null,
    };
  });
}
