import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IngestConfigSchema, type IngestConfig } from '../../src/core/config/app-schema.js';
import { decodeText } from '../../src/ingest/fetch/decode.js';
import { createPoliteFetcher } from '../../src/ingest/fetch/polite-fetcher.js';
import { createFakeClock, createFixtureFetch, type FixtureRoute } from '../helpers/fixture-fetch.js';

const root = fileURLToPath(new URL('../fixtures/ingest/robots/', import.meta.url));

const html: FixtureRoute = { headers: { 'content-type': 'text/html' }, body: '<p>ok</p>' };

function setup(routes: Record<string, FixtureRoute>, overrides: Partial<IngestConfig> = {}) {
  const clock = createFakeClock();
  const fetch = createFixtureFetch(routes, { root, clock });
  const config = { ...IngestConfigSchema.parse({}), ...overrides };
  const fetcher = createPoliteFetcher({ config, fetch, sleep: clock.sleep, now: clock.now });

  /** Runs the fake clock until the pending requests are done. */
  async function run<T>(pending: Promise<T>): Promise<T> {
    await clock.advance(600_000);
    return pending;
  }
  const urls = () => fetch.calls.map((call) => call.url);
  const startOf = (url: string) => fetch.calls.find((call) => call.url === url)?.startedAt ?? NaN;
  return { clock, fetch, fetcher, config, run, urls, startOf };
}

describe('politeness per host', () => {
  it('sends one request at a time, in order, with a pause after each', async () => {
    const { fetcher, run, urls, startOf } = setup({
      'https://a.test/1': { ...html, delayMs: 500 },
      'https://a.test/2': { ...html, delayMs: 500 },
      'https://a.test/3': html,
    });

    await run(Promise.all([1, 2, 3].map((n) => fetcher.fetchText(`https://a.test/${n}`))));

    expect(urls()).toEqual([
      'https://a.test/robots.txt',
      'https://a.test/1',
      'https://a.test/2',
      'https://a.test/3',
    ]);
    expect(startOf('https://a.test/1')).toBe(3000);
    expect(startOf('https://a.test/2')).toBe(3000 + 500 + 3000);
    expect(startOf('https://a.test/3')).toBe(6500 + 500 + 3000);
  });

  it('does not make one host wait for another', async () => {
    const { fetcher, run, startOf } = setup({
      'https://a.test/1': { ...html, delayMs: 5000 },
      'https://b.test/1': { ...html, delayMs: 5000 },
    });

    await run(
      Promise.all([
        fetcher.fetchText('https://a.test/1'),
        fetcher.fetchText('https://b.test/1'),
      ]),
    );

    expect(startOf('https://a.test/1')).toBe(3000);
    expect(startOf('https://b.test/1')).toBe(3000);
  });

  it('uses a longer Crawl-delay', async () => {
    const { fetcher, run, startOf } = setup({
      'https://a.test/robots.txt': { file: 'crawl-delay.txt' },
      'https://a.test/1': html,
      'https://a.test/2': html,
    });

    await run(
      Promise.all([
        fetcher.fetchText('https://a.test/1'),
        fetcher.fetchText('https://a.test/2'),
      ]),
    );

    expect(startOf('https://a.test/1')).toBe(10_000);
    expect(startOf('https://a.test/2')).toBe(20_000);
  });

  it('does not request a host whose Crawl-delay is too long', async () => {
    const { fetcher, run, urls } = setup(
      { 'https://a.test/robots.txt': { file: 'crawl-delay.txt' } },
      { maxCrawlDelayMs: 5000 },
    );

    expect(await run(fetcher.fetchText('https://a.test/1'))).toEqual({
      status: 'blocked',
      url: 'https://a.test/1',
      reason: 'crawl-delay-too-long',
    });
    expect(urls()).toEqual(['https://a.test/robots.txt']);
  });

  it.each([429, 503])('backs a host off after a %i, also for queued requests', async (status) => {
    const { fetcher, run, urls } = setup({
      'https://a.test/1': { status, headers: { 'retry-after': '1' } },
      'https://a.test/2': html,
      'https://b.test/1': html,
    });
    const backedOff = (url: string) => ({ status: 'blocked', url, reason: 'host-backoff' });

    const [first, queued] = await run(
      Promise.all([
        fetcher.fetchText('https://a.test/1'),
        fetcher.fetchText('https://a.test/2'),
      ]),
    );
    const later = await run(fetcher.fetchText('https://a.test/3'));
    const other = await run(fetcher.fetchText('https://b.test/1'));

    expect(first).toMatchObject({ status: 'error', reason: 'http', httpStatus: status });
    expect(queued).toEqual(backedOff('https://a.test/2'));
    expect(later).toEqual(backedOff('https://a.test/3'));
    expect(other.status).toBe('ok');
    expect(urls().filter((url) => url.startsWith('https://a.test/'))).toEqual([
      'https://a.test/robots.txt',
      'https://a.test/1',
    ]);
    expect(fetcher.stats()).toEqual({
      requests: 4,
      byHost: { 'a.test': 2, 'b.test': 2 },
      blocked: 2,
    });
  });
});

describe('robots.txt', () => {
  it('does not request a disallowed path', async () => {
    const { fetcher, run, urls } = setup({ 'https://a.test/robots.txt': { file: 'private.txt' } });

    const outcome = await run(fetcher.fetchText('https://a.test/private/x'));

    expect(outcome).toMatchObject({ status: 'blocked', reason: 'robots' });
    expect(urls()).toEqual(['https://a.test/robots.txt']);
  });

  it.each<[string, FixtureRoute]>([
    ['a 500', { status: 500 }],
    ['a network error', { throws: new TypeError('fetch failed') }],
    ['a timeout', { hang: true }],
    ['a file above the size cap', { body: new Uint8Array(100_001) }],
  ])('closes the host after %s on robots.txt', async (_name, route) => {
    const { fetcher, run, urls } = setup(
      { 'https://a.test/robots.txt': route },
      { maxResponseBytes: 100_000 },
    );

    const outcome = await run(fetcher.fetchText('https://a.test/1'));

    expect(outcome).toMatchObject({ status: 'blocked', reason: 'robots-unreachable' });
    expect(urls()).toEqual(['https://a.test/robots.txt']);
  });

  it('requests nothing more after a 429 on robots.txt', async () => {
    const { fetcher, run, urls } = setup({ 'https://a.test/robots.txt': { status: 429 } });

    const outcome = await run(fetcher.fetchText('https://a.test/1'));

    expect(outcome).toMatchObject({ status: 'blocked', reason: 'host-backoff' });
    expect(urls()).toEqual(['https://a.test/robots.txt']);
  });

  it('follows a redirected robots.txt', async () => {
    const { fetcher, run } = setup({
      'https://a.test/robots.txt': {
        status: 301,
        headers: { location: 'https://www.a.test/robots.txt' },
      },
      'https://www.a.test/robots.txt': { file: 'private.txt' },
    });

    const outcome = await run(fetcher.fetchText('https://a.test/private/x'));

    expect(outcome).toMatchObject({ status: 'blocked', reason: 'robots' });
  });
});

describe('requests and responses', () => {
  it('identifies itself and sends only the expected headers', async () => {
    const { fetcher, fetch, run, config } = setup({ 'https://a.test/feed': html });

    await run(fetcher.fetchText('https://a.test/feed', { accept: 'xml' }));

    for (const call of fetch.calls) expect(call.headers['user-agent']).toBe(config.userAgent);
    expect(fetch.calls[1]?.headers).toEqual({
      'user-agent': config.userAgent,
      accept: 'application/rss+xml,application/atom+xml,application/xml,text/xml;q=0.9,*/*;q=0.1',
      'accept-language': 'vi,en;q=0.7',
    });
  });

  it('sends the validators and reports a 304', async () => {
    const { fetcher, fetch, run } = setup({ 'https://a.test/feed': { status: 304 } });

    const outcome = await run(
      fetcher.fetchText('https://a.test/feed', {
        etag: '"v1"',
        lastModified: 'Mon, 07 Dec 2026 00:00:00 GMT',
      }),
    );

    expect(outcome).toEqual({ status: 'not-modified', url: 'https://a.test/feed' });
    expect(fetch.calls[1]?.headers).toMatchObject({
      'if-none-match': '"v1"',
      'if-modified-since': 'Mon, 07 Dec 2026 00:00:00 GMT',
    });
  });

  it('returns the text and the new validators of a 200', async () => {
    const { fetcher, run } = setup({
      'https://a.test/1': {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          etag: '"v2"',
          'last-modified': 'Tue, 08 Dec 2026 00:00:00 GMT',
        },
        body: '<p>Tin mới</p>',
      },
    });

    expect(await run(fetcher.fetchText('https://a.test/1'))).toEqual({
      status: 'ok',
      url: 'https://a.test/1',
      finalUrl: 'https://a.test/1',
      httpStatus: 200,
      contentType: 'text/html; charset=utf-8',
      text: '<p>Tin mới</p>',
      etag: '"v2"',
      lastModified: 'Tue, 08 Dec 2026 00:00:00 GMT',
    });
  });

  it('accepts a response without a content type', async () => {
    const { fetcher, run } = setup({ 'https://a.test/1': { body: 'tin' } });

    expect(await run(fetcher.fetchText('https://a.test/1'))).toMatchObject({
      status: 'ok',
      contentType: null,
      text: 'tin',
    });
  });

  it.each<[string, FixtureRoute, string, number | null]>([
    ['a 404', { status: 404 }, 'http', 404],
    ['an image', { headers: { 'content-type': 'image/jpeg' } }, 'unsupported-content-type', 200],
    ['a hanging response', { hang: true }, 'timeout', null],
    ['a response slower than the timeout', { ...html, delayMs: 20_000 }, 'timeout', null],
    ['a thrown TypeError', { throws: new TypeError('fetch failed') }, 'network', null],
    [
      'a redirect to another scheme',
      { status: 302, headers: { location: 'data:text/html,x' } },
      'http',
      302,
    ],
  ])('reports %s as an error', async (_name, route, reason, httpStatus) => {
    const { fetcher, run, urls } = setup({ 'https://a.test/1': route });

    expect(await run(fetcher.fetchText('https://a.test/1'))).toEqual({
      status: 'error',
      url: 'https://a.test/1',
      reason,
      httpStatus,
    });
    expect(urls()).toHaveLength(2);
  });

  it.each(['file:///etc/passwd', 'not a url'])('never requests %s', async (url) => {
    const { fetcher, run, urls } = setup({});

    expect(await run(fetcher.fetchText(url))).toMatchObject({ status: 'error', reason: 'network' });
    expect(urls()).toEqual([]);
  });

  it('stops reading a body above the size cap', async () => {
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(60_000));
      },
      cancel() {
        cancelled = true;
      },
    });
    const clock = createFakeClock();
    const fetcher = createPoliteFetcher({
      config: { ...IngestConfigSchema.parse({}), maxResponseBytes: 100_000 },
      fetch: (input) =>
        Promise.resolve(
          input === 'https://a.test/robots.txt'
            ? new Response(null, { status: 404 })
            : new Response(endless),
        ),
      sleep: clock.sleep,
      now: clock.now,
    });

    const pending = fetcher.fetchText('https://a.test/1');
    await clock.advance(600_000);

    expect(await pending).toMatchObject({ status: 'error', reason: 'too-large' });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(5);
  });
});

describe('redirects', () => {
  const to = (location: string): FixtureRoute => ({ status: 302, headers: { location } });

  it('follows them and reports the final URL', async () => {
    const { fetcher, run, startOf } = setup({
      'https://a.test/old': to('/new'),
      'https://a.test/new': html,
    });

    const outcome = await run(fetcher.fetchText('https://a.test/old'));

    expect(outcome).toMatchObject({
      status: 'ok',
      url: 'https://a.test/old',
      finalUrl: 'https://a.test/new',
    });
    expect(startOf('https://a.test/new')).toBe(6000);
  });

  it('checks robots.txt on every hop', async () => {
    const { fetcher, run, urls } = setup({
      'https://a.test/old': to('https://b.test/private/x'),
      'https://b.test/robots.txt': { file: 'private.txt' },
    });

    const outcome = await run(fetcher.fetchText('https://a.test/old'));

    expect(outcome).toEqual({ status: 'blocked', url: 'https://a.test/old', reason: 'robots' });
    expect(urls()).not.toContain('https://b.test/private/x');
  });

  it('gives up after maxRedirects hops', async () => {
    const { fetcher, run, urls } = setup(
      {
        'https://a.test/1': to('/2'),
        'https://a.test/2': to('/3'),
        'https://a.test/3': to('/4'),
        'https://a.test/4': html,
      },
      { maxRedirects: 2 },
    );

    expect(await run(fetcher.fetchText('https://a.test/1'))).toMatchObject({
      status: 'error',
      reason: 'too-many-redirects',
      httpStatus: 302,
    });
    expect(urls()).not.toContain('https://a.test/4');
  });
});

describe('decoding', () => {
  // "Tiếng Việt đỏ" in windows-1258, which writes tone marks as separate bytes.
  const vietnamese = [
    0x54, 0x69, 0xea, 0xec, 0x6e, 0x67, 0x20, 0x56, 0x69, 0xea, 0xf2, 0x74, 0x20, 0xf0, 0x6f, 0xd2,
  ];
  const bytes = (before: string) =>
    new Uint8Array([...new TextEncoder().encode(before), ...vietnamese]);

  it.each([
    ['the header', 'text/html; charset=windows-1258', ''],
    ['<meta charset>', 'text/html', '<meta charset="windows-1258">'],
    [
      'http-equiv',
      'text/html',
      '<meta http-equiv="Content-Type" content="text/html; charset=windows-1258">',
    ],
  ])('reads windows-1258 named by %s', async (_name, contentType, meta) => {
    const { fetcher, run } = setup({
      'https://a.test/1': { headers: { 'content-type': contentType }, body: bytes(meta) },
    });

    const outcome = await run(fetcher.fetchText('https://a.test/1'));

    expect(outcome).toMatchObject({ status: 'ok', text: `${meta}Tiếng Việt đỏ` });
  });

  it('falls back to UTF-8 for an unknown label', () => {
    const text = new TextEncoder().encode('Tiếng Việt');

    expect(decodeText(text, 'text/html; charset=nonsense')).toBe('Tiếng Việt');
  });

  it('uses a byte order mark when nothing names the charset', () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x61, 0x00]), null)).toBe('a');
  });
});
