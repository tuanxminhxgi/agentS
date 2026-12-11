import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { acquireRunLock, RunLockHeldError } from '../../src/runner/lock.js';

let dir: string;
let lockPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(os.tmpdir(), 'run-lock-qa-'));
  lockPath = join(dir, 'run.lock');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const startedAt = new Date('2026-12-12T05:30:00.000Z');
const base = { hostname: 'host-a', now: (): Date => startedAt };

describe('acquireRunLock - QA edge cases', () => {
  it('leaves no .stale-* leftovers next to the lock after recovery', async () => {
    await writeFile(lockPath, `${JSON.stringify({ pid: 99999, startedAt: startedAt.toISOString(), hostname: 'host-a' })}\n`);
    const lock = await acquireRunLock(lockPath, { ...base, pid: 3001, isAlive: () => false });
    await lock.release();
    expect(await readdir(dir)).toEqual([]);
  });

  it('treats a parseable JSON with a wrong shape as unreadable (held when fresh)', async () => {
    for (const body of ['[]', 'null', '{"pid":"1","startedAt":"x","hostname":"h"}', '{"pid":0,"startedAt":"x","hostname":"h"}']) {
      await writeFile(lockPath, body);
      const error = await acquireRunLock(lockPath, { ...base, pid: 5, now: () => new Date() }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RunLockHeldError);
      expect((error as RunLockHeldError).holder).toBeNull();
      expect(await readFile(lockPath, 'utf8')).toBe(body);
    }
  });

  it('a live holder on this host is reported and its file is untouched', async () => {
    await acquireRunLock(lockPath, { ...base, pid: 4242, isAlive: () => true });
    const before = await readFile(lockPath, 'utf8');
    await expect(acquireRunLock(lockPath, { ...base, pid: 5, isAlive: () => true })).rejects.toBeInstanceOf(RunLockHeldError);
    expect(await readFile(lockPath, 'utf8')).toBe(before);
    expect(await readdir(dir)).toEqual(['run.lock']);
  });
});
