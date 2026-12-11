import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  LOCK_HELD_EXIT_CODE,
  PAGE_STAGES,
  RUN_STAGES,
  RUNNER_EVENTS,
  type RunnerStages,
} from '../../src/runner/types.js';

describe('runner types', () => {
  it('lists the stages in run order', () => {
    expect(RUN_STAGES).toEqual(['watchdog', 'ingest', 'pipeline', 'analytics', 'digest']);
    expect(PAGE_STAGES).toEqual(['ingest', 'pipeline']);
  });

  it('names the runner events', () => {
    expect(RUNNER_EVENTS).toEqual({
      start: 'run.daily.start',
      stage: 'run.stage',
      end: 'run.daily.end',
    });
  });

  it('exits with EX_TEMPFAIL when the lock is held', () => {
    expect(LOCK_HELD_EXIT_CODE).toBe(75);
  });

  // Checked by `npm run typecheck`.
  it('has one method per stage', () => {
    expectTypeOf<keyof RunnerStages>().toEqualTypeOf<
      'watchdog' | 'ingest' | 'pipeline' | 'analytics' | 'digest'
    >();
  });
});
