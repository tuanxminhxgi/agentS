import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { type LoadedConfig, parsePageProfile } from '../../src/core/config/loader.js';
import { asPageId } from '../../src/core/ids.js';
import { createLogger, type Logger } from '../../src/core/logger.js';
import { getPage, listPages } from '../../src/db/repositories/pages.js';
import { MetaAuthError, MetaPermissionError } from '../../src/meta/errors.js';
import { GraphClient } from '../../src/meta/http.js';
import {
  listManagedPages,
  matchPages,
  PageTokenStore,
  syncPages,
} from '../../src/meta/pages.js';
import { AccessToken } from '../../src/meta/token.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';
import {
  FAKE_APP_SECRET,
  FAKE_SYSTEM_TOKEN,
  type FakeRoute,
  graphFake,
} from '../helpers/graph-fake.js';

const systemToken = new AccessToken(FAKE_SYSTEM_TOKEN, 'system');

const accounts = (page: 1 | 2): FakeRoute => ({
  method: 'GET',
  path: '/me/accounts',
  fixture: `pages/me-accounts-${page}.json`,
});
const listing = [accounts(1), accounts(2)];

function setup(routes: FakeRoute[], logger?: Logger) {
  const fake = graphFake(routes);
  const graph = new GraphClient({
    config: MetaConfigSchema.parse({}),
    appSecret: FAKE_APP_SECRET,
    fetch: fake.fetch,
    sleep: () => Promise.resolve(),
    logger,
  });
  return { graph, fake };
}

function profiles(entries: Record<string, string>): LoadedConfig['pages'] {
  return new Map(
    Object.entries(entries).map(([key, facebookPageId]) => {
      const text = JSON.stringify({
        facebookPageId,
        name: `Profile ${key}`,
        niche: `niche of ${key}`,
        persona: 'editor',
        voiceRules: ['short'],
        sources: [{ kind: 'rss', url: 'https://example.com/feed' }],
        postingWindows: [{ start: '08:00', end: '09:00' }],
        postsPerDay: 1,
        imageTemplates: ['plain'],
      });
      return [asPageId(key), parsePageProfile(key, text, `${key}.yaml`)];
    }),
  );
}

const twoProfiles = profiles({ beta: '1000000000000002', alpha: '1000000000000001' });

describe('listManagedPages', () => {
  it('lists every cursor page with the page tokens', async () => {
    const { graph, fake } = setup(listing);

    const managed = await listManagedPages(graph, systemToken);

    expect(managed.map((page) => page.fbPageId)).toEqual([
      '1000000000000001',
      '1000000000000003',
      '1000000000000004',
    ]);
    expect(managed.every((page) => page.token instanceof AccessToken)).toBe(true);
    expect(managed.map((page) => page.token.reveal())).toEqual([
      'EAAB-FAKE-PAGE-TOKEN-000001',
      'EAAB-FAKE-PAGE-TOKEN-000003',
      'EAAB-FAKE-PAGE-TOKEN-000004',
    ]);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.query.get('fields')).toBe('id,name,access_token,tasks');
    expect(fake.calls[0]?.query.get('limit')).toBe('100');
    expect(fake.calls[0]?.query.has('after')).toBe(false);
    expect(fake.calls[1]?.query.get('after')).toBe('FAKE-CURSOR-1');
    fake.assertAllUsed();
  });

  it('says which pages it can publish to', async () => {
    const { graph } = setup(listing);

    const managed = await listManagedPages(graph, systemToken);

    expect(managed.map((page) => page.canPublish)).toEqual([true, false, true]);
  });

  it('accepts MANAGE alone and treats missing tasks as none', async () => {
    const { graph } = setup([
      {
        method: 'GET',
        path: '/me/accounts',
        body: {
          data: [
            { id: '1', name: 'a', access_token: 'EAAB-FAKE-1', tasks: ['MANAGE'] },
            { id: '2', name: 'b', access_token: 'EAAB-FAKE-2' },
          ],
        },
      },
    ]);

    const managed = await listManagedPages(graph, systemToken);

    expect(managed.map(({ tasks, canPublish }) => ({ tasks, canPublish }))).toEqual([
      { tasks: ['MANAGE'], canPublish: true },
      { tasks: [], canPublish: false },
    ]);
  });

  it('stops at maxPages', async () => {
    const { graph, fake } = setup(listing);

    const managed = await listManagedPages(graph, systemToken, { maxPages: 1 });

    expect(managed.map((page) => page.fbPageId)).toEqual(['1000000000000001']);
    expect(fake.calls).toHaveLength(1);
  });

  it('skips a row without a token and warns once with the page id only', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'warn',
      env: {},
      destination: { write: (line: string) => void lines.push(line) },
    });
    const { graph } = setup(
      [
        {
          method: 'GET',
          path: '/me/accounts',
          body: { data: [{ id: '1000000000000009', name: 'Fake Nameless', tasks: [] }] },
        },
      ],
      logger,
    );

    await expect(listManagedPages(graph, systemToken)).resolves.toEqual([]);

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      level: 40,
      msg: 'meta.pages.no_token',
      fbPageId: '1000000000000009',
    });
    expect(lines[0]).not.toContain('Fake Nameless');
  });
});

describe('PageTokenStore', () => {
  it('lists once for several callers, concurrent and later', async () => {
    const { graph, fake } = setup(listing);
    const store = new PageTokenStore(graph, systemToken);

    const [first, second] = await Promise.all([
      store.tokenFor('1000000000000001'),
      store.tokenFor('1000000000000004'),
    ]);
    const third = await store.tokenFor('1000000000000001');

    expect(first.reveal()).toBe('EAAB-FAKE-PAGE-TOKEN-000001');
    expect(second.reveal()).toBe('EAAB-FAKE-PAGE-TOKEN-000004');
    expect(third).toBe(first);
    expect(await store.list()).toHaveLength(3);
    expect(fake.calls).toHaveLength(2);
  });

  it('refuses an unknown page, naming the id and no token', async () => {
    const { graph } = setup(listing);
    const store = new PageTokenStore(graph, systemToken);

    const error = await store.tokenFor('1000000000000002').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MetaPermissionError);
    expect((error as Error).message).toContain('1000000000000002');
    expect((error as Error).message).not.toContain('EAAB');
  });

  it('lists again after invalidate', async () => {
    const { graph, fake } = setup([...listing, ...listing]);
    const store = new PageTokenStore(graph, systemToken);

    await store.tokenFor('1000000000000001');
    store.invalidate();
    await store.tokenFor('1000000000000001');

    expect(fake.calls).toHaveLength(4);
    fake.assertAllUsed();
  });

  it('does not cache a failed listing', async () => {
    const { graph } = setup([
      {
        method: 'GET',
        path: '/me/accounts',
        status: 400,
        body: { error: { message: 'expired', code: 190 } },
      },
      ...listing,
    ]);
    const store = new PageTokenStore(graph, systemToken);

    await expect(store.tokenFor('1000000000000001')).rejects.toBeInstanceOf(MetaAuthError);
    await expect(store.tokenFor('1000000000000001')).resolves.toBeInstanceOf(AccessToken);
  });
});

describe('matchPages', () => {
  it('splits profiles and managed pages into matched, no access and unmapped', async () => {
    const { graph } = setup(listing);

    const report = matchPages(twoProfiles, await listManagedPages(graph, systemToken));

    expect(report).toEqual({
      matched: [
        {
          key: 'alpha',
          fbPageId: '1000000000000001',
          remoteName: 'Fake Alpha News',
          canPublish: true,
        },
      ],
      noAccess: [{ key: 'beta', fbPageId: '1000000000000002' }],
      unmapped: [
        { fbPageId: '1000000000000003', name: 'Fake Gamma News' },
        { fbPageId: '1000000000000004', name: 'Fake Delta News' },
      ],
    });
    expect(JSON.stringify(report)).not.toContain('EAAB');
  });

  it('sorts by key and by Facebook page id, whatever the input order', async () => {
    const { graph } = setup(listing);
    const managed = (await listManagedPages(graph, systemToken)).reverse();

    const report = matchPages(
      profiles({ zulu: '1000000000000001', echo: '1000000000000004', bravo: '7', able: '8' }),
      managed,
    );

    expect(report.matched.map((page) => page.key)).toEqual(['echo', 'zulu']);
    expect(report.noAccess.map((page) => page.key)).toEqual(['able', 'bravo']);
    expect(report.unmapped.map((page) => page.fbPageId)).toEqual(['1000000000000003']);
  });
});

describe.skipIf(!hasTestDb())('syncPages', () => {
  let ctx: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    ctx = await withTestDb();
  });
  afterAll(async () => {
    await ctx?.drop();
  });

  it('upserts only the matched pages, and a second run changes nothing', async () => {
    const { graph } = setup(listing);
    const managed = await listManagedPages(graph, systemToken);
    // upsertPage always moves updated_at; everything else must stay.
    const rows = async () => (await listPages(ctx.db)).map((row) => ({ ...row, updated_at: null }));

    const report = await syncPages(ctx.db, twoProfiles, managed);

    expect(report).toEqual(matchPages(twoProfiles, managed));
    expect(JSON.stringify(report)).not.toContain('EAAB');
    expect(await getPage(ctx.db, asPageId('alpha'))).toMatchObject({
      fb_page_id: '1000000000000001',
      name: 'Profile alpha',
      niche: 'niche of alpha',
    });
    const first = await rows();
    expect(first.map((row) => row.id)).toEqual(['alpha']);
    expect(JSON.stringify(first)).not.toContain('EAAB');

    await expect(syncPages(ctx.db, twoProfiles, managed)).resolves.toEqual(report);
    expect(await rows()).toEqual(first);
  });
});
