import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { acquireRunLock } from '../../src/runner/lock.js';

let dir: string;
let lockPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(os.tmpdir(), 'run-lock-race-'));
  lockPath = join(dir, 'run.lock');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const startedAt = new Date('2026-12-12T05:30:00.000Z');

// Many callers recover the same dead lock at once: exactly one may end up holding it.
// Repro of B-T058-1: a recoverer that judged the OLD lock stale can rename a NEW holder's fresh
// lock aside, and while it is away a third caller creates its own -> two holders.
it('lets exactly one of many callers recover a dead lock, round after round', async () => {
  const violations: number[] = [];
  for (let round = 0; round < 3000; round += 1) {
    await rm(lockPath, { force: true });
    await writeFile(
      lockPath,
      `${JSON.stringify({ pid: 99999, startedAt: startedAt.toISOString(), hostname: 'host-a' })}\n`,
    );
    const pids = Array.from({ length: 24 }, (_, i) => 3001 + i);
    const results = await Promise.allSettled(
      pids.map((pid) =>
        acquireRunLock(lockPath, { pid, hostname: 'host-a', now: () => startedAt, isAlive: (p) => p !== 99999 }),
      ),
    );
    const winners = results.filter((r) => r.status === 'fulfilled').length;
    if (winners !== 1) violations.push(winners);
  }
  expect(violations).toEqual([]);
}, 60_000);
