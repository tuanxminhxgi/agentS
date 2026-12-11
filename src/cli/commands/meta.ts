// The `meta:*` commands: "phase 0", the proof that the Meta setup works before any content exists.
// Nothing here may print a token, the app secret or the database URL.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { ConfigError, type LoadedConfig, loadConfig } from '../../core/config/loader.js';
import { createDb, type Db } from '../../db/connection.js';
import { getPage, upsertPage } from '../../db/repositories/pages.js';
import {
  MetaError,
  type MetaErrorKind,
  MetaScheduleWindowError,
  type MetricValue,
  type PublishMode,
  assertSchedulable,
  createMetaClient,
  dbPostStore,
  matchPages,
  pageIdOfPost,
} from '../../meta/index.js';
import type { CliCommand, CliIo } from './index.js';

type MetaCommandName = 'meta:pages' | 'meta:post-test' | 'meta:status' | 'meta:insights';

/** Bad arguments: exit code 2, and no call has been made. */
class UsageError extends Error {}

const SHARED = { 'config-dir': { type: 'string' }, json: { type: 'boolean' } } as const;
const SHARED_USAGE = '[--config-dir <path>] [--json]';

const HINTS: Partial<Record<MetaErrorKind, string>> = {
  auth: 'check META_SYSTEM_USER_TOKEN',
  permission: 'check the App Review and Business Verification status of the Meta app',
};

// An explicit offset: a bare time typed in Vietnam would otherwise be off by seven hours.
const ISO_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** `parseArgs` refuses an unknown option or a missing value with an `ERR_PARSE_ARGS_*` code. */
const isUsageError = (error: unknown): error is Error =>
  error instanceof UsageError ||
  Boolean((error as { code?: string } | null)?.code?.startsWith?.('ERR_PARSE_ARGS'));

function parseAt(value: string): Date {
  const match = ISO_WITH_OFFSET.exec(value);
  const at = new Date(value);
  // `Date` would move 30 February into March instead of refusing it.
  const [year = 0, month = 0, day = 0] = (match?.slice(1, 4) ?? []).map(Number);
  if (!match || Number.isNaN(at.getTime()) || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) {
    throw new UsageError('--at needs an ISO time with an offset, like 2026-01-31T19:00:00+07:00');
  }
  return at;
}

function parsePost(value: string | undefined): { fbPostId: string; fbPageId: string } {
  if (value === undefined) throw new UsageError('--post is required');
  try {
    return { fbPostId: value, fbPageId: pageIdOfPost(value) };
  } catch (error) {
    throw new UsageError(`--post: ${(error as Error).message}`);
  }
}

/** The first 12 hex digits of the SHA-256 of the file. */
async function imageDigest(path: string): Promise<string> {
  try {
    // A device or a pipe would never end.
    if (!(await stat(path)).isFile()) throw new Error('not a file');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest('hex').slice(0, 12);
  } catch {
    throw new UsageError(`cannot read image: ${path}`);
  }
}

const readConfig = (io: CliIo, dir: string | undefined): Promise<LoadedConfig> =>
  loadConfig(resolve(io.cwd, dir ?? 'config'));

const metricText = (value: MetricValue) =>
  typeof value === 'number'
    ? String(value)
    : Object.entries(value)
        .map(([key, count]) => `${key}=${count}`)
        .join(' ');

function report(name: string, usage: string, error: unknown, io: CliIo): number {
  if (isUsageError(error)) {
    io.err(`${name}: ${error.message}`);
    io.err(`usage: ${name} ${usage}`);
    return 2;
  }
  if (error instanceof MetaError) {
    io.err(`${error.kind}: ${error.message}`);
    const hint = HINTS[error.kind];
    if (hint !== undefined) io.err(`hint: ${hint}`);
    return 1;
  }
  if (error instanceof ConfigError) {
    io.err(`config: ${error.message}`);
    return 1;
  }
  // Graph failures are all MetaErrors, so a coded error is the database's. Its message can echo
  // parts of the connection string: only the code is printed.
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') io.err(`database error (${code})`);
  else io.err(error instanceof Error ? error.message : String(error));
  return 1;
}

function command(
  name: MetaCommandName,
  summary: string,
  usage: string,
  run: (args: string[], io: CliIo) => Promise<void>,
): CliCommand {
  return {
    summary,
    async run(args, io) {
      try {
        await run(args, io);
        return 0;
      } catch (error) {
        return report(name, `${usage} ${SHARED_USAGE}`, error, io);
      }
    },
  };
}

export function createMetaCommands(
  deps: { fetch?: typeof fetch; openDb?: (io: CliIo) => Db | null; now?: () => Date } = {},
): Record<MetaCommandName, CliCommand> {
  const now = deps.now ?? (() => new Date());
  const openDb =
    deps.openDb ??
    ((io: CliIo) => (io.env.DATABASE_URL ? createDb(io.env.DATABASE_URL) : null));

  async function withDb(io: CliIo, work: (db: Db | null) => Promise<void>): Promise<void> {
    const db = openDb(io);
    try {
      await work(db);
    } finally {
      await db?.destroy();
    }
  }

  const connect = (config: LoadedConfig, io: CliIo) =>
    createMetaClient({ config: config.app.meta, env: io.env, fetch: deps.fetch, now });

  const pages = command(
    'meta:pages',
    'list the Facebook pages the System User manages and sync them',
    '[--no-sync]',
    async (args, io) => {
      const { values } = parseArgs({
        args,
        options: { ...SHARED, 'no-sync': { type: 'boolean' } },
      });
      const config = await readConfig(io, values['config-dir']);
      const meta = connect(config, io);

      const print = (result: ReturnType<typeof matchPages>) => {
        if (values.json) return io.out(JSON.stringify(result));
        for (const p of result.matched) io.out(`${p.key}  ${p.fbPageId}  ${p.remoteName}`);
        for (const p of result.unmapped) io.out(`(no profile)  ${p.fbPageId}  ${p.name}`);
        for (const p of result.noAccess) io.out(`no access: ${p.key}  ${p.fbPageId}`);
      };

      if (values['no-sync']) {
        print(matchPages(config.pages, await meta.pages.list()));
        return;
      }
      await withDb(io, async (db) => {
        if (!db) throw new UsageError('DATABASE_URL is not set (--no-sync only lists the pages)');
        print(await meta.pages.sync(db, config.pages));
      });
    },
  );

  const postTest = command(
    'meta:post-test',
    'schedule one test photo post on one page',
    '--page <key> --image <path> (--at <iso-with-offset> | --now: publishes at once, ' +
      'test pages only) [--caption <text>] [--key <idempotency-key>]',
    async (args, io) => {
      const { values } = parseArgs({
        args,
        options: {
          ...SHARED,
          page: { type: 'string' },
          image: { type: 'string' },
          at: { type: 'string' },
          now: { type: 'boolean' },
          caption: { type: 'string' },
          key: { type: 'string' },
        },
      });
      if (values.page === undefined) throw new UsageError('--page is required');
      if (values.image === undefined) throw new UsageError('--image is required');
      if ((values.at === undefined) === (values.now === undefined)) {
        throw new UsageError('give exactly one of --at and --now');
      }
      if (values.key === '') throw new UsageError('--key must not be empty');
      const mode: PublishMode =
        values.at === undefined ? { kind: 'now' } : { kind: 'scheduled', at: parseAt(values.at) };

      const config = await readConfig(io, values['config-dir']);
      const profile = [...config.pages.values()].find((page) => page.key === values.page);
      if (!profile) throw new UsageError(`unknown page: ${values.page}`);
      if (mode.kind === 'scheduled') {
        try {
          assertSchedulable(mode.at, now(), config.app.meta.schedule);
        } catch (error) {
          if (!(error instanceof MetaScheduleWindowError)) throw error;
          throw new UsageError(error.message);
        }
      }

      const imagePath = resolve(io.cwd, values.image);
      const atText = mode.kind === 'scheduled' ? mode.at.toISOString() : null;
      const idempotencyKey =
        values.key ??
        `post-test:${profile.key}:${atText ?? 'now'}:${await imageDigest(imagePath)}`;

      await withDb(io, async (db) => {
        if (!db) throw new UsageError('DATABASE_URL is not set');
        const meta = connect(config, io);
        // The posts row refers to the page row, which may not have been synced yet.
        if (!(await getPage(db, profile.key))) {
          const { key: id, facebookPageId: fbPageId, name, niche } = profile;
          await upsertPage(db, { id, fbPageId, name, niche });
        }
        const result = await meta.publisher(dbPostStore(db)).publishPhotoPost({
          pageId: profile.key,
          fbPageId: profile.facebookPageId,
          idempotencyKey,
          imagePath,
          caption: values.caption ?? `agentS test post ${atText ?? now().toISOString()}`,
          mode,
        });
        io.out(
          values.json
            ? JSON.stringify(result)
            : `${result.fbPostId}  ${result.status}${result.reused ? '  reused' : ''}`,
        );
      });
    },
  );

  const status = command(
    'meta:status',
    'show the status of one post',
    '--post <page-id>_<post-id>',
    async (args, io) => {
      const { values } = parseArgs({ args, options: { ...SHARED, post: { type: 'string' } } });
      const { fbPostId, fbPageId } = parsePost(values.post);
      const config = await readConfig(io, values['config-dir']);
      const profile = [...config.pages.values()].find((page) => page.facebookPageId === fbPageId);
      const meta = connect(config, io);

      await withDb(io, async (db) => {
        let result;
        let reason: string | undefined;
        if (profile && db) {
          result = await meta.reader.refreshPostStatus(dbPostStore(db), profile.key, fbPostId);
          if (!result.updated) reason = 'no local row for this post';
        } else {
          result = { ...(await meta.reader.getPostStatus(fbPostId)), updated: false };
          reason = profile ? 'DATABASE_URL is not set' : `no profile for Facebook page ${fbPageId}`;
        }

        if (values.json) return io.out(JSON.stringify({ ...result, reason }));
        io.out(`status: ${result.status}`);
        io.out(`permalink: ${result.permalink ?? '(none)'}`);
        if (reason !== undefined) io.out(`local: not updated (${reason})`);
      });
    },
  );

  const insights = command(
    'meta:insights',
    'show the numbers of one post',
    '--post <page-id>_<post-id>',
    async (args, io) => {
      const { values } = parseArgs({ args, options: { ...SHARED, post: { type: 'string' } } });
      const { fbPostId } = parsePost(values.post);
      const config = await readConfig(io, values['config-dir']);
      const result = await connect(config, io).reader.getPostInsights(fbPostId);

      if (values.json) return io.out(JSON.stringify(result));
      for (const [metric, value] of Object.entries(result.metrics)) {
        io.out(`${metric}  ${metricText(value)}`);
      }
      if (result.unsupported.length > 0) io.out(`unsupported: ${result.unsupported.join(', ')}`);
    },
  );

  return {
    'meta:pages': pages,
    'meta:post-test': postTest,
    'meta:status': status,
    'meta:insights': insights,
  };
}

export const metaCommands = createMetaCommands();
