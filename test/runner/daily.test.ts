import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type LoadedConfig, loadConfig } from '../../src/core/config/index.js';
import { asPageId, newRunId, type PageId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { appendEvent, type EventRow, listEvents, listGlobalEvents } from '../../src/db/repositories/events.js';
import { resumePage, setPaused } from '../../src/db/repositories/page-state.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { type DailyRunDeps, runDaily, summarizeRun } from '../../src/runner/daily.js';
import { RunLockHeldError } from '../../src/runner/lock.js';
import type { RunnerStages, StageContext, StageResult } from '../../src/runner/types.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const CONFIG_DIR = fileURLToPath(new URL('../fixtures/runner/daily/config', import.meta.url));
const ALPHA = asPageId('alpha-news');
const BETA = asPageId('beta-tech');
const GAMMA = asPageId('gamma-sport');
const PAGES = [ALPHA, BETA, GAMMA];
const NOW = new Date('2026-12-12T00:00:00Z');

const ok = (note = 'done', counts: Record<string, number> = {}): StageResult => ({
  status: 'ok',
  note,
  counts,
});

/** Records every call; `over` replaces the behaviour of single stages, the recording stays. */
function fakeStages(over: Partial<RunnerStages> = {}) {
  const calls: string[] = [];
  const contexts: StageContext[] = [];
  const record = (ctx: StageContext, call: string) => {
    contexts.push(ctx);
    calls.push(call);
  };
  const keys = (pageKeys: PageId[] | null) => (pageKeys === null ? 'null' : pageKeys.join(','));
  const stages: RunnerStages = {
    watchdog: async (ctx, pageKeys) => {
      record(ctx, `watchdog(${keys(pageKeys)})`);
      return over.watchdog ? over.watchdog(ctx, pageKeys) : ok();
    },
    ingest: async (ctx, pageId) => {
      record(ctx, `ingest(${pageId})`);
      return over.ingest ? over.ingest(ctx, pageId) : ok('ingested', { saved: 2 });
    },
    pipeline: async (ctx, pageId) => {
      record(ctx, `pipeline(${pageId})`);
      return over.pipeline ? over.pipeline(ctx, pageId) : ok('planned', { scheduled: 3 });
    },
    analytics: async (ctx, pageKeys) => {
      record(ctx, `analytics(${keys(pageKeys)})`);
      return over.analytics ? over.analytics(ctx, pageKeys) : ok();
    },
    digest: async (ctx) => {
      record(ctx, 'digest');
      return over.digest ? over.digest(ctx) : ok();
    },
  };
  return { stages, calls, contexts };
}

describe.skipIf(!hasTestDb())('runDaily', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let config: LoadedConfig;

  beforeAll(async () => {
    const testDb = await withTestDb();
    db = testDb.db;
    drop = () => testDb.drop();
    config = await loadConfig(CONFIG_DIR);
    for (const page of config.pages.values()) {
      await upsertPage(db, {
        id: page.key,
        fbPageId: page.facebookPageId,
        name: page.name,
        niche: page.niche,
      });
    }
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    await db.deleteFrom('events').execute();
    for (const pageId of PAGES) await resumePage(db, pageId);
  });

  function setup(over: Partial<RunnerStages> = {}, deps: Partial<DailyRunDeps> = {}) {
    const fake = fakeStages(over);
    const release = vi.fn(() => Promise.resolve());
    const lock = vi.fn(() => Promise.resolve({ path: '/tmp/fake.lock', release }));
    const all: DailyRunDeps = {
      db,
      app: config.app,
      profiles: config.pages,
      stages: fake.stages,
      env: {},
      now: () => NOW,
      lock,
      ...deps,
    };
    return { ...fake, deps: all, lock, release };
  }

  async function allEvents(): Promise<EventRow[]> {
    const rows = await listGlobalEvents(db);
    for (const pageId of PAGES) rows.push(...(await listEvents(db, pageId)));
    return rows.sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
  }

  const outcomeOf = (report: Awaited<ReturnType<typeof runDaily>>, pageId: PageId, stage: string) =>
    report.pages.find((page) => page.pageId === pageId)?.stages.find((o) => o.stage === stage);

  it('runs the stages in order, with the pages in key order', async () => {
    const reversed = new Map([...config.pages].reverse());
    const app = { ...config.app, runner: { ...config.app.runner, concurrency: 1 } };
    const { deps, calls } = setup({}, { app, profiles: reversed });

    const report = await runDaily(deps);

    expect(calls).toEqual([
      'watchdog(null)',
      'ingest(alpha-news)',
      'pipeline(alpha-news)',
      'ingest(beta-tech)',
      'pipeline(beta-tech)',
      'ingest(gamma-sport)',
      'pipeline(gamma-sport)',
      'analytics(null)',
      'digest',
    ]);
    expect(report.ok).toBe(true);
    expect(report.pageKeys).toEqual(PAGES);
    expect(report.global.map((o) => o.stage)).toEqual(['watchdog', 'analytics', 'digest']);
    expect(outcomeOf(report, ALPHA, 'ingest')).toMatchObject({ status: 'ok', counts: { saved: 2 } });
  });

  it('keeps at most runner.concurrency pages in flight', async () => {
    const template = config.pages.get(ALPHA)!;
    const profiles: LoadedConfig['pages'] = new Map();
    for (const n of [6, 3, 1, 5, 2, 4]) {
      const key = asPageId(`page-${n}`);
      profiles.set(key, { ...template, key });
      await upsertPage(db, { id: key, fbPageId: null, name: key, niche: 'x' });
    }
    const gates: (() => void)[] = [];
    const started: PageId[] = [];
    let inFlight = 0;
    let most = 0;
    const app = { ...config.app, runner: { ...config.app.runner, concurrency: 2 } };
    const { deps } = setup(
      {
        ingest: async (_ctx, pageId) => {
          started.push(pageId);
          inFlight += 1;
          most = Math.max(most, inFlight);
          await new Promise<void>((resolve) => gates.push(resolve));
          return ok();
        },
        pipeline: () => {
          inFlight -= 1;
          return Promise.resolve(ok());
        },
      },
      { app, profiles },
    );

    const run = runDaily(deps);
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    for (let released = 0; released < 6; released += 1) {
      await vi.waitFor(() => expect(gates.length).toBeGreaterThan(0));
      gates.shift()!();
    }
    const report = await run;

    expect(most).toBe(2);
    expect(started).toEqual(['page-1', 'page-2', 'page-3', 'page-4', 'page-5', 'page-6']);
    expect(report.pages.map((page) => page.pageId)).toEqual(started);
  });

  it('a failing pipeline stops neither the other pages nor the global stages', async () => {
    const { deps, calls } = setup({
      pipeline: (_ctx, pageId) =>
        pageId === BETA
          ? Promise.reject(new Error('writer exploded\n    at secret stack line'))
          : Promise.resolve(ok()),
    });

    const report = await runDaily(deps);

    expect(calls).toEqual(
      expect.arrayContaining([
        'pipeline(alpha-news)',
        'pipeline(gamma-sport)',
        'analytics(null)',
        'digest',
      ]),
    );
    expect(report.ok).toBe(false);
    expect(report.pages.map((page) => page.ok)).toEqual([true, false, true]);
    expect(outcomeOf(report, BETA, 'pipeline')).toMatchObject({
      status: 'failed',
      error: 'writer exploded',
    });
    expect(summarizeRun(report)).toMatchObject({
      ok: false,
      pages: { total: 3, ok: 2, failed: 1 },
      failedPages: [BETA],
      stages: { pipeline: { ok: 2, skipped: 0, failed: 1 } },
    });
  });

  it('a failing ingest still lets that page run its pipeline', async () => {
    const { deps, calls } = setup({
      ingest: (_ctx, pageId) =>
        pageId === ALPHA ? Promise.reject(new Error('feed down')) : Promise.resolve(ok()),
    });

    const report = await runDaily(deps);

    expect(calls).toContain('pipeline(alpha-news)');
    expect(outcomeOf(report, ALPHA, 'ingest')?.status).toBe('failed');
    expect(outcomeOf(report, ALPHA, 'pipeline')?.status).toBe('ok');
    expect(report.ok).toBe(false);
  });

  it('a failing watchdog does not block the pages', async () => {
    const { deps, calls } = setup({
      watchdog: () => Promise.reject(new Error('watchdog bug')),
    });

    const report = await runDaily(deps);

    expect(calls.filter((call) => call.startsWith('pipeline('))).toHaveLength(3);
    expect(report.global[0]).toMatchObject({ stage: 'watchdog', status: 'failed' });
    expect(report.ok).toBe(false);
  });

  it('skips every pipeline, and only the pipeline, under a global pause', async () => {
    const { deps, calls } = setup({}, { env: { AGENTS_PAUSE: '1' } });

    const report = await runDaily(deps);

    expect(calls.filter((call) => call.startsWith('pipeline('))).toEqual([]);
    expect(calls.filter((call) => call.startsWith('ingest('))).toHaveLength(3);
    expect(calls).toEqual(expect.arrayContaining(['watchdog(null)', 'analytics(null)', 'digest']));
    for (const pageId of PAGES) {
      expect(outcomeOf(report, pageId, 'pipeline')).toMatchObject({
        status: 'skipped',
        note: 'global pause: AGENTS_PAUSE',
      });
    }
    expect(report.globalPause).toEqual({ paused: true, reason: 'AGENTS_PAUSE' });
    expect(report.ok).toBe(true);
  });

  it('reads the page pause after the watchdog', async () => {
    const { deps, calls } = setup({
      watchdog: async () => {
        await setPaused(db, BETA, 'complaint spike');
        return ok();
      },
    });

    const report = await runDaily(deps);

    expect(calls).not.toContain('pipeline(beta-tech)');
    expect(calls).toContain('pipeline(alpha-news)');
    expect(outcomeOf(report, BETA, 'pipeline')).toMatchObject({
      status: 'skipped',
      note: 'page paused: complaint spike',
    });
  });

  it('limits the run to the given pages', async () => {
    const { deps, calls } = setup();

    const report = await runDaily(deps, { pageKeys: [ALPHA] });

    expect(calls).toEqual([
      'watchdog(alpha-news)',
      'ingest(alpha-news)',
      'pipeline(alpha-news)',
      'analytics(alpha-news)',
      'digest',
    ]);
    expect(report.pageKeys).toEqual([ALPHA]);
  });

  it('rejects an unknown page before taking the lock', async () => {
    const { deps, calls, lock } = setup();

    await expect(runDaily(deps, { pageKeys: [asPageId('nobody')] })).rejects.toThrow(
      'unknown page: nobody',
    );
    expect(lock).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('does nothing when the lock is held', async () => {
    const held = new RunLockHeldError(null);
    const { deps, calls } = setup({}, { lock: () => Promise.reject(held) });

    await expect(runDaily(deps)).rejects.toBe(held);
    expect(calls).toEqual([]);
    expect(await allEvents()).toEqual([]);
  });

  it.each([
    ['every stage succeeds', {}],
    ['a stage throws', { digest: () => Promise.reject(new Error('disk full')) }],
  ])('releases the lock once when %s', async (_name, over: Partial<RunnerStages>) => {
    const { deps, release } = setup(over);

    await runDaily(deps);

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases the lock when the run itself fails', async () => {
    const { deps, release } = setup(
      {},
      {
        now: () => {
          throw new Error('no clock');
        },
      },
    );

    await expect(runDaily(deps)).rejects.toThrow('no clock');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('gives every stage the same run id, date and dry-run flag', async () => {
    // 23:59:59 in Vietnam at the start, the next day for everything after it.
    let reads = 0;
    const now = () => new Date(reads++ === 0 ? '2026-12-12T16:59:59Z' : '2026-12-12T17:30:00Z');
    const runId = newRunId(NOW);
    const { deps, contexts } = setup({}, { now, runId });

    const report = await runDaily(deps, { dryRun: true });

    expect(report).toMatchObject({ runId, runDate: '2026-12-12', dryRun: true });
    expect(contexts).toHaveLength(9);
    for (const ctx of contexts) {
      expect(ctx).toMatchObject({ runId, runDate: '2026-12-12', dryRun: true });
    }
  });

  it('writes a start event, one event per stage outcome and an end event', async () => {
    const { deps } = setup();

    const report = await runDaily(deps);

    const rows = await allEvents();
    expect(rows.map((row) => row.type)).toEqual([
      'run.daily.start',
      ...Array.from({ length: 9 }, () => 'run.stage'),
      'run.daily.end',
    ]);
    expect(rows.every((row) => row.run_id === report.runId)).toBe(true);
    expect(rows[0]).toMatchObject({
      page_id: null,
      stage: 'runner',
      payload: { runDate: '2026-12-12', dryRun: false, pageKeys: PAGES, pid: process.pid },
    });
    const pageRows = rows.filter((row) => row.stage === 'ingest' || row.stage === 'pipeline');
    expect(pageRows.map((row) => row.page_id).sort()).toEqual([...PAGES, ...PAGES].sort());
    expect(rows.find((row) => row.stage === 'watchdog')).toMatchObject({
      page_id: null,
      payload: { runDate: '2026-12-12', stage: 'watchdog', status: 'ok', note: 'done', counts: {} },
    });
    expect(rows.at(-1)).toMatchObject({ page_id: null });
    expect(rows.at(-1)?.payload).toEqual(summarizeRun(report));
  });

  it('stores scrubbed, short error text', async () => {
    const env = { META_SYSTEM_USER_TOKEN: 'EAAB-very-secret-token' };
    const { deps } = setup(
      {
        ingest: () =>
          Promise.reject(
            new Error(`bad token ${env.META_SYSTEM_USER_TOKEN} \u0000 ${'ố😀'.repeat(400)}\nbody`),
          ),
        digest: () => Promise.resolve(ok(`wrote for ${env.META_SYSTEM_USER_TOKEN}`)),
      },
      { env },
    );

    const report = await runDaily(deps);

    const rows = await allEvents();
    expect(JSON.stringify(rows)).not.toContain(env.META_SYSTEM_USER_TOKEN);
    const stored = rows.filter((row) => row.stage === 'ingest');
    expect(stored).toHaveLength(3);
    const { error } = stored[0]!.payload as { error: string };
    expect(error).toMatch(/^bad token \[REDACTED\]/);
    expect(error).not.toContain('body');
    expect(Array.from(error)).toHaveLength(300);
    expect(report.global.at(-1)?.note).toBe('wrote for [REDACTED]');
  });

  it('keeps each stage payload within 4 KB', async () => {
    const counts = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`count${i}`, i]));
    const { deps } = setup({ digest: () => Promise.resolve(ok('ố'.repeat(1000), counts)) });

    await runDaily(deps);

    for (const row of (await allEvents()).filter((event) => event.type === 'run.stage')) {
      expect(Buffer.byteLength(JSON.stringify(row.payload))).toBeLessThanOrEqual(4096);
    }
  });

  it('finishes the run when a configured page is missing from the database', async () => {
    const ghost = asPageId('delta-new');
    const profiles = new Map(config.pages).set(ghost, { ...config.pages.get(ALPHA)!, key: ghost });
    const { deps, calls } = setup({}, { profiles });

    const report = await runDaily(deps);

    expect(calls).not.toContain('pipeline(delta-new)');
    expect(outcomeOf(report, ghost, 'pipeline')).toMatchObject({
      status: 'failed',
      error: 'unknown page: delta-new',
    });
    expect(calls).toContain('pipeline(gamma-sport)');
    expect((await listGlobalEvents(db, { type: 'run.daily.end' }))).toHaveLength(1);
  });

  async function seedRun(finished: boolean): Promise<{ runId: string; startedAt: Date }> {
    const runId = newRunId(new Date('2026-12-11T00:00:00Z'));
    const event = { runId, payload: {} };
    await appendEvent(db, { ...event, pageId: null, type: 'run.daily.start', stage: 'runner' });
    await appendEvent(db, { ...event, pageId: null, type: 'run.stage', stage: 'watchdog' });
    await appendEvent(db, { ...event, pageId: BETA, type: 'run.stage', stage: 'pipeline' });
    if (finished) {
      await appendEvent(db, { ...event, pageId: null, type: 'run.daily.end', stage: 'runner' });
    }
    const [start] = await listGlobalEvents(db, { type: 'run.daily.start' });
    return { runId, startedAt: start!.created_at };
  }

  it('reports an unfinished previous run and its last stage', async () => {
    const { runId, startedAt } = await seedRun(false);

    const report = await runDaily(setup().deps);

    expect(report.previousUnfinished).toEqual({ runId, lastStage: 'pipeline', startedAt });
  });

  it('reports nothing after a finished previous run', async () => {
    await seedRun(true);

    expect((await runDaily(setup().deps)).previousUnfinished).toBeNull();
  });
});
