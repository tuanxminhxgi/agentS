import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  MetaAuthError,
  MetaError,
  MetaInvalidRequestError,
  MetaNotFoundError,
  MetaPermissionError,
  MetaPublishInProgressError,
  MetaRateLimitError,
  MetaRestrictedError,
  MetaScheduleWindowError,
  MetaTransientError,
  isRetryable,
  mapGraphError,
  transientFromNetwork,
} from '../../src/meta/errors.js';

const FIXTURES = new URL('../fixtures/meta/errors/', import.meta.url);

type Fixture = Parameters<typeof mapGraphError>[0];

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES), 'utf8')) as Fixture;

const CLASSES = {
  auth: MetaAuthError,
  permission: MetaPermissionError,
  restricted: MetaRestrictedError,
  'rate-limit': MetaRateLimitError,
  transient: MetaTransientError,
  'not-found': MetaNotFoundError,
  'invalid-request': MetaInvalidRequestError,
};

const CASES: [string, keyof typeof CLASSES, number | null, number | null][] = [
  ['190', 'auth', 190, null],
  ['190-463', 'auth', 190, 463],
  ['102', 'auth', 102, null],
  ['10', 'permission', 10, null],
  ['200', 'permission', 200, null],
  ['294', 'permission', 294, null],
  ['368', 'restricted', 368, null],
  ['4', 'rate-limit', 4, null],
  ['17', 'rate-limit', 17, null],
  ['32', 'rate-limit', 32, null],
  ['613', 'rate-limit', 613, null],
  ['80001', 'rate-limit', 80001, null],
  ['100-33', 'not-found', 100, 33],
  ['803', 'not-found', 803, null],
  ['1', 'transient', 1, null],
  ['2', 'transient', 2, null],
  ['is-transient', 'transient', 341, null],
  ['500-html', 'transient', null, null],
  ['100', 'invalid-request', 100, null],
];

describe('mapGraphError', () => {
  it('has a case for every fixture', () => {
    const files = readdirSync(FIXTURES).map((file) => file.replace(/\.json$/, ''));

    expect(files.sort()).toEqual(CASES.map(([name]) => name).sort());
  });

  it.each(CASES)('maps %s to %s', (name, kind, code, subcode) => {
    const input = fixture(name);
    const error = mapGraphError(input);
    const body = input.body as { error?: { fbtrace_id: string } };

    expect(error).toBeInstanceOf(CLASSES[kind]);
    expect(error).toBeInstanceOf(MetaError);
    expect(error.name).toBe(CLASSES[kind].name);
    expect(error).toMatchObject({
      kind,
      code,
      subcode,
      httpStatus: input.httpStatus,
      fbtraceId: body.error?.fbtrace_id ?? null,
      retryable: kind === 'rate-limit' || kind === 'transient',
    });
  });

  it('writes code, subcode, Meta message and trace id into the message', () => {
    expect(mapGraphError(fixture('190-463')).message).toBe(
      'Graph API auth error 190/463: Error validating access token: Session has expired. ' +
        '(fbtrace AFAKE0000000463)',
    );
    expect(mapGraphError(fixture('190')).message).toBe(
      'Graph API auth error 190: Invalid OAuth access token. (fbtrace AFAKE0000000190)',
    );
  });

  it('reports the HTTP status when there is no error object', () => {
    expect(mapGraphError(fixture('500-html')).message).toBe(
      'Graph API transient error: HTTP 500',
    );
  });

  it('treats a non-JSON 502 body as transient', () => {
    const error = mapGraphError({ httpStatus: 502, body: 'Bad Gateway' });

    expect(error).toBeInstanceOf(MetaTransientError);
    expect(error.message).toBe('Graph API transient error: HTTP 502');
  });

  it.each(['', undefined, null, {}, [], { error: 'nope' }])(
    'treats a 400 with the body %j as an invalid request',
    (body) => {
      const error = mapGraphError({ httpStatus: 400, body });

      expect(error).toBeInstanceOf(MetaInvalidRequestError);
      expect(error.message).toBe('Graph API invalid-request error: HTTP 400');
    },
  );

  it('reads a body given as JSON text', () => {
    const { httpStatus, body } = fixture('190');

    expect(mapGraphError({ httpStatus, body: JSON.stringify(body) })).toBeInstanceOf(MetaAuthError);
  });

  it('prefers the error code over the HTTP status', () => {
    const { body } = fixture('190');

    expect(mapGraphError({ httpStatus: 500, body })).toBeInstanceOf(MetaAuthError);
  });

  it('sets retryAfterMs from the minutes until access is regained', () => {
    expect(mapGraphError(fixture('80001'))).toMatchObject({ retryAfterMs: 300_000 });
  });

  it.each([undefined, { regainAccessMinutes: null }, { regainAccessMinutes: 0 }])(
    'leaves retryAfterMs null for the usage %j',
    (usage) => {
      const { httpStatus, body } = fixture('80001');

      expect(mapGraphError({ httpStatus, body, ...(usage && { usage }) })).toMatchObject({
        retryAfterMs: null,
      });
    },
  );
});

describe('transientFromNetwork', () => {
  it('names the cause and leaves its message out', () => {
    const cause = new TypeError('fetch failed: https://graph.facebook.com/me');
    const error = transientFromNetwork(cause);

    expect(error).toBeInstanceOf(MetaTransientError);
    expect(error.message).toBe('Graph API transient error: network: TypeError');
    expect(error).toMatchObject({ code: null, httpStatus: null, retryable: true });
  });

  it('copes with a cause that is not an Error', () => {
    expect(transientFromNetwork('boom').message).toBe('Graph API transient error: network: unknown');
  });
});

describe('isRetryable', () => {
  it('is true only for rate limit and transient errors', () => {
    expect(isRetryable(new MetaRateLimitError('x'))).toBe(true);
    expect(isRetryable(new MetaTransientError('x'))).toBe(true);
    expect(isRetryable(new MetaAuthError('x'))).toBe(false);
    expect(isRetryable(new Error('x'))).toBe(false);
    expect(isRetryable(null)).toBe(false);
  });

  it('is false for the local errors', () => {
    for (const error of [new MetaScheduleWindowError('x'), new MetaPublishInProgressError('x')]) {
      expect(isRetryable(error)).toBe(false);
      expect(error).toMatchObject({ retryable: false, code: null, httpStatus: null });
    }
  });
});
