import { createHash, randomBytes } from 'node:crypto';
import { link, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';

export interface RunLockHolder {
  pid: number;
  startedAt: string;
  hostname: string;
}

export class RunLockHeldError extends Error {
  readonly holder: RunLockHolder | null;

  constructor(holder: RunLockHolder | null) {
    super(
      holder === null
        ? 'another run:daily is running (holder unknown)'
        : `another run:daily is running (pid ${holder.pid}, started ${holder.startedAt})`,
    );
    this.name = 'RunLockHeldError';
    this.holder = holder;
  }
}

export interface RunLock {
  readonly path: string;
  release(): Promise<void>;
}

export interface AcquireRunLockOptions {
  pid?: number;
  hostname?: string;
  now?: () => Date;
  isAlive?: (pid: number) => boolean;
  /** Age after which an unreadable lock file is considered abandoned. Default 12 h. */
  staleAfterMs?: number;
}

const DEFAULT_STALE_AFTER_MS = 12 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH: no such process. EPERM: it exists but belongs to someone else - still alive.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function parseHolder(raw: string): RunLockHolder | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { pid, startedAt, hostname } = value as Record<string, unknown>;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1) return null;
  if (typeof startedAt !== 'string' || typeof hostname !== 'string') return null;
  return { pid, startedAt, hostname };
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/**
 * Takes the single-instance lock at `path`. Exactly one holder per lock file: the file is created
 * exclusively (`wx`). A lock left by a dead process on this host, or an unreadable file older than
 * `staleAfterMs`, is replaced. A lock of a live process or of another host is never touched.
 * Rejects with `RunLockHeldError` when someone else holds it.
 */
export async function acquireRunLock(path: string, opts: AcquireRunLockOptions = {}): Promise<RunLock> {
  const pid = opts.pid ?? process.pid;
  const hostname = opts.hostname ?? os.hostname();
  const now = opts.now ?? ((): Date => new Date());
  const isAlive = opts.isAlive ?? processIsAlive;
  const staleAfterMs = opts.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;

  await mkdir(dirname(path), { recursive: true });

  const holder: RunLockHolder = { pid, startedAt: now().toISOString(), hostname };
  const body = `${JSON.stringify(holder)}\n`;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      const handle = await open(path, 'wx');
      try {
        await handle.writeFile(body, 'utf8');
      } finally {
        await handle.close();
      }
      return createLock(path, body);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }

    const raw = await readIfExists(path);
    if (raw === null) continue; // released between our create and our read: try again
    const existing = parseHolder(raw);

    if (existing !== null) {
      if (existing.hostname !== hostname || isAlive(existing.pid)) throw new RunLockHeldError(existing);
    } else {
      // Unreadable: a holder may be between `open` and `write`, so only an old file counts as abandoned.
      const mtimeMs = await mtimeOf(path);
      if (mtimeMs === null) continue;
      if (now().getTime() - mtimeMs <= staleAfterMs) throw new RunLockHeldError(null);
    }

    await removeStale(path, raw);
  }

  throw new RunLockHeldError(null);
}

function createLock(lockPath: string, body: string): RunLock {
  let released = false;
  return {
    path: lockPath,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      // Only delete our own file: if it was replaced by someone else, leave theirs alone.
      if ((await readIfExists(lockPath)) !== body) return;
      try {
        await unlink(lockPath);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
    },
  };
}

/**
 * Removes the stale lock we just judged abandoned. The file is renamed away first (atomic, so only one
 * of several racing recoverers succeeds) and its content is checked: if it is not what we judged stale,
 * we grabbed a fresh lock by mistake and put it back.
 */
async function removeStale(lockPath: string, judgedRaw: string): Promise<void> {
  const aside = `${lockPath}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await rename(lockPath, aside);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return; // someone else recovered it first
    throw error;
  }
  const moved = await readIfExists(aside);
  if (moved !== judgedRaw) {
    try {
      await link(aside, lockPath); // no-overwrite restore
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
  }
  await unlink(aside).catch(() => undefined);
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

async function mtimeOf(file: string): Promise<number | null> {
  try {
    return (await stat(file)).mtimeMs;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

/** `<$XDG_RUNTIME_DIR or os.tmpdir()>/agents-run-daily-<first 8 hex of sha1(repo path)>.lock` */
export function defaultLockPath(repoDir: string, env: NodeJS.ProcessEnv): string {
  const runtimeDir = env.XDG_RUNTIME_DIR;
  const dir = runtimeDir !== undefined && runtimeDir !== '' ? runtimeDir : os.tmpdir();
  const digest = createHash('sha1').update(resolve(repoDir)).digest('hex').slice(0, 8);
  return join(dir, `agents-run-daily-${digest}.lock`);
}
