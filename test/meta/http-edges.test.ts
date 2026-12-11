// QA edge cases for the Graph HTTP core: contract points the task's own tests do not reach.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { createLogger } from '../../src/core/logger.js';
import { MetaRateLimitError, MetaTransientError } from '../../src/meta/errors.js';
import { GraphClient, type GraphClientOptions, type GraphRequest } from '../../src/meta/http.js';
import { withRetry } from '../../src/meta/retry.js';
import { AccessToken, appSecretProof } from '../../src/meta/token.js';
import { UsageGovernor, parseUsageHeaders } from '../../src/meta/usage.js';
import {
  FAKE_APP_SECRET,
  FAKE_SYSTEM_TOKEN,
  type FakeRoute,
  graphFake,
} from '../helpers/graph-fake.js';

const token = new AccessToken(FAKE_SYSTEM_TOKEN, 'system');
const get: GraphRequest = { method: 'GET', path: '/me', token };

function setup(routes: FakeRoute[], opts: Partial<GraphClientOptions> = {}) {
  const fake = graphFake(routes);
  const slept: number[] = [];
  const client = new GraphClient({
    config: MetaConfigSchema.parse({}),
    appSecret: FAKE_APP_SECRET,
    fetch: fake.fetch,
    random: () => 0.5,
    sleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
    ...opts,
  });
  return { client, fake, slept };
}

describe('GraphClient edge cases', () => {
  it('builds a request that the real Request constructor accepts, for every method', async () => {
    const seen: Request[] = [];
    const { client } = setup([], {
      fetch: (input, init) => {
        seen.push(new Request(input, init));
        return Promise.resolve(new Response('{"success":true}'));
      },
    });
    const form = new FormData();
    form.set('source', new Blob(['x']), 'a.jpg');

    await client.request(get);
    await client.request({ method: 'POST', path: '/1/photos', token, form });
    await client.request({ method: 'POST', path: '/1/feed', token, form: { message: 'a&b=c' } });
    await client.request({ method: 'DELETE', path: '/1', token });

    expect(seen.map((request) => request.method)).toEqual(['GET', 'POST', 'POST', 'DELETE']);
    expect(seen[1]?.headers.get('content-type')).toContain('multipart/form-data');
    expect(await seen[2]?.text()).toBe('message=a%26b%3Dc');
    for (const request of seen) {
      expect(request.headers.get('authorization')).toBe(`Bearer ${FAKE_SYSTEM_TOKEN}`);
      expect(request.url).not.toContain(FAKE_SYSTEM_TOKEN);
    }
  });

  it('aborts a hanging request after requestTimeoutMs and reports it as transient', async () => {
    const { client } = setup([], {
      config: MetaConfigSchema.parse({ requestTimeoutMs: 1000 }),
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    });
    // Keeps the event loop alive: the timer behind AbortSignal.timeout does not.
    const alive = setTimeout(() => {}, 10_000);
    try {
      await expect(client.request({ ...get, retry: 'none' })).rejects.toThrow(
        new MetaTransientError('Graph API transient error: network: TimeoutError'),
      );
    } finally {
      clearTimeout(alive);
    }
  });

  it.each(['POST', 'DELETE'] as const)('does not repeat a %s after a lost answer', async (method) => {
    let calls = 0;
    const { client } = setup([], {
      fetch: () => {
        calls += 1;
        return Promise.reject(new TypeError('socket closed'));
      },
    });

    await expect(client.request({ method, path: '/1', token })).rejects.toBeInstanceOf(
      MetaTransientError,
    );

    expect(calls).toBe(1);
  });

  it('retries a GET that got a non-JSON 502 page', async () => {
    const { client, fake } = setup([
      { method: 'GET', path: '/me', status: 502, body: '<html>bad gateway</html>' },
      { method: 'GET', path: '/me', body: { id: '1' } },
    ]);

    await expect(client.request(get)).resolves.toEqual({ id: '1' });

    expect(fake.calls).toHaveLength(2);
  });

  it('scrubs an echoed proof, also from the error thrown after the last retry', async () => {
    const proof = appSecretProof(token, FAKE_APP_SECRET);
    const { client, fake } = setup([
      {
        method: 'GET',
        path: '/me',
        status: 500,
        body: { error: { code: 2, message: `bad ${FAKE_SYSTEM_TOKEN} ${proof}` } },
        times: 4,
      },
    ]);

    const error = await client.request(get).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MetaTransientError);
    expect(inspect(error)).not.toContain(FAKE_SYSTEM_TOKEN);
    expect(inspect(error)).not.toContain(proof);
    expect(fake.calls).toHaveLength(4);
  });

  it('observes the usage headers of an error response', async () => {
    const { client, slept } = setup([
      {
        method: 'GET',
        path: '/me',
        status: 400,
        body: { error: { code: 100 } },
        headers: { 'x-page-usage': '{"total_time":95}' },
      },
      { method: 'GET', path: '/me', body: {} },
    ]);

    await expect(client.request(get)).rejects.toMatchObject({ kind: 'invalid-request' });
    await client.request(get);

    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(55_000);
  });

  it('logs a failed fetch with status null and no secret', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'debug',
      env: {},
      destination: { write: (line: string) => void lines.push(line) },
    });
    const { client } = setup([], {
      logger,
      fetch: () => Promise.reject(new TypeError(`bad header Bearer ${FAKE_SYSTEM_TOKEN}`)),
    });

    await expect(client.request({ ...get, retry: 'none' })).rejects.toThrow('network: TypeError');

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ status: null, attempt: 1 });
    expect(lines[0]).not.toContain(FAKE_SYSTEM_TOKEN);
  });
});

describe('GraphClient.getPaged edge cases', () => {
  const page = (after: string, id: string): FakeRoute => ({
    method: 'GET',
    path: '/1/comments',
    body: { data: [{ id }], paging: { cursors: { after }, next: 'https://example.invalid/n' } },
  });
  const list = { path: '/1/comments', token };

  it('stops when the cursor does not move', async () => {
    const { client, fake } = setup([page('same', 'a'), page('same', 'b')]);

    await expect(client.getPaged(list)).resolves.toEqual([{ id: 'a' }, { id: 'b' }]);

    expect(fake.calls).toHaveLength(2);
  });

  it('makes no request for maxItems 0', async () => {
    const { client, fake } = setup([]);

    await expect(client.getPaged({ ...list, maxItems: 0 })).resolves.toEqual([]);

    expect(fake.calls).toHaveLength(0);
  });

  it('throws, without a partial list, when a later page fails', async () => {
    const { client } = setup([
      page('c1', 'a'),
      { method: 'GET', path: '/1/comments', status: 400, body: { error: { code: 190 } } },
    ]);

    await expect(client.getPaged(list)).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('retry and usage edge cases', () => {
  it('never sleeps with maxAttempts 1', async () => {
    const slept: number[] = [];

    await expect(
      withRetry(() => Promise.reject(new MetaTransientError('x')), {
        policy: { maxAttempts: 1, baseDelayMs: 10, maxDelayMs: 10 },
        retryOn: () => true,
        sleep: (ms) => Promise.resolve(void slept.push(ms)),
      }),
    ).rejects.toBeInstanceOf(MetaTransientError);

    expect(slept).toEqual([]);
  });

  it.each([
    [5, 300_000, false],
    [6, 360_000, true],
  ])('handles a %i minute block against maxWaitMs 300000', async (minutes, wait, throws) => {
    const governor = new UsageGovernor(MetaConfigSchema.parse({}).rateLimit, {
      sleep: () => Promise.resolve(),
      now: () => 0,
    });
    governor.observe(
      parseUsageHeaders(
        new Headers({
          'x-business-use-case-usage': JSON.stringify({
            '1': [{ call_count: 100, estimated_time_to_regain_access: minutes }],
          }),
        }),
      ),
    );

    if (throws) {
      await expect(governor.waitBeforeRequest()).rejects.toBeInstanceOf(MetaRateLimitError);
    } else {
      await expect(governor.waitBeforeRequest()).resolves.toBe(wait);
    }
  });
});
