import { describe, expect, it } from 'vitest';

import {
  MetaAuthError,
  MetaError,
  MetaPublishInProgressError,
  MetaRateLimitError,
  MetaScheduleWindowError,
  MetaTransientError,
  isRetryable,
  mapGraphError,
  transientFromNetwork,
} from '../../src/meta/errors.js';

const kindOf = (error: Record<string, unknown>, httpStatus = 400) =>
  mapGraphError({ httpStatus, body: { error } }).kind;

describe('mapGraphError code ranges', () => {
  it.each([
    [79_999, 'invalid-request'],
    [80_000, 'rate-limit'],
    [80_014, 'rate-limit'],
    [80_015, 'invalid-request'],
    [199, 'invalid-request'],
    [200, 'permission'],
    [299, 'permission'],
    [300, 'invalid-request'],
    [0, 'invalid-request'],
  ])('maps code %d to %s', (code, kind) => {
    expect(kindOf({ code })).toBe(kind);
  });

  it.each([
    [499, 'invalid-request'],
    [500, 'transient'],
    [503, 'transient'],
  ])('maps HTTP %d without a known code to %s', (status, kind) => {
    expect(kindOf({ code: 100 }, status)).toBe(kind);
  });
});

describe('mapGraphError first match wins', () => {
  it.each([
    [{ code: 190 }, 'auth'],
    [{ code: 102 }, 'auth'],
    [{ code: 368 }, 'restricted'],
    [{ code: 613 }, 'rate-limit'],
    [{ code: 10 }, 'permission'],
    [{ code: 100, error_subcode: 33 }, 'not-found'],
    [{ code: 803 }, 'not-found'],
  ])('keeps %j ahead of HTTP 500 and is_transient', (error, kind) => {
    expect(kindOf({ ...error, is_transient: true }, 500)).toBe(kind);
  });

  it('needs both code 100 and subcode 33 for not-found', () => {
    expect(kindOf({ code: 100, error_subcode: 34 })).toBe('invalid-request');
    expect(kindOf({ code: 101, error_subcode: 33 })).toBe('invalid-request');
    expect(kindOf({ error_subcode: 33 })).toBe('invalid-request');
  });
});

describe('mapGraphError with odd bodies', () => {
  it.each([42, true, 'null', '"text"', '[1]', '{"error":null}', { error: [] }])(
    'treats %j as having no error object',
    (body) => {
      expect(mapGraphError({ httpStatus: 400, body }).message).toBe(
        'Graph API invalid-request error: HTTP 400',
      );
    },
  );

  it('ignores fields of the wrong type', () => {
    const error = mapGraphError({
      httpStatus: 400,
      body: { error: { code: '190', error_subcode: '463', fbtrace_id: 7, message: { a: 1 } } },
    });

    expect(error).toMatchObject({
      kind: 'invalid-request',
      code: null,
      subcode: null,
      fbtraceId: null,
      message: 'Graph API invalid-request error: HTTP 400',
    });
  });

  it('leaves the trace id part out when there is none', () => {
    const error = mapGraphError({
      httpStatus: 400,
      body: { error: { code: 190, message: 'Bad token' } },
    });

    expect(error.message).toBe('Graph API auth error 190: Bad token');
  });

  it('gives retryAfterMs to rate limit errors only', () => {
    const usage = { regainAccessMinutes: 3 };
    const throttled = mapGraphError({ httpStatus: 400, body: { error: { code: 4 } }, usage });
    const failed = mapGraphError({ httpStatus: 500, body: '', usage });

    expect(throttled).toMatchObject({ retryAfterMs: 180_000 });
    expect(failed).not.toHaveProperty('retryAfterMs');
  });
});

describe('transientFromNetwork and isRetryable', () => {
  it('names a fetch timeout and keeps nothing else of the cause', () => {
    const cause = new DOMException('timed out: https://graph.facebook.com/me', 'TimeoutError');
    const error = transientFromNetwork(cause);

    expect(error.message).toBe('Graph API transient error: network: TimeoutError');
    expect(error.name).toBe('MetaTransientError');
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('graph.facebook.com');
  });

  it('agrees with the retryable flag of mapped errors', () => {
    for (const code of [1, 4, 10, 100, 190, 368, 803]) {
      const error = mapGraphError({ httpStatus: 400, body: { error: { code } } });

      expect(isRetryable(error)).toBe(error.retryable);
    }
  });

  it('sets the class name on every constructible subclass', () => {
    for (const Class of [
      MetaAuthError,
      MetaRateLimitError,
      MetaTransientError,
      MetaScheduleWindowError,
      MetaPublishInProgressError,
    ]) {
      const error = new Class('x');

      expect(error).toBeInstanceOf(MetaError);
      expect(error.name).toBe(Class.name);
    }
  });
});
