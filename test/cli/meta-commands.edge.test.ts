import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type CliIo } from '../../src/cli/commands/index.js';
import { createMetaCommands } from '../../src/cli/commands/meta.js';
import { main } from '../../src/cli/main.js';
import { asPageId } from '../../src/core/ids.js';
import { createDb, type Db } from '../../src/db/connection.js';
import { getPage } from '../../src/db/repositories/pages.js';
import { getPostByFbId } from '../../src/db/repositories/posts.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import {
  FAKE_APP_SECRET,
  FAKE_SYSTEM_TOKEN,
  type FakeRoute,
  graphFake,
} from '../helpers/graph-fake.js';

const configDir = resolve(import.meta.dirname, '../fixtures/meta/cli/config');
const NOW = new Date('2026-01-01T00:00:00Z');
const POST = '1000000000000001_3000000000000001';
const META_ENV = {
  META_SYSTEM_USER_TOKEN: FAKE_SYSTEM_TOKEN,
  META_APP_SECRET: FAKE_APP_SECRET,
};

const accounts: FakeRoute[] = [
  { method: 'GET', path: '/me/accounts', fixture: 'pages/me-accounts-1.json' },
  { method: 'GET', path: '/me/accounts', fixture: 'pages/me-accounts-2.json' },
];
const publishRoutes: FakeRoute[] = [
  { method: 'POST', path: '/1000000000000001/photos', fixture: 'publish/photo.json' },
  { method: 'POST', path: '/1000000000000001/feed', fixture: 'publish/feed.json' },
];

let dir: string;
let image: string;
let textFile: string;
const printed: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'meta-cli-edge-'));
  image = join(dir, 'photo.jpg');
  textFile = join(dir, 'notes.txt');
  await writeFile(image, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]));
  await writeFile(textFile, 'not an image');
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => {
  const text = printed.splice(0).join('\n');
  expect(text).not.toContain('EAAB-FAKE');
  expect(text).not.toContain(FAKE_APP_SECRET);
  expect(text).not.toContain('hunter2');
});

function capture(env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const keep = (lines: string[]) => (line: string) => {
    lines.push(line);
    printed.push(line);
  };
  const io: CliIo = { out: keep(out), err: keep(err), env, cwd: process.cwd() };
  return { io, out, err };
}

async function run(
  name: 'meta:pages' | 'meta:post-test' | 'meta:status' | 'meta:insights',
  args: string[],
  opts: {
    routes?: FakeRoute[];
    openDb?: ((io: CliIo) => Db | null) | 'default';
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const graph = graphFake(opts.routes ?? []);
  const { io, out, err } = capture(opts.env ?? META_ENV);
  const openDb = opts.openDb ?? (() => null);
  const command = createMetaCommands({
    fetch: graph.fetch,
    now: () => NOW,
    ...(openDb === 'default' ? {} : { openDb }),
  })[name];
  const code = await command.run([...args, '--config-dir', configDir], io);
  return { code, out, err, graph };
}

const postArgs = (...extra: string[]) => ['--page', 'alpha-news', '--image', image, ...extra];

describe('meta:post-test schedule window bounds', () => {
  // 10 minutes of lead plus 120 s of margin; 30 days at most.
  it.each(['2026-01-01T00:12:00Z', '2026-01-31T00:00:00Z', '2026-01-31T07:00:00+07:00'])(
    'accepts %s and goes on to ask for the database',
    async (at) => {
      const { code, err, graph } = await run('meta:post-test', postArgs('--at', at));

      expect(code).toBe(2);
      expect(err[0]).toContain('DATABASE_URL is not set');
      expect(graph.calls).toHaveLength(0);
    },
  );

  it.each(['2026-01-01T00:11:59Z', '2026-01-31T00:00:01Z', '2026-01-01T07:00:00+07:00'])(
    'refuses %s',
    async (at) => {
      const { code, err, graph } = await run('meta:post-test', postArgs('--at', at));

      expect(code).toBe(2);
      expect(err[0]).toContain('outside the window');
      expect(graph.calls).toHaveLength(0);
    },
  );

  it.each([
    '',
    'tomorrow',
    '2026-01-02',
    '2026-13-02T10:00:00Z',
    '2026-01-02T10:00:00+0700',
    '2026-01-02T10:00:00+99:00',
  ])('refuses the time %j', async (at) => {
    const { code, graph } = await run('meta:post-test', postArgs('--at', at));

    expect(code).toBe(2);
    expect(graph.calls).toHaveLength(0);
  });
});

describe('meta commands, other edges', () => {
  it.each(['meta:pages', 'meta:status', 'meta:insights'] as const)(
    '%s refuses a positional argument with exit 2',
    async (name) => {
      const { code, err, graph } = await run(name, ['extra']);

      expect(code).toBe(2);
      expect(err[1]).toContain(`usage: ${name} `);
      expect(graph.calls).toHaveLength(0);
    },
  );

  it('is reachable through the CLI entry point', async () => {
    const { io, err } = capture({});

    expect(await main(['meta:insights'], io)).toBe(2);
    expect(err[0]).toBe('meta:insights: --post is required');
  });

  it('meta:status names a page without a profile', async () => {
    const post = '1000000000000003_5';
    const { code, out } = await run('meta:status', ['--post', post, '--json'], {
      routes: [...accounts, { method: 'GET', path: `/${post}`, fixture: 'status/published.json' }],
    });

    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] ?? '')).toMatchObject({
      status: 'published',
      updated: false,
      reason: 'no profile for Facebook page 1000000000000003',
    });
  });

  it('meta:insights exits 1 with the permission hint for a page the System User lacks', async () => {
    const { code, err } = await run('meta:insights', ['--post', '1000000000000002_5'], {
      routes: accounts,
    });

    expect(code).toBe(1);
    expect(err[0]).toMatch(/^permission: /);
    expect(err[1]).toMatch(/^hint: .*App Review/);
  });

  it('meta:insights --json prints one JSON document', async () => {
    const { code, out } = await run('meta:insights', ['--post', POST, '--json'], {
      routes: [
        ...accounts,
        { method: 'GET', path: `/${POST}/insights`, fixture: 'insights/post.json' },
      ],
    });

    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] ?? '')).toMatchObject({ fbPostId: POST, unsupported: [] });
  });

  // The default `openDb`, which reads DATABASE_URL from the environment of the command.
  it.each([
    ['an unreachable server', 'postgres://agents:hunter2secret@127.0.0.1:1/agents'],
    ['a malformed URL', 'postgres://agents:hunter2#secret@127.0.0.1:1/agents'],
  ])('never prints the database password with %s', async (_case, url) => {
    const env = { ...META_ENV, DATABASE_URL: url };
    const statusRoute = { method: 'GET', path: `/${POST}`, fixture: 'status/published.json' };

    for (const [name, args, routes] of [
      ['meta:pages', [], accounts],
      ['meta:post-test', postArgs('--now'), []],
      ['meta:status', ['--post', POST], [...accounts, statusRoute]],
    ] as const) {
      const { code, err } = await run(name, [...args], {
        routes: [...routes],
        env,
        openDb: 'default',
      });

      expect(code, name).toBe(1);
      expect(err, name).toHaveLength(1);
      expect(err[0], name).toMatch(/^database error \([A-Z_]+\)$/);
    }
  });

  describe.skipIf(!hasTestDb())('with a test database', () => {
    let testDb: Awaited<ReturnType<typeof withTestDb>>;
    const openDb = () =>
      createDb(process.env.TEST_DATABASE_URL ?? '', { searchPath: testDb.schema, max: 2 });
    const alpha = asPageId('alpha-news');

    beforeEach(async () => {
      testDb = await withTestDb();
    });

    afterEach(async () => {
      await testDb.drop();
    });

    it('reuses the post for the same instant written with another offset', async () => {
      const first = await run('meta:post-test', postArgs('--at', '2026-01-02T15:00:00+07:00'), {
        routes: [...accounts, ...publishRoutes],
        openDb,
      });
      const again = await run('meta:post-test', postArgs('--at', '2026-01-02T08:00:00Z'), {
        openDb,
      });

      expect(first.code).toBe(0);
      expect(again.out).toEqual([`${POST}  scheduled  reused`]);
      expect(again.graph.calls).toHaveLength(0);
    });

    it('publishes once with --now, with the caption given, and prints JSON', async () => {
      const args = postArgs('--now', '--caption', 'Xin chào', '--json');
      const first = await run('meta:post-test', args, {
        routes: [...accounts, ...publishRoutes],
        openDb,
      });
      const again = await run('meta:post-test', args, { openDb });

      expect(first.code).toBe(0);
      expect(JSON.parse(first.out[0] ?? '')).toMatchObject({
        fbPostId: POST,
        status: 'published',
        reused: false,
      });
      const feed = first.graph.calls.at(-1)?.form as URLSearchParams;
      expect(feed.get('message')).toBe('Xin chào');
      expect(feed.get('published')).toBe('true');
      expect(JSON.parse(again.out[0] ?? '')).toMatchObject({ status: 'published', reused: true });
      expect(again.graph.calls).toHaveLength(0);
      expect((await getPostByFbId(testDb.db, alpha, POST))?.idempotencyKey).toMatch(
        /^post-test:alpha-news:now:[0-9a-f]{12}$/,
      );
    });

    it('makes no call for a file that is not an image, even with --key', async () => {
      const { code, err, graph } = await run(
        'meta:post-test',
        ['--page', 'alpha-news', '--image', textFile, '--now', '--key', 'k2'],
        { openDb },
      );

      expect(code).toBe(1);
      expect(err[0]).toMatch(/^invalid-request: image is not a JPEG or PNG/);
      expect(graph.calls).toHaveLength(0);
    });

    it('creates no page row when a Meta variable is missing', async () => {
      const { code, err } = await run('meta:post-test', postArgs('--now'), { openDb, env: {} });

      expect(code).toBe(1);
      expect(err).toEqual(['missing environment variable META_SYSTEM_USER_TOKEN']);
      expect(await getPage(testDb.db, alpha)).toBeUndefined();
    });
  });
});
