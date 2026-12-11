// Comments on a Facebook post: the read path, and a moderator that can only hide and unhide.
// Comment text is untrusted input: it is returned as plain data and never interpreted here.
import { MetaInvalidRequestError, MetaTransientError } from './errors.js';
import type { GraphClient } from './http.js';
import type { PageTokenProvider } from './token.js';

export interface PostComment {
  id: string;
  message: string;
  createdAt: Date;
  author: { id: string; name: string } | null;
  isHidden: boolean;
  likeCount: number;
  replyCount: number;
}

export interface MetaModerator {
  hideComment(fbPageId: string, commentId: string): Promise<void>;
  unhideComment(fbPageId: string, commentId: string): Promise<void>;
}

interface CommentDeps {
  graph: GraphClient;
  tokens: PageTokenProvider;
}

interface CommentRow {
  id?: unknown;
  message?: unknown;
  created_time?: unknown;
  from?: { id?: unknown; name?: unknown } | null;
  is_hidden?: unknown;
  like_count?: unknown;
  comment_count?: unknown;
}

interface CommentsPage {
  data?: CommentRow[];
  paging?: { cursors?: { after?: string } };
}

const PAGE_SIZE = 100;
const DEFAULT_LIMIT = 500;
const COMMENT_FIELDS = 'id,message,created_time,from{id,name},is_hidden,like_count,comment_count';

/** Graph post ids are `<page-id>_<post-id>`; the page part selects the page token. */
function pageIdOfPost(fbPostId: string): string {
  const match = /^(\d+)_\d+$/.exec(fbPostId);
  if (!match) throw new TypeError(`not a Graph post id: ${fbPostId}`);
  return match[1]!;
}

/** Graph writes dates as `2026-12-10T09:30:00+0000`; the offset needs a colon for `Date`. */
function parseCreatedTime(value: string): Date {
  const date = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (Number.isNaN(date.getTime())) {
    throw new MetaInvalidRequestError('Graph API returned a comment with an unreadable created_time');
  }
  return date;
}

function toComment(row: CommentRow): PostComment {
  if (typeof row.id !== 'string' || typeof row.created_time !== 'string') {
    throw new MetaInvalidRequestError('Graph API returned a comment without id or created_time');
  }
  const from = row.from;
  const author =
    from && typeof from.id === 'string'
      ? { id: from.id, name: typeof from.name === 'string' ? from.name : '' }
      : null;
  return {
    id: row.id,
    // Returned unchanged: the caller decides what the text means.
    message: typeof row.message === 'string' ? row.message : '',
    createdAt: parseCreatedTime(row.created_time),
    author,
    isHidden: row.is_hidden === true,
    likeCount: typeof row.like_count === 'number' ? row.like_count : 0,
    replyCount: typeof row.comment_count === 'number' ? row.comment_count : 0,
  };
}

/**
 * Newest first. Pages with `cursors.after` only; `paging.next` is never followed because it
 * contains the token. Paging stops at the first comment older than `since`, at `limit`, or
 * when there is no further cursor.
 */
export async function listComments(
  deps: CommentDeps,
  fbPostId: string,
  opts: { since?: Date; limit?: number } = {},
): Promise<PostComment[]> {
  const pageId = pageIdOfPost(fbPostId);
  const limit = opts.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError('limit must be a positive integer');
  }
  const { since } = opts;
  const token = await deps.tokens.tokenFor(pageId);

  const comments: PostComment[] = [];
  let after: string | undefined;
  while (comments.length < limit) {
    const page: CommentsPage = await deps.graph.request<CommentsPage>({
      method: 'GET',
      path: `/${fbPostId}/comments`,
      token,
      query: {
        fields: COMMENT_FIELDS,
        filter: 'stream',
        order: 'reverse_chronological',
        limit: Math.min(PAGE_SIZE, limit - comments.length),
        ...(after === undefined ? {} : { after }),
      },
    });
    if (!Array.isArray(page.data)) {
      throw new MetaTransientError('Graph API transient error: comment list without data');
    }

    let reachedSince = false;
    for (const row of page.data) {
      const comment = toComment(row);
      if (since !== undefined && comment.createdAt < since) {
        reachedSince = true;
        break;
      }
      comments.push(comment);
      if (comments.length >= limit) break;
    }

    const next = page.paging?.cursors?.after;
    if (
      reachedSince ||
      comments.length >= limit ||
      page.data.length === 0 ||
      !next ||
      next === after
    ) {
      break;
    }
    after = next;
  }

  return comments.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** Only hides and unhides. It has no way to post, reply, delete or like. */
export function createMetaModerator(deps: CommentDeps): MetaModerator {
  const setHidden = async (fbPageId: string, commentId: string, hidden: boolean): Promise<void> => {
    if (!/^\d+$/.test(fbPageId)) throw new TypeError(`not a Facebook page id: ${fbPageId}`);
    if (!/^\d+(_\d+)*$/.test(commentId)) throw new TypeError(`not a Graph comment id: ${commentId}`);
    const token = await deps.tokens.tokenFor(fbPageId);
    // Hiding is idempotent, so a transient failure can be repeated safely.
    const body = await deps.graph.request<{ success?: unknown }>({
      method: 'POST',
      path: `/${commentId}`,
      token,
      form: { is_hidden: String(hidden) },
      retry: 'safe',
    });
    if (body.success !== true) {
      throw new MetaInvalidRequestError(
        `Graph API did not confirm that comment ${commentId} is ${hidden ? 'hidden' : 'visible'}`,
      );
    }
  };

  return {
    hideComment: (fbPageId, commentId) => setHidden(fbPageId, commentId, true),
    unhideComment: (fbPageId, commentId) => setHidden(fbPageId, commentId, false),
  };
}
