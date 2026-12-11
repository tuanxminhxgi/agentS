// The only code that creates Facebook posts. The idempotency key is claimed before any remote call,
// and a post whose outcome is unknown keeps its key: better one post too few than two.
import { readFile, stat } from 'node:fs/promises';

import type { MetaConfig } from '../core/config/app-schema.js';
import type { PageId } from '../core/ids.js';
import type { Db } from '../db/connection.js';
import { type NewEvent, appendEvent } from '../db/repositories/events.js';
import {
  type PostRow,
  claimPost,
  markPostFailed,
  markPostRemote,
  resetFailedPost,
  updatePostRemoteStatus,
} from '../db/repositories/posts.js';
import {
  MetaError,
  type MetaErrorKind,
  MetaInvalidRequestError,
  MetaPublishInProgressError,
  MetaTransientError,
} from './errors.js';
import type { GraphClient } from './http.js';
import { assertSchedulable, toUnixSeconds } from './schedule.js';
import type { AccessToken, PageTokenProvider } from './token.js';

export interface PostStore {
  claim(
    pageId: PageId,
    p: Parameters<typeof claimPost>[2],
  ): ReturnType<typeof claimPost>;
  markRemote(pageId: PageId, id: string, p: Parameters<typeof markPostRemote>[3]): Promise<void>;
  markFailed(pageId: PageId, id: string): Promise<void>;
  resetFailed(
    pageId: PageId,
    id: string,
    p?: Parameters<typeof resetFailedPost>[3],
  ): Promise<boolean>;
  updateRemoteStatus(
    pageId: PageId,
    fbPostId: string,
    p: Parameters<typeof updatePostRemoteStatus>[3],
  ): Promise<boolean>;
  recordEvent(e: NewEvent): Promise<void>;
}

export function dbPostStore(db: Db): PostStore {
  return {
    claim: (pageId, p) => claimPost(db, pageId, p),
    markRemote: (pageId, id, p) => markPostRemote(db, pageId, id, p),
    markFailed: (pageId, id) => markPostFailed(db, pageId, id),
    resetFailed: (pageId, id, p) => resetFailedPost(db, pageId, id, p),
    updateRemoteStatus: (pageId, fbPostId, p) => updatePostRemoteStatus(db, pageId, fbPostId, p),
    async recordEvent(e) {
      await appendEvent(db, e);
    },
  };
}

export function memoryPostStore(): PostStore & { rows: PostRow[]; events: NewEvent[] } {
  const rows: PostRow[] = [];
  const events: NewEvent[] = [];
  const find = (pageId: PageId, id: string) =>
    rows.find((row) => row.pageId === pageId && row.id === id);
  const change = (row: PostRow, fields: Partial<PostRow>) =>
    Object.assign(row, fields, { updatedAt: new Date() });

  // The executor turns a throw into a rejection, as the database store does.
  const settle = <T>(fn: () => T) => new Promise<T>((resolve) => resolve(fn()));

  return {
    rows,
    events,
    claim: (pageId, p) =>
      settle(() => {
        const existing = rows.find((row) => row.idempotencyKey === p.idempotencyKey);
        if (existing) {
          if (existing.pageId !== pageId) {
            throw new Error('idempotency key belongs to another page');
          }
          return { row: { ...existing }, created: false };
        }
        const created = new Date();
        const row: PostRow = {
          ...p,
          id: String(rows.length + 1),
          pageId,
          fbPostId: null,
          status: 'pending',
          permalink: null,
          createdAt: created,
          updatedAt: created,
        };
        rows.push(row);
        return { row: { ...row }, created: true };
      }),
    markRemote: (pageId, id, p) =>
      settle(() => {
        const row = find(pageId, id);
        if (row) change(row, p);
      }),
    markFailed: (pageId, id) =>
      settle(() => {
        const row = find(pageId, id);
        if (row) change(row, { status: 'failed' });
      }),
    resetFailed: (pageId, id, p) =>
      settle(() => {
        const row = find(pageId, id);
        if (row?.status !== 'failed') return false;
        change(row, { ...p, status: 'pending' });
        return true;
      }),
    updateRemoteStatus: (pageId, fbPostId, p) =>
      settle(() => {
        const row = rows.find((item) => item.pageId === pageId && item.fbPostId === fbPostId);
        if (!row) return false;
        change(row, p);
        return true;
      }),
    recordEvent: (e) =>
      settle(() => {
        events.push(e);
      }),
  };
}

export type PublishMode = { kind: 'scheduled'; at: Date } | { kind: 'now' };

export interface PublishRequest {
  pageId: PageId;
  fbPageId: string;
  idempotencyKey: string;
  imagePath: string;
  caption: string;
  mode: PublishMode;
  draftId?: string | null;
}

export interface PublishResult {
  postId: string;
  fbPostId: string;
  status: 'scheduled' | 'published';
  scheduledAt: Date | null;
  reused: boolean;
}

export interface MetaPublisher {
  publishPhotoPost(req: PublishRequest): Promise<PublishResult>;
}

interface Photo {
  bytes: Uint8Array<ArrayBuffer>;
  type: 'image/jpeg' | 'image/png';
  name: string;
}

const MAX_CAPTION_LENGTH = 63_206;

const SIGNATURES = [
  { type: 'image/jpeg', name: 'photo.jpg', magic: [0xff, 0xd8, 0xff] },
  { type: 'image/png', name: 'photo.png', magic: [0x89, 0x50, 0x4e, 0x47] },
] as const;

/** Meta answered and said no, so no post exists. After any other failure of `/feed` one may. */
const REJECTED: ReadonlySet<MetaErrorKind> = new Set([
  'auth',
  'permission',
  'restricted',
  'rate-limit',
  'not-found',
  'invalid-request',
]);

async function loadPhoto(path: string, maxBytes: number): Promise<Photo> {
  const tooLarge = () => new MetaInvalidRequestError(`image is larger than ${maxBytes} bytes`);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new MetaInvalidRequestError(`image is not a file: ${path}`);
    // Checked before reading, so that a huge file is never loaded.
    if (info.size > maxBytes) throw tooLarge();
    bytes = new Uint8Array(await readFile(path));
  } catch (error) {
    if (error instanceof MetaError) throw error;
    throw new MetaInvalidRequestError(`image cannot be read: ${path}`);
  }
  if (bytes.length > maxBytes) throw tooLarge();

  const format = SIGNATURES.find(({ magic }) => magic.every((byte, i) => bytes[i] === byte));
  if (!format) throw new MetaInvalidRequestError(`image is not a JPEG or PNG: ${path}`);
  return { bytes, type: format.type, name: format.name };
}

/** A 2xx answer without an id: Meta may have done the work, so the outcome is unknown. */
function idOf(response: { id?: unknown }): string {
  if (typeof response.id !== 'string' || response.id === '') {
    throw new MetaTransientError('Graph API transient error: response without id');
  }
  return response.id;
}

export function createMetaPublisher(deps: {
  graph: GraphClient;
  tokens: PageTokenProvider;
  store: PostStore;
  config: MetaConfig;
  now?: () => Date;
}): MetaPublisher {
  const { graph, tokens, store, config } = deps;
  const now = deps.now ?? (() => new Date());

  /** Uploads the photo without publishing it and returns its id. */
  async function uploadPhoto(req: PublishRequest, token: AccessToken, photo: Photo) {
    const form = new FormData();
    form.set('source', new Blob([photo.bytes], { type: photo.type }), photo.name);
    form.set('published', 'false');
    if (req.mode.kind === 'scheduled') form.set('temporary', 'true');
    const response = await graph.request<{ id?: unknown }>({
      method: 'POST',
      path: `/${req.fbPageId}/photos`,
      token,
      form,
      retry: 'safe',
    });
    return idOf(response);
  }

  async function createFeedPost(req: PublishRequest, token: AccessToken, photoId: string) {
    const when: Record<string, string> =
      req.mode.kind === 'scheduled'
        ? { published: 'false', scheduled_publish_time: String(toUnixSeconds(req.mode.at)) }
        : { published: 'true' };
    const response = await graph.request<{ id?: unknown }>({
      method: 'POST',
      path: `/${req.fbPageId}/feed`,
      token,
      form: {
        message: req.caption,
        attached_media: JSON.stringify([{ media_fbid: photoId }]),
        ...when,
      },
      // A repeat after a lost or failed answer could post twice.
      retry: 'rate-limit-only',
    });
    return idOf(response);
  }

  /** Never the caption or a token: events are kept and read by people. */
  function record(req: PublishRequest, type: string, payload: Record<string, unknown>) {
    return store.recordEvent({
      pageId: req.pageId,
      runId: null,
      type,
      stage: 'publish',
      payload: { idempotencyKey: req.idempotencyKey, ...payload },
    });
  }

  return {
    async publishPhotoPost(req) {
      const { pageId, mode } = req;
      if (req.caption.trim() === '' || req.caption.length > MAX_CAPTION_LENGTH) {
        throw new MetaInvalidRequestError(
          `caption must have 1 to ${MAX_CAPTION_LENGTH} characters`,
        );
      }
      if (mode.kind === 'scheduled') assertSchedulable(mode.at, now(), config.schedule);
      const photo = await loadPhoto(req.imagePath, config.photo.maxBytes);

      const scheduledAt = mode.kind === 'scheduled' ? mode.at : null;
      const status = mode.kind === 'scheduled' ? 'scheduled' : 'published';
      const { row, created } = await store.claim(pageId, {
        idempotencyKey: req.idempotencyKey,
        draftId: req.draftId ?? null,
        scheduledAt,
      });

      if (!created) {
        if (row.fbPostId !== null) {
          const immediate = row.status === 'published' || row.scheduledAt === null;
          return {
            postId: row.id,
            fbPostId: row.fbPostId,
            status: immediate ? 'published' : 'scheduled',
            scheduledAt: row.scheduledAt,
            reused: true,
          };
        }
        // Only a failed row is tried again, and only by the one caller that resets it.
        if (row.status !== 'failed' || !(await store.resetFailed(pageId, row.id, { scheduledAt }))) {
          throw new MetaPublishInProgressError(
            `post ${row.id} of page ${pageId} is already being published or its outcome is unknown`,
          );
        }
      }

      let feedCalled = false;
      let fbPostId: string;
      try {
        const token = await tokens.tokenFor(req.fbPageId);
        const photoId = await uploadPhoto(req, token, photo);
        feedCalled = true;
        fbPostId = await createFeedPost(req, token, photoId);
      } catch (error) {
        const kind = error instanceof MetaError ? error.kind : null;
        const uncertain = feedCalled && (kind === null || !REJECTED.has(kind));
        if (!uncertain) await store.markFailed(pageId, row.id);
        await record(req, uncertain ? 'meta.post.uncertain' : 'meta.post.failed', {
          postId: row.id,
          kind: kind ?? 'unknown',
        });
        throw error;
      }

      // Outside the try: the post exists now, so a failure from here on must not free the key.
      await store.markRemote(pageId, row.id, { fbPostId, status });
      await record(req, `meta.post.${status}`, { postId: row.id, fbPostId });
      return { postId: row.id, fbPostId, status, scheduledAt, reused: false };
    },
  };
}
