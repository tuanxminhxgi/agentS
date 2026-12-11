import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { createLogger } from '../../src/core/logger.js';
import {
  MetaAuthError,
  MetaRateLimitError,
  MetaTransientError,
} from '../../src/meta/errors.js';
import { GraphClient, type GraphClientOptions, type GraphRequest } from '../../src/meta/http.js';
import { AccessToken, appSecretProof } from '../../src/meta/token.js';
import {
  FAKE_APP_SECRET,
  FAKE_SYSTEM_TOKEN,
  type FakeRoute,
  graphFake,
} from '../helpers/graph-fake.js';

const token = new AccessToken(FAKE_SYSTEM_TOKEN, 'system');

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

const get: GraphRequest = { method: 'GET', path: '/me', token };
const feed: GraphRequest = {
  method: 'POST',
  path: '/1000000000000001/feed',
  token,
  form: { message: 'hello' },
  retry: 'rate-limit-only',
};

const ok = (method = 'GET', path = '/me'): FakeRoute => ({ method, path, body: { id: '1' } });
const failing = (status: number, method = 'GET', path = '/me'): FakeRoute => ({
  method,
  path,
  status,
  body: { error: { message: 'server trouble', code: 1 } },
});
const throttled = (method = 'GET', path = '/me'): FakeRoute => ({
  method,
  path,
  status: 400,
  fixture: 'http/error-613.json',
});

describe('GraphClient.request', () => {
  it('sends a versioned URL with the proof, and the token only in the header', async () => {
    const urls: string[] = [];
    const fake = graphFake([ok()]);
    const { client } = setup([], {
      fetch: (input, init) => {
        urls.push((input as URL).href);
        return fake.fetch(input, init);
      },
    });

    await expect(client.request({ ...get, query: { fields: 'id', limit: 5 } })).resolves.toEqual({
      id: '1',
    });

    const proof = appSecretProof(token, FAKE_APP_SECRET);
    expect(urls).toEqual([
      `https://graph.facebook.com/v24.0/me?fields=id&limit=5&appsecret_proof=${proof}`,
    ]);
    expect(urls[0]).not.toContain('access_token');
    expect(urls[0]).not.toContain(FAKE_SYSTEM_TOKEN);
    expect(fake.calls[0]?.headers.get('authorization')).toBe(`Bearer ${FAKE_SYSTEM_TOKEN}`);
  });

  it('sends a record as a url-encoded form and passes FormData through', async () => {
    const photo = new FormData();
    photo.set('published', 'false');
    const { client, fake } = setup([ok('POST', feed.path), ok('POST', feed.path)]);

    await client.request(feed);
    await client.request({ ...feed, form: photo });

    expect(String(fake.calls[0]?.form as URLSearchParams)).toBe('message=hello');
    expect(fake.calls[1]?.form).toBe(photo);
  });

  it('retries a throttled GET and returns the body', async () => {
    const { client, fake, slept } = setup([throttled(), ok()]);
    await expect(client.request(get)).resolves.toEqual({ id: '1' });
    expect(fake.calls).toHaveLength(2);
    expect(slept).toEqual([500]);
  });

  it('retries server errors on a GET', async () => {
    const { client, fake } = setup([failing(500), failing(500), ok()]);
    await expect(client.request(get)).resolves.toEqual({ id: '1' });
    expect(fake.calls).toHaveLength(3);
  });

  it('does not retry an expired token', async () => {
    const { client, fake } = setup([
      { method: 'GET', path: '/me', status: 400, body: { error: { code: 190 } } },
    ]);
    await expect(client.request(get)).rejects.toBeInstanceOf(MetaAuthError);
    expect(fake.calls).toHaveLength(1);
  });

  it('does not repeat a rate-limit-only POST after a server error', async () => {
    const { client, fake } = setup([failing(500, 'POST', feed.path)]);
    await expect(client.request(feed)).rejects.toBeInstanceOf(MetaTransientError);
    expect(fake.calls).toHaveLength(1);
  });

  it('repeats a rate-limit-only POST after a throttle', async () => {
    const { client, fake } = setup([throttled('POST', feed.path), ok('POST', feed.path)]);
    await expect(client.request(feed)).resolves.toEqual({ id: '1' });
    expect(fake.calls).toHaveLength(2);
  });

  it('defaults a POST to rate-limit-only', async () => {
    const { client, fake } = setup([failing(500, 'POST', feed.path)]);
    await expect(client.request({ ...feed, retry: undefined })).rejects.toBeInstanceOf(
      MetaTransientError,
    );
    expect(fake.calls).toHaveLength(1);
  });

  it('never retries with retry "none"', async () => {
    const { client, fake } = setup([throttled()]);
    await expect(client.request({ ...get, retry: 'none' })).rejects.toBeInstanceOf(
      MetaRateLimitError,
    );
    expect(fake.calls).toHaveLength(1);
  });

  it('turns a fetch rejection into a transient error', async () => {
    let calls = 0;
    const { client } = setup([], {
      fetch: () => {
        calls += 1;
        return Promise.reject(new TypeError(`failed for ${FAKE_SYSTEM_TOKEN}`));
      },
    });

    const error = await client.request(get).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MetaTransientError);
    expect(inspect(error)).not.toContain(FAKE_SYSTEM_TOKEN);
    expect(calls).toBe(4);
  });

  it('treats an unreadable 2xx body as transient', async () => {
    const { client, fake } = setup([{ method: 'POST', path: feed.path, body: '{"id":' }]);
    await expect(client.request(feed)).rejects.toBeInstanceOf(MetaTransientError);
    expect(fake.calls).toHaveLength(1);
  });

  it('maps an error body that came with status 200', async () => {
    const { client } = setup([{ method: 'GET', path: '/me', body: { error: { code: 190 } } }]);
    await expect(client.request(get)).rejects.toBeInstanceOf(MetaAuthError);
  });

  it('removes the token and the app secret from error messages', async () => {
    const { client } = setup([
      { method: 'GET', path: '/me', status: 400, fixture: 'http/error-echo-token.json' },
    ]);

    const error = (await client.request(get).catch((e: unknown) => e)) as MetaAuthError;

    expect(error.message).toContain('Malformed access token [REDACTED] (secret [REDACTED])');
    expect(inspect(error)).not.toContain(FAKE_SYSTEM_TOKEN);
    expect(inspect(error)).not.toContain(FAKE_APP_SECRET);
  });

  it('waits before the next request when usage is high', async () => {
    const usage = { 'x-app-usage': '{"call_count":96}' };
    const { client, slept } = setup([{ ...ok(), headers: usage }, ok()]);
    await client.request(get);
    expect(slept).toEqual([]);
    await client.request(get);
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(55_000);
    expect(slept[0]).toBeLessThanOrEqual(60_000);
  });

  it('gives up without waiting when Meta blocks for longer than maxWaitMs', async () => {
    const usage = {
      'x-business-use-case-usage':
        '{"1000000000000001":[{"call_count":100,"estimated_time_to_regain_access":30}]}',
    };
    const { client, fake, slept } = setup([{ ...throttled(), headers: usage }]);

    await expect(client.request(get)).rejects.toBeInstanceOf(MetaRateLimitError);
    await expect(client.request(get)).rejects.toBeInstanceOf(MetaRateLimitError);

    expect(fake.calls).toHaveLength(1);
    expect(slept).toEqual([]);
  });

  it('rejects a path that carries its own query', async () => {
    const { client, fake } = setup([]);
    await expect(client.request({ ...get, path: '/me?access_token=x' })).rejects.toThrow(TypeError);
    expect(fake.calls).toHaveLength(0);
  });

  it('logs method, path and status without the token or the query', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'debug',
      env: {},
      destination: { write: (line: string) => void lines.push(line) },
    });
    const { client } = setup([ok()], { logger });

    await client.request({ ...get, query: { fields: 'id' } });

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      msg: 'meta.request',
      method: 'GET',
      path: '/me',
      status: 200,
      attempt: 1,
      usagePercent: null,
    });
    for (const secret of [FAKE_SYSTEM_TOKEN, FAKE_APP_SECRET, 'appsecret_proof', 'fields']) {
      expect(lines[0]).not.toContain(secret);
    }
  });
});

describe('GraphClient.getPaged', () => {
  const route = (page: number): FakeRoute => ({
    method: 'GET',
    path: '/me/accounts',
    fixture: `http/paged-${page}.json`,
  });
  const list = { path: '/me/accounts', token, query: { limit: 2 } };

  it('follows cursors.after and never paging.next', async () => {
    const { client, fake } = setup([route(1), route(2), route(3)]);

    const items = await client.getPaged<{ id: string }>(list);

    expect(items.map((item) => item.id.slice(-1))).toEqual(['1', '2', '3', '4', '5']);
    expect(fake.calls.map((call) => call.query.get('after'))).toEqual([
      null,
      'cursor-1',
      'cursor-2',
    ]);
    for (const call of fake.calls) {
      expect(call.query.get('limit')).toBe('2');
      expect(call.query.has('access_token')).toBe(false);
    }
    fake.assertAllUsed();
  });

  it('stops at maxItems', async () => {
    const { client, fake } = setup([route(1), route(2), route(3)]);

    await expect(client.getPaged({ ...list, maxItems: 3 })).resolves.toHaveLength(3);

    expect(fake.calls).toHaveLength(2);
    expect(() => fake.assertAllUsed()).toThrow('unused routes');
  });

  it('rejects a response without a data array', async () => {
    const { client } = setup([ok('GET', '/me/accounts')]);
    await expect(client.getPaged(list)).rejects.toBeInstanceOf(MetaTransientError);
  });
});
