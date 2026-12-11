// What became of a post: the Graph API has no "failed" flag, so a scheduled post that is still
// unpublished after its time and a grace period counts as failed.
import type { MetaConfig } from '../core/config/app-schema.js';
import type { PageId } from '../core/ids.js';
import { MetaInvalidRequestError, MetaNotFoundError, MetaTransientError } from './errors.js';
import type { GraphClient } from './http.js';
import type { PostStore } from './publish.js';
import type { PageTokenProvider } from './token.js';

export interface MetaReadDeps {
  graph: GraphClient;
  tokens: PageTokenProvider;
  config: MetaConfig;
  now?: () => Date;
}

export interface RemotePostStatus {
  fbPostId: string;
  status: 'scheduled' | 'published' | 'failed' | 'deleted';
  scheduledAt: Date | null;
  publishedAt: Date | null;
  permalink: string | null;
}

interface PostFields {
  is_published?: boolean;
  /** Unix seconds. */
  scheduled_publish_time?: number;
  created_time?: string;
  permalink_url?: string;
}

/** The Facebook page of a post, whose token reads it. Digits only: the id goes into a path. */
export function pageIdOfPost(fbPostId: string): string {
  const pageId = /^(\d+)_\d+$/.exec(fbPostId)?.[1];
  if (pageId === undefined) {
    throw new MetaInvalidRequestError('a post id has the form <page id>_<post id>');
  }
  return pageId;
}

export async function getPostStatus(
  deps: MetaReadDeps,
  fbPostId: string,
): Promise<RemotePostStatus> {
  const token = await deps.tokens.tokenFor(pageIdOfPost(fbPostId));
  let post: PostFields;
  try {
    post = await deps.graph.request<PostFields>({
      method: 'GET',
      path: `/${fbPostId}`,
      token,
      query: { fields: 'id,is_published,scheduled_publish_time,created_time,permalink_url' },
    });
  } catch (error) {
    if (!(error instanceof MetaNotFoundError)) throw error;
    return { fbPostId, status: 'deleted', scheduledAt: null, publishedAt: null, permalink: null };
  }
  // An answer that does not say must not be recorded as a failed post.
  if (typeof post.is_published !== 'boolean') {
    throw new MetaTransientError('Graph API transient error: post without is_published');
  }

  const scheduledAt =
    post.scheduled_publish_time === undefined
      ? null
      : new Date(post.scheduled_publish_time * 1000);
  const permalink = post.permalink_url ?? null;
  if (post.is_published) {
    const publishedAt = post.created_time === undefined ? null : new Date(post.created_time);
    return { fbPostId, status: 'published', scheduledAt, publishedAt, permalink };
  }

  const now = deps.now?.() ?? new Date();
  const graceMs = deps.config.status.publishGraceMinutes * 60_000;
  // Without a time nothing will ever publish it.
  const waiting = scheduledAt !== null && now.getTime() - scheduledAt.getTime() <= graceMs;
  return {
    fbPostId,
    status: waiting ? 'scheduled' : 'failed',
    scheduledAt,
    publishedAt: null,
    permalink,
  };
}

/** `updated` is false when the page has no local row for the post. */
export async function refreshPostStatus(
  deps: MetaReadDeps & { store: Pick<PostStore, 'updateRemoteStatus'> },
  pageId: PageId,
  fbPostId: string,
): Promise<RemotePostStatus & { updated: boolean }> {
  const remote = await getPostStatus(deps, fbPostId);
  const updated = await deps.store.updateRemoteStatus(pageId, fbPostId, {
    status: remote.status,
    permalink: remote.permalink,
  });
  return { ...remote, updated };
}
