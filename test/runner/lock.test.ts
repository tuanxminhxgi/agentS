import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { acquireRunLock, defaultLockPath, RunLockHeldError } from '../../src/runner/lock.js';

let dir: string;
let lockPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(os.tmpdir(), 'run-lock-'));
  lockPath = join(dir, 'sub', 'run.lock');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const startedAt = new Date('2026-12-12T05:30:00.000Z');
const first = { pid: 4242, hostname: 'host-a', now: (): Date => startedAt, isAlive: (): boolean => true };

async function exists(file: string): Promise<boolean> {
  return readFile(file).then(
    () => true,
    () => false,
  );
}

async function storedPid(): Promise<number> {
  return (JSON.parse(await readFile(lockPath, 'utf8')) as { pid: number }).pid;
}

describe('acquireRunLock', () => {
  it('creates the parent directory and writes the holder as JSON', async () => {
    const lock = await acquireRunLock(lockPath, first);

    expect(lock.path).toBe(lockPath);
    expect(JSON.parse(await readFile(lockPath, 'utf8'))).toEqual({
      pid: 4242,
      startedAt: startedAt.toISOString(),
      hostname: 'host-a',
    });
  });

  it('reports the holder to a second caller', async () => {
    await acquireRunLock(lockPath, first);

    const error = await acquireRunLock(lockPath, { ...first, pid: 5000 }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RunLockHeldError);
    const held = error as RunLockHeldError;
    expect(held.holder).toEqual({ pid: 4242, startedAt: startedAt.toISOString(), hostname: 'host-a' });
    expect(held.message).toBe(`another run:daily is running (pid 4242, started ${startedAt.toISOString()})`);
  });

  it('can be acquired again after release; releasing twice is a no-op', async () => {
    const lock = await acquireRunLock(lockPath, first);
    await lock.release();
    expect(await exists(lockPath)).toBe(false);

    const second = await acquireRunLock(lockPath, { ...first, pid: 5000 });
    await lock.release(); // stale handle must not delete the new holder's file
    expect(await storedPid()).toBe(5000);

    await second.release();
    await second.release();
    expect(await exists(lockPath)).toBe(false);
  });

  it('replaces a lock whose process is dead', async () => {
    await acquireRunLock(lockPath, first);

    const lock = await acquireRunLock(lockPath, { ...first, pid: 5000, isAlive: () => false });

    expect(await storedPid()).toBe(5000);
    await lock.release();
  });

  it('never steals a lock from another host, even if the pid looks dead', async () => {
    await acquireRunLock(lockPath, first);

    const error = await acquireRunLock(lockPath, {
      ...first,
      pid: 5000,
      hostname: 'host-b',
      isAlive: () => false,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RunLockHeldError);
    expect(await storedPid()).toBe(4242);
  });

  it('checks the real process table by default: the current process counts as alive', async () => {
    await acquireRunLock(lockPath, { pid: process.pid });

    await expect(acquireRunLock(lockPath)).rejects.toBeInstanceOf(RunLockHeldError);
  });

  it('replaces an old unreadable lock file but respects a fresh one', async () => {
    await acquireRunLock(lockPath, first);
    await writeFile(lockPath, 'not json{');

    // fresh garbage (a holder may be mid-write) -> held, holder unknown
    const error = await acquireRunLock(lockPath, { ...first, pid: 5000, now: () => new Date() }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(RunLockHeldError);
    expect((error as RunLockHeldError).holder).toBeNull();
    expect(await readFile(lockPath, 'utf8')).toBe('not json{');

    // the same file, 13 h later (default staleAfterMs is 12 h) -> replaced
    const later = new Date(Date.now() + 13 * 60 * 60 * 1000);
    const lock = await acquireRunLock(lockPath, { ...first, pid: 5000, now: () => later });
    expect(await storedPid()).toBe(5000);
    await lock.release();
  });

  it('honours staleAfterMs for an old unreadable file', async () => {
    await acquireRunLock(lockPath, first);
    await writeFile(lockPath, '');
    const old = new Date(Date.now() - 60_000);
    await utimes(lockPath, old, old);

    await expect(acquireRunLock(lockPath, { ...first, pid: 5000, now: () => new Date() })).rejects.toBeInstanceOf(
      RunLockHeldError,
    );
    const lock = await acquireRunLock(lockPath, { ...first, pid: 5000, now: () => new Date(), staleAfterMs: 1000 });
    expect(await storedPid()).toBe(5000);
    await lock.release();
  });

  it('lets exactly one of two concurrent callers win', async () => {
    const results = await Promise.allSettled([
      acquireRunLock(lockPath, { ...first, pid: 1001 }),
      acquireRunLock(lockPath, { ...first, pid: 1002 }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(RunLockHeldError);
  });

  it('lets exactly one of several callers recover the same dead lock', async () => {
    await acquireRunLock(lockPath, first);

    const results = await Promise.allSettled(
      [2001, 2002, 2003, 2004].map((pid) =>
        acquireRunLock(lockPath, { ...first, pid, isAlive: (p) => p !== 4242 }),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});

describe('defaultLockPath', () => {
  it('uses XDG_RUNTIME_DIR and a name derived from the repo path', () => {
    const digest = createHash('sha1').update('/repo').digest('hex').slice(0, 8);

    const path = defaultLockPath('/repo', { XDG_RUNTIME_DIR: '/run/user/1000' });

    expect(path).toBe(`/run/user/1000/agents-run-daily-${digest}.lock`);
    expect(path).toMatch(/^\/run\/user\/1000\/agents-run-daily-[0-9a-f]{8}\.lock$/);
    expect(defaultLockPath('/repo', { XDG_RUNTIME_DIR: '/run/user/1000' })).toBe(path);
    expect(defaultLockPath('/other', { XDG_RUNTIME_DIR: '/run/user/1000' })).not.toBe(path);
  });

  it('falls back to os.tmpdir() without XDG_RUNTIME_DIR', () => {
    expect(defaultLockPath('/repo', {})).toMatch(
      new RegExp(`^${os.tmpdir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/agents-run-daily-[0-9a-f]{8}\\.lock$`),
    );
    expect(defaultLockPath('/repo', { XDG_RUNTIME_DIR: '' })).toBe(defaultLockPath('/repo', {}));
  });
});
