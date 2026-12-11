import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

import {
  COMMENT_CATEGORIES,
  COMMENT_SENTIMENTS,
  GLOBAL_BREAKERS,
  GLOBAL_REASON_PREFIX,
  MODERATION_ACTIONS,
  PAGE_BREAKERS,
  WATCHDOG_EVENTS,
} from '../../src/watchdog/types.js';

describe('shared watchdog types', () => {
  it('lists the breakers', () => {
    expect(PAGE_BREAKERS).toEqual([
      'reach-drop',
      'graph-access',
      'negative-comments',
      'scheduling-failures',
    ]);
    expect(GLOBAL_BREAKERS).toEqual([
      'review-rejection-rate',
      'guard-failure-rate',
      'meta-auth',
    ]);
  });

  it('lists the comment categories, sentiments and actions', () => {
    expect(COMMENT_CATEGORIES).toEqual(['spam-scam', 'abusive', 'normal']);
    expect(COMMENT_SENTIMENTS).toEqual(['negative', 'neutral', 'positive']);
    expect(MODERATION_ACTIONS).toEqual(['none', 'pending-hide', 'hidden', 'hide-failed']);
  });

  it('names the global reason prefix and the events', () => {
    expect(GLOBAL_REASON_PREFIX).toBe('global:');
    expect(WATCHDOG_EVENTS).toEqual({
      trip: 'watchdog.trip',
      run: 'watchdog.run',
      commentHidden: 'watchdog.comment-hidden',
      globalResume: 'watchdog.global-resume',
      pagePaused: 'page.paused',
      pageResumed: 'page.resumed',
    });
  });

  it('keeps the digest folder out of git', async () => {
    const gitignore = await readFile(new URL('../../.gitignore', import.meta.url), 'utf8');

    expect(gitignore.split('\n')).toContain('reports/digest/');
  });
});
