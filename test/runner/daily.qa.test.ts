// QA edge cases for the T-060 contract that daily.test.ts does not exercise.
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type LoadedConfig, loadConfig } from '../../src/core/config/index.js';
import { asPageId, newRunId, type PageId } from '../../src/core/ids.js';
import type { Db } from '../../src/db/connection.js';
import { appendEvent, listEvents, listGlobalEvents } from '../../src/db/repositories/events.js';
import { getPageState, resumePage, setPaused } from '../../src/db/repositories/page-state.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { type DailyRunDeps, runDaily } from '../../src/runner/daily.js';
import type { RunnerStages, StageResult } from '../../src/runner/types.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const CONFIG_DIR = fileURLToPath(new URL('../fixtures/runner/daily/config', import.meta.url));
const ALPHA = asPageId('alpha-news');
const BETA = asPageId('beta-tech');
const GAMMA = asPageId('gamma-sport');
const PAGES = [ALPHA, BETA, GAMMA];
const NOW = new Date('2026-12-12T00:00:00Z');

const ok = (note = 'done'): StageResult => ({ status: 'ok', note, counts: {} });

describe.skipIf(!hasTestDb())('runDaily (QA edge cases)', () => {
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
    const calls: string[] = [];
    const stages: RunnerStages = {
      watchdog: (ctx, keys) => {
        calls.push('watchdog');
        return over.watchdog?.(ctx, keys) ?? Promise.resolve(ok());
      },
      ingest: (ctx, pageId) => {
        calls.push(`ingest(${pageId})`);
        return over.ingest?.(ctx, pageId) ?? Promise.resolve(ok());
      },
      pipeline: (ctx, pageId) => {
        calls.push(`pipeline(${pageId})`);
        return over.pipeline?.(ctx, pageId) ?? Promise.resolve(ok());
      },
      analytics: (ctx, keys) => {
        calls.push('analytics');
        return over.analytics?.(ctx, keys) ?? Promise.resolve(ok());
      },
      digest: (ctx) => {
        calls.push('digest');
        return over.digest?.(ctx) ?? Promise.resolve(ok());
      },
    };
    const release = vi.fn(() => Promise.resolve());
    const lock = vi.fn(() => Promise.resolve({ path: '/tmp/fake.lock', release }));
    const app = { ...config.app, runner: { ...config.app.runner, concurrency: 1 } };
    const all: DailyRunDeps = {
      db,
      app,
      profiles: config.pages,
      stages,
      env: {},
      now: () => NOW,
      lock,
      ...deps,
    };
    return { calls, deps: all, lock, release };
  }

  const pipelineOf = (report: Awaited<ReturnType<typeof runDaily>>, pageId: PageId) =>
    report.pages.find((p) => p.pageId === pageId)?.stages.find((o) => o.stage === 'pipeline');

  it('honours pipeline.paused from the config', async () => {
    const app = { ...config.app, pipeline: { ...config.app.pipeline, paused: true } };
    const { deps, calls } = setup({}, { app });

    const report = await runDaily(deps);

    expect(calls.filter((c) => c.startsWith('pipeline('))).toEqual([]);
    expect(pipelineOf(report, ALPHA)?.note).toBe('global pause: pipeline.paused');
  });

  it('checks the global pause after the watchdog, and only once', async () => {
    const env: NodeJS.ProcessEnv = {};
    const first = setup(
      {
        watchdog: () => {
          env.AGENTS_PAUSE = '1';
          return Promise.resolve(ok());
        },
      },
      { env },
    );
    expect((await runDaily(first.deps)).globalPause.paused).toBe(true);
    expect(first.calls.filter((c) => c.startsWith('pipeline('))).toEqual([]);

    const later: NodeJS.ProcessEnv = {};
    const second = setup(
      {
        ingest: () => {
          later.AGENTS_PAUSE = '1';
          return Promise.resolve(ok());
        },
      },
      { env: later },
    );
    expect((await runDaily(second.deps)).globalPause.paused).toBe(false);
    expect(second.calls.filter((c) => c.startsWith('pipeline('))).toHaveLength(3);
  });

  it('reads each page pause right before that pipeline, and leaves page_state alone', async () => {
    const { deps, calls } = setup({
      pipeline: async (_ctx, pageId) => {
        if (pageId === ALPHA) await setPaused(db, GAMMA, 'late pause');
        return ok();
      },
      ingest: async (_ctx, pageId) => {
        if (pageId === BETA) await setPaused(db, BETA, 'during ingest');
        return ok();
      },
    });

    const report = await runDaily(deps);

    expect(calls.filter((c) => c.startsWith('pipeline('))).toEqual(['pipeline(alpha-news)']);
    expect(pipelineOf(report, BETA)?.note).toBe('page paused: during ingest');
    expect(pipelineOf(report, GAMMA)?.note).toBe('page paused: late pause');
    expect(await getPageState(db, BETA)).toMatchObject({ paused: true, reason: 'during ingest' });
    expect(await getPageState(db, GAMMA)).toMatchObject({ paused: true, reason: 'late pause' });
  });

  it('fails closed when a page pause cannot be read', async () => {
    const { deps, calls } = setup(
      {},
      {
        pageState: async (database, pageId) => {
          if (pageId === BETA) throw new Error('connection reset');
          return getPageState(database, pageId);
        },
      },
    );

    const report = await runDaily(deps);

    expect(calls).not.toContain('pipeline(beta-tech)');
    expect(calls).toContain('pipeline(gamma-sport)');
    expect(pipelineOf(report, BETA)).toMatchObject({ status: 'failed', error: 'connection reset' });
    expect(report.ok).toBe(false);
  });

  it('sorts and de-duplicates the given page keys', async () => {
    const { deps, calls } = setup();

    const report = await runDaily(deps, { pageKeys: [GAMMA, ALPHA, GAMMA] });

    expect(report.pageKeys).toEqual([ALPHA, GAMMA]);
    expect(calls.filter((c) => c.startsWith('ingest('))).toEqual([
      'ingest(alpha-news)',
      'ingest(gamma-sport)',
    ]);
  });

  it('rejects an unknown key mixed with a known one before locking', async () => {
    const { deps, lock } = setup();

    await expect(runDaily(deps, { pageKeys: [ALPHA, asPageId('nobody')] })).rejects.toThrow(
      'unknown page: nobody',
    );
    expect(lock).not.toHaveBeenCalled();
  });

  it('has each stage event stored before the next stage starts', async () => {
    let seenByDigest: string[] = [];
    const { deps } = setup({
      digest: async () => {
        const rows = await listGlobalEvents(db);
        for (const pageId of PAGES) rows.push(...(await listEvents(db, pageId)));
        seenByDigest = rows.map((r) => `${r.type}:${r.stage}`).sort();
        return ok();
      },
    });

    await runDaily(deps);

    expect(seenByDigest).toEqual(
      [
        'run.daily.start:runner',
        'run.stage:watchdog',
        ...PAGES.map(() => 'run.stage:ingest'),
        ...PAGES.map(() => 'run.stage:pipeline'),
        'run.stage:analytics',
      ].sort(),
    );
  });

  it('turns non-Error throws into failed outcomes', async () => {
    const { deps } = setup({
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test
      watchdog: () => Promise.reject('plain string\nsecond line'),
      analytics: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- the case under test
        throw undefined;
      },
    });

    const report = await runDaily(deps);

    expect(report.global[0]).toMatchObject({ status: 'failed', error: 'plain string' });
    expect(report.global[1]).toMatchObject({ status: 'failed', error: 'undefined' });
    expect(report.global[2]).toMatchObject({ status: 'ok' });
  });

  it('scrubs a bare database password and a secret that straddles the length limit', async () => {
    const env = {
      DATABASE_URL: 'postgres://bot:hunter2-password@localhost:5432/db',
      ANTHROPIC_API_KEY: 'sk-ant-0123456789abcdef',
    };
    const { deps } = setup(
      {
        watchdog: () => Promise.reject(new Error('auth failed for hunter2-password')),
        digest: () => Promise.reject(new Error(`${'x'.repeat(290)}${env.ANTHROPIC_API_KEY}`)),
      },
      { env },
    );

    const report = await runDaily(deps);

    expect(report.global[0]?.error).toBe('auth failed for [REDACTED]');
    expect(report.global[2]?.error).not.toContain('sk-ant');
    const stored = JSON.stringify(await listGlobalEvents(db));
    expect(stored).not.toContain('hunter2');
    expect(stored).not.toContain('sk-ant');
  });

  async function seed(at: string, finished: boolean, stagePage: PageId | null): Promise<string> {
    const runId = newRunId(new Date(at));
    const base = { runId, payload: {} };
    await appendEvent(db, { ...base, pageId: null, type: 'run.daily.start', stage: 'runner' });
    if (stagePage !== null) {
      await appendEvent(db, { ...base, pageId: stagePage, type: 'run.stage', stage: 'ingest' });
    }
    if (finished) {
      await appendEvent(db, { ...base, pageId: null, type: 'run.daily.end', stage: 'runner' });
    }
    return runId;
  }

  it('reports lastStage null for a run that stopped before any stage', async () => {
    const runId = await seed('2026-12-11T00:00:00Z', false, null);

    const report = await runDaily(setup().deps);

    expect(report.previousUnfinished).toMatchObject({ runId, lastStage: null });
  });

  it('looks only at the latest earlier run', async () => {
    await seed('2026-12-10T00:00:00Z', false, ALPHA);
    await seed('2026-12-11T00:00:00Z', true, ALPHA);

    expect((await runDaily(setup().deps)).previousUnfinished).toBeNull();
  });

  it('finds the last stage on a page outside the current selection', async () => {
    const runId = await seed('2026-12-11T00:00:00Z', false, GAMMA);

    const report = await runDaily(setup().deps, { pageKeys: [ALPHA] });

    expect(report.previousUnfinished).toMatchObject({ runId, lastStage: 'ingest' });
  });
});
