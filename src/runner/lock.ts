import { createHash } from 'node:crypto';
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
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

    // Judge once without the guard so a live holder is reported cheaply and a fresh lock is never touched.
    if ((await judge(path)) === 'gone') continue; // released between our create and our read: try again

    // Recovery is serialised by a guard file: judge again under the guard, then remove. Inside the guard
    // nobody else removes a lock, and nobody can create one while the file exists, so the file we remove
    // is exactly the one we just judged stale - a live lock never disappears.
    await withRecoveryGuard(path, async () => {
      if ((await judge(path)) === 'stale') await unlinkIfExists(path);
    });
  }

  throw new RunLockHeldError(null);

  /** 'gone': no lock file. 'stale': abandoned. Throws RunLockHeldError when someone legitimately holds it. */
  async function judge(file: string): Promise<'gone' | 'stale'> {
    const raw = await readIfExists(file);
    if (raw === null) return 'gone';
    const existing = parseHolder(raw);
    if (existing !== null) {
      if (existing.hostname !== hostname || isAlive(existing.pid)) throw new RunLockHeldError(existing);
      return 'stale';
    }
    // Unreadable: a holder may be between `open` and `write`, so only an old file counts as abandoned.
    const mtimeMs = await mtimeOf(file);
    if (mtimeMs === null) return 'gone';
    if (now().getTime() - mtimeMs <= staleAfterMs) throw new RunLockHeldError(null);
    return 'stale';
  }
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

const GUARD_STALE_MS = 30_000;
const GUARD_WAIT_MS = 5_000;
const GUARD_POLL_MS = 5;

/**
 * Runs `fn` while holding `<lock>.recover`, created exclusively (`wx`), so at most one caller at a time
 * removes a stale lock. The guard only lives for a few file operations; one left behind by a crash is
 * removed once it is older than GUARD_STALE_MS. If it stays busy for GUARD_WAIT_MS we give up and report
 * the lock as held.
 */
async function withRecoveryGuard(lockPath: string, fn: () => Promise<void>): Promise<void> {
  const guardPath = `${lockPath}.recover`;
  const deadline = Date.now() + GUARD_WAIT_MS;
  let spins = 0;
  for (;;) {
    try {
      await (await open(guardPath, 'wx')).close();
      break;
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
    const mtimeMs = await mtimeOf(guardPath);
    if (mtimeMs !== null && Date.now() - mtimeMs > GUARD_STALE_MS) await unlinkIfExists(guardPath);
    else if (Date.now() > deadline) throw new RunLockHeldError(null);
    else {
      // The guard is normally held for well under a millisecond: yield first, back off only if it lingers.
      spins += 1;
      await new Promise<void>((resolve) => (spins < 50 ? setImmediate(resolve) : setTimeout(resolve, GUARD_POLL_MS)));
    }
  }
  try {
    await fn();
  } finally {
    await unlinkIfExists(guardPath);
  }
}

async function unlinkIfExists(file: string): Promise<void> {
  try {
    await unlink(file);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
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
