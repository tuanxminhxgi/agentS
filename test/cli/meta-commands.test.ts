import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type CliIo, commands } from '../../src/cli/commands/index.js';
import { createMetaCommands } from '../../src/cli/commands/meta.js';
import { createDb, type Db } from '../../src/db/connection.js';
import { listPages, upsertPage } from '../../src/db/repositories/pages.js';
import { claimPost, getPostByFbId, markPostRemote } from '../../src/db/repositories/posts.js';
import { asPageId } from '../../src/core/ids.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import {
  FAKE_APP_SECRET,
  FAKE_SYSTEM_TOKEN,
  type FakeRoute,
  graphFake,
} from '../helpers/graph-fake.js';

const configDir = resolve(import.meta.dirname, '../fixtures/meta/cli/config');
const NOW = new Date('2026-01-01T00:00:00Z');
const AT = '2026-01-02T15:00:00+07:00';
const POST = '1000000000000001_3000000000000001';

const accounts: FakeRoute[] = [
  { method: 'GET', path: '/me/accounts', fixture: 'pages/me-accounts-1.json' },
  { method: 'GET', path: '/me/accounts', fixture: 'pages/me-accounts-2.json' },
];
const publishRoutes: FakeRoute[] = [
  { method: 'POST', path: '/1000000000000001/photos', fixture: 'publish/photo.json' },
  { method: 'POST', path: '/1000000000000001/feed', fixture: 'publish/feed.json' },
];

const graphError = (status: number, code: number, message: string) => ({
  status,
  body: { error: { message, type: 'OAuthException', code } },
});

let image: string;
let dir: string;
const printed: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'meta-cli-'));
  image = join(dir, 'photo.jpg');
  await writeFile(image, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

// Whatever a test did, no line it printed may hold a token or the app secret.
afterEach(() => {
  const text = printed.splice(0).join('\n');
  expect(text).not.toContain('EAAB-FAKE');
  expect(text).not.toContain(FAKE_APP_SECRET);
});

async function run(
  name: string,
  args: string[],
  opts: { routes?: FakeRoute[]; openDb?: () => Db | null; env?: NodeJS.ProcessEnv } = {},
) {
  const graph = graphFake(opts.routes ?? []);
  const out: string[] = [];
  const err: string[] = [];
  const keep = (lines: string[]) => (line: string) => {
    lines.push(line);
    printed.push(line);
  };
  const io: CliIo = {
    out: keep(out),
    err: keep(err),
    env: opts.env ?? {
      META_SYSTEM_USER_TOKEN: FAKE_SYSTEM_TOKEN,
      META_APP_SECRET: FAKE_APP_SECRET,
    },
    cwd: process.cwd(),
  };
  const metaCommands = createMetaCommands({
    fetch: graph.fetch,
    now: () => NOW,
    openDb: opts.openDb ?? (() => null),
  });
  const command = metaCommands[name as keyof typeof metaCommands];
  const code = await command.run([...args, '--config-dir', configDir], io);
  return { code, out, err, graph };
}

const postArgs = (...extra: string[]) => ['--page', 'alpha-news', '--image', image, ...extra];

describe('meta commands', () => {
  it('are registered in the CLI', () => {
    expect(Object.keys(commands)).toEqual(
      expect.arrayContaining(['meta:pages', 'meta:post-test', 'meta:status', 'meta:insights']),
    );
  });

  it('meta:pages --no-sync lists pages, profile keys and profiles without access', async () => {
    const { code, out, graph } = await run('meta:pages', ['--no-sync'], { routes: accounts });

    expect(code).toBe(0);
    expect(out).toEqual([
      'alpha-news  1000000000000001  Fake Alpha News',
      '(no profile)  1000000000000003  Fake Gamma News',
      '(no profile)  1000000000000004  Fake Delta News',
      'no access: beta-tech  1000000000000002',
    ]);
    graph.assertAllUsed();
  });

  it('meta:pages --json prints one JSON document', async () => {
    const { code, out } = await run('meta:pages', ['--no-sync', '--json'], { routes: accounts });

    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] ?? '')).toMatchObject({
      matched: [{ key: 'alpha-news', canPublish: true }],
      noAccess: [{ key: 'beta-tech' }],
    });
  });

  it('meta:pages without DATABASE_URL exits 2 naming it', async () => {
    const { code, err, graph } = await run('meta:pages', []);

    expect(code).toBe(2);
    expect(err.join('\n')).toContain('DATABASE_URL');
    expect(graph.calls).toHaveLength(0);
  });

  it.each([
    ['both --at and --now', postArgs.bind(null, '--at', AT, '--now'), 'exactly one'],
    ['neither --at nor --now', postArgs.bind(null), 'exactly one'],
    ['a time without offset', postArgs.bind(null, '--at', '2026-01-02T15:00:00'), 'offset'],
    ['a date that does not exist', postArgs.bind(null, '--at', '2026-02-30T15:00:00Z'), 'offset'],
    ['a time too soon', postArgs.bind(null, '--at', '2026-01-01T00:05:00Z'), 'window'],
    ['a time too late', postArgs.bind(null, '--at', '2026-03-01T00:00:00Z'), 'window'],
    ['an unknown page', () => ['--page', 'nope', '--image', image, '--now'], 'unknown page'],
    ['no image', () => ['--page', 'alpha-news', '--now'], '--image'],
    [
      'a missing image file',
      () => ['--page', 'alpha-news', '--image', '/nonexistent.jpg', '--now'],
      'cannot read image',
    ],
    ['no DATABASE_URL', postArgs.bind(null, '--now'), 'DATABASE_URL'],
    ['an unknown option', postArgs.bind(null, '--now', '--all'), '--all'],
  ])('meta:post-test exits 2 with usage for %s', async (_case, args, message) => {
    const { code, err, graph } = await run('meta:post-test', args());

    expect(code).toBe(2);
    expect(err[0]).toContain(message);
    expect(err[1]).toMatch(/^usage: meta:post-test /);
    expect(graph.calls).toHaveLength(0);
  });

  it.each([[[]], [['--post', '123']]])('meta:status exits 2 for %j', async (args) => {
    const { code, graph } = await run('meta:status', args);

    expect(code).toBe(2);
    expect(graph.calls).toHaveLength(0);
  });

  it('meta:status prints status and permalink, and why nothing local was updated', async () => {
    const { code, out } = await run('meta:status', ['--post', POST], {
      routes: [...accounts, { method: 'GET', path: `/${POST}`, fixture: 'status/published.json' }],
    });

    expect(code).toBe(0);
    expect(out).toEqual([
      'status: published',
      'permalink: https://www.facebook.com/1000000000000001/posts/3000000000000001',
      'local: not updated (DATABASE_URL is not set)',
    ]);
  });

  it('meta:insights prints a line per metric', async () => {
    const { code, out } = await run('meta:insights', ['--post', POST], {
      routes: [
        ...accounts,
        { method: 'GET', path: `/${POST}/insights`, fixture: 'insights/post.json' },
      ],
    });

    expect(code).toBe(0);
    expect(out).toEqual([
      'post_media_view  1200',
      'post_clicks  34',
      'post_reactions_by_type_total  like=3 love=1',
    ]);
  });

  it('meta:insights names the metrics Meta rejects', async () => {
    const path = `/${POST}/insights`;
    const rejected = { method: 'GET', path, ...graphError(400, 100, '(#100) Invalid parameter') };
    const { code, out, graph } = await run('meta:insights', ['--post', POST], {
      routes: [
        ...accounts,
        rejected,
        { method: 'GET', path, fixture: 'insights/post-media-view.json' },
        { method: 'GET', path, fixture: 'insights/post-clicks.json' },
        rejected,
      ],
    });

    expect(code).toBe(0);
    expect(out).toEqual([
      'post_media_view  1200',
      'post_clicks  34',
      'unsupported: post_reactions_by_type_total',
    ]);
    graph.assertAllUsed();
  });

  it('exits 1 with the token hint for error 190, even when Meta echoes the token', async () => {
    const { code, err } = await run('meta:pages', ['--no-sync'], {
      routes: [
        {
          method: 'GET',
          path: '/me/accounts',
          ...graphError(400, 190, `Invalid token ${FAKE_SYSTEM_TOKEN}`),
        },
      ],
    });

    expect(code).toBe(1);
    expect(err[0]).toMatch(/^auth: /);
    expect(err[1]).toBe('hint: check META_SYSTEM_USER_TOKEN');
  });

  it('exits 1 naming a missing Meta variable', async () => {
    const { code, err } = await run('meta:insights', ['--post', POST], { env: {} });

    expect(code).toBe(1);
    expect(err).toEqual(['missing environment variable META_SYSTEM_USER_TOKEN']);
  });

  it('exits 1 with the file and field of a broken config', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const broken = resolve(import.meta.dirname, '../fixtures/config/broken');
    const code = await createMetaCommands()['meta:pages'].run(['--config-dir', broken], {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      env: {},
      cwd: process.cwd(),
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toMatch(/^config: /);
    expect(err.join('\n')).toContain('broken-page.yaml: postsPerDay');
  });

  it('prints only the error code when the database cannot be reached', async () => {
    const url = 'postgres://agents:hunter2secret@127.0.0.1:1/agents';
    const { code, err } = await run('meta:post-test', postArgs('--now'), {
      openDb: () => createDb(url),
    });

    expect(code).toBe(1);
    expect(err).toEqual(['database error (ECONNREFUSED)']);
  });

  describe.skipIf(!hasTestDb())('with a test database', () => {
    let testDb: Awaited<ReturnType<typeof withTestDb>>;
    // A handle of its own for each command, which destroys it when it is done.
    const openDb = () =>
      createDb(process.env.TEST_DATABASE_URL ?? '', { searchPath: testDb.schema, max: 2 });
    const alpha = asPageId('alpha-news');

    beforeEach(async () => {
      testDb = await withTestDb();
    });

    afterEach(async () => {
      await testDb.drop();
    });

    it('meta:pages upserts the matched page', async () => {
      const { code } = await run('meta:pages', [], { routes: accounts, openDb });

      expect(code).toBe(0);
      expect(await listPages(testDb.db)).toMatchObject([
        { id: 'alpha-news', fb_page_id: '1000000000000001', name: 'Alpha News' },
      ]);
    });

    it('meta:post-test schedules once and reports the same post as reused', async () => {
      const first = await run('meta:post-test', postArgs('--at', AT), {
        routes: [...accounts, ...publishRoutes],
        openDb,
      });

      expect(first.err).toEqual([]);
      expect(first.code).toBe(0);
      expect(first.out).toEqual([`${POST}  scheduled`]);
      first.graph.assertAllUsed();
      const feed = first.graph.calls.at(-1)?.form as URLSearchParams;
      expect(feed.get('message')).toBe('agentS test post 2026-01-02T08:00:00.000Z');
      const row = await getPostByFbId(testDb.db, alpha, POST);
      expect(row?.idempotencyKey).toMatch(
        /^post-test:alpha-news:2026-01-02T08:00:00\.000Z:[0-9a-f]{12}$/,
      );

      const again = await run('meta:post-test', postArgs('--at', AT), { openDb });

      expect(again.code).toBe(0);
      expect(again.out).toEqual([`${POST}  scheduled  reused`]);
      expect(again.graph.calls).toHaveLength(0);
    });

    it('meta:post-test exits 1 with the App Review hint on a permission error', async () => {
      const { code, err } = await run('meta:post-test', postArgs('--now', '--key', 'k1'), {
        routes: [
          ...accounts,
          {
            method: 'POST',
            path: '/1000000000000001/photos',
            ...graphError(403, 200, '(#200) Requires pages_manage_posts permission'),
          },
        ],
        openDb,
      });

      expect(code).toBe(1);
      expect(err[0]).toMatch(/^permission: /);
      expect(err[1]).toMatch(/^hint: .*App Review.*Business Verification/);
    });

    it('meta:status updates the local row, and says when there is none', async () => {
      const routes: FakeRoute[] = [
        ...accounts,
        { method: 'GET', path: `/${POST}`, fixture: 'status/published.json' },
      ];
      const missing = await run('meta:status', ['--post', POST], { routes, openDb });
      expect(missing.out.at(-1)).toBe('local: not updated (no local row for this post)');

      await upsertPage(testDb.db, {
        id: alpha,
        fbPageId: '1000000000000001',
        name: 'Alpha News',
        niche: 'thời sự',
      });
      const { row } = await claimPost(testDb.db, alpha, {
        idempotencyKey: 'k1',
        draftId: null,
        scheduledAt: null,
      });
      await markPostRemote(testDb.db, alpha, row.id, { fbPostId: POST, status: 'scheduled' });

      const found = await run('meta:status', ['--post', POST], { routes, openDb });

      expect(found.code).toBe(0);
      expect(found.out).toHaveLength(2);
      expect(await getPostByFbId(testDb.db, alpha, POST)).toMatchObject({ status: 'published' });
    });
  });
});
