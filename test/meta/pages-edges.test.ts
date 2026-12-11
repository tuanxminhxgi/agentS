// QA edge cases for T-014 that pages.test.ts does not cover.
import { inspect } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import { type LoadedConfig, parsePageProfile } from '../../src/core/config/loader.js';
import { asPageId } from '../../src/core/ids.js';
import { createLogger, type Logger } from '../../src/core/logger.js';
import { getPageState, setPaused } from '../../src/db/repositories/page-state.js';
import { getPage, listPages, upsertPage } from '../../src/db/repositories/pages.js';
import { MetaAuthError, MetaPermissionError } from '../../src/meta/errors.js';
import { GraphClient } from '../../src/meta/http.js';
import {
  listManagedPages,
  type ManagedPage,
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

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    level: 'debug',
    env: {},
    destination: { write: (line: string) => void lines.push(line) },
  });
  return { lines, logger };
}

const row = (id: string) => ({
  id,
  name: `Remote ${id}`,
  access_token: `EAAB-FAKE-PAGE-${id}`,
  tasks: ['CREATE_CONTENT'],
});

const accounts = (data: unknown[], after?: string): FakeRoute => ({
  method: 'GET',
  path: '/me/accounts',
  body: {
    data,
    paging:
      after === undefined
        ? {}
        : { cursors: { after }, next: 'https://graph.facebook.com/next-has-more' },
  },
});

const expired: FakeRoute = {
  method: 'GET',
  path: '/me/accounts',
  status: 400,
  body: { error: { message: `expired ${FAKE_SYSTEM_TOKEN}`, code: 190 } },
};

const managedPage = (fbPageId: string, canPublish = true): ManagedPage => ({
  fbPageId,
  name: `Remote ${fbPageId}`,
  tasks: canPublish ? ['CREATE_CONTENT'] : [],
  canPublish,
  token: new AccessToken(`EAAB-FAKE-PAGE-${fbPageId}`, `page ${fbPageId}`),
});

function profiles(
  entries: Record<string, string>,
  name: (key: string) => string = (key) => `Profile ${key}`,
): LoadedConfig['pages'] {
  return new Map(
    Object.entries(entries).map(([key, facebookPageId]) => {
      const text = JSON.stringify({
        facebookPageId,
        name: name(key),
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

describe('listManagedPages edges', () => {
  it('stops at 500 pages by default', async () => {
    const routes = Array.from({ length: 6 }, (_, batch) =>
      accounts(
        Array.from({ length: 100 }, (_, i) => row(String(batch * 100 + i + 1))),
        `cursor-${batch}`,
      ),
    );
    const { graph, fake } = setup(routes);

    const managed = await listManagedPages(graph, systemToken);

    expect(managed).toHaveLength(500);
    expect(fake.calls).toHaveLength(5);
  });

  it('skips an empty token like a missing one and keeps the other rows', async () => {
    const { lines, logger } = capture();
    const { graph } = setup(
      [accounts([{ ...row('1'), access_token: '' }, row('2'), { id: '3', name: 'Remote 3' }])],
      logger,
    );

    const managed = await listManagedPages(graph, systemToken);

    expect(managed.map((page) => page.fbPageId)).toEqual(['2']);
    const warnings = lines
      .map((line) => JSON.parse(line) as { msg: string; fbPageId?: string })
      .filter((entry) => entry.msg === 'meta.pages.no_token');
    expect(warnings.map((entry) => entry.fbPageId)).toEqual(['1', '3']);
    expect(lines.join('')).not.toContain('EAAB');
    expect(lines.join('')).not.toContain('Remote');
  });

  it('does not print a page token when a listed page is serialised or inspected', async () => {
    const { graph } = setup([accounts([row('1')])]);
    const store = new PageTokenStore(graph, systemToken);

    const managed = await store.list();

    expect(JSON.stringify(managed)).not.toContain('EAAB');
    expect(inspect(managed, { depth: 5, showHidden: true })).not.toContain('EAAB');
    expect(inspect(store, { depth: 5, showHidden: true })).not.toContain('EAAB');
  });
});

describe('PageTokenStore edges', () => {
  it('shares one failing listing between concurrent callers, then lists again', async () => {
    const { graph, fake } = setup([expired, accounts([row('1')])]);
    const store = new PageTokenStore(graph, systemToken);

    const results = await Promise.allSettled([store.tokenFor('1'), store.tokenFor('1')]);

    expect(fake.calls).toHaveLength(1);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      const reason: unknown = (result as PromiseRejectedResult).reason;
      expect(reason).toBeInstanceOf(MetaAuthError);
      expect((reason as Error).message).not.toContain(FAKE_SYSTEM_TOKEN);
    }
    await expect(store.tokenFor('1')).resolves.toBeInstanceOf(AccessToken);
    expect(fake.calls).toHaveLength(2);
  });

  it('caches nothing when a later cursor page fails', async () => {
    const { graph, fake } = setup([
      accounts([row('1')], 'cursor-a'),
      expired,
      accounts([row('1')]),
    ]);
    const store = new PageTokenStore(graph, systemToken);

    await expect(store.list()).rejects.toBeInstanceOf(MetaAuthError);
    await expect(store.list()).resolves.toHaveLength(1);
    expect(fake.calls).toHaveLength(3);
  });

  it('keeps the newer listing when one invalidated in flight fails', async () => {
    const { graph, fake } = setup([expired, accounts([row('1')])]);
    const store = new PageTokenStore(graph, systemToken);

    const stale = store.list();
    const rejected = expect(stale).rejects.toBeInstanceOf(MetaAuthError);
    store.invalidate();
    const fresh = store.list();

    await rejected;
    await expect(fresh).resolves.toHaveLength(1);
    expect(store.list()).toBe(fresh);
    expect(fake.calls).toHaveLength(2);
  });

  it('refuses a managed page that came without a token', async () => {
    const { graph } = setup([accounts([{ id: '1', name: 'Remote 1', tasks: ['MANAGE'] }])]);
    const store = new PageTokenStore(graph, systemToken);

    await expect(store.tokenFor('1')).rejects.toBeInstanceOf(MetaPermissionError);
  });
});

describe('matchPages edges', () => {
  it('handles no profiles and no managed pages', () => {
    expect(matchPages(new Map(), [])).toEqual({ matched: [], noAccess: [], unmapped: [] });
    expect(matchPages(profiles({ alpha: '1' }), [])).toEqual({
      matched: [],
      noAccess: [{ key: 'alpha', fbPageId: '1' }],
      unmapped: [],
    });
  });

  it('reports a managed page listed twice only once', () => {
    const report = matchPages(new Map(), [managedPage('9'), managedPage('9')]);

    expect(report.unmapped).toEqual([{ fbPageId: '9', name: 'Remote 9' }]);
  });

  it('does not reorder the caller input', () => {
    const managed = [managedPage('2'), managedPage('1')];

    matchPages(profiles({ beta: '2', alpha: '1' }), managed);

    expect(managed.map((page) => page.fbPageId)).toEqual(['2', '1']);
  });
});

describe.skipIf(!hasTestDb())('syncPages edges', () => {
  let ctx: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    ctx = await withTestDb();
  });
  afterAll(async () => {
    await ctx?.drop();
  });

  it('writes nothing when no profile matches', async () => {
    const report = await syncPages(ctx.db, profiles({ alpha: '1' }), [managedPage('2')]);

    expect(report.matched).toEqual([]);
    expect(await listPages(ctx.db)).toEqual([]);
  });

  it('upserts a page it cannot publish to, follows the profile and keeps pause flags', async () => {
    const gone = asPageId('gone');
    const alpha = asPageId('alpha');
    await upsertPage(ctx.db, { id: gone, fbPageId: '50', name: 'Old gone', niche: 'old' });
    await upsertPage(ctx.db, { id: alpha, fbPageId: '1', name: 'Old alpha', niche: 'old' });
    await setPaused(ctx.db, alpha, 'owner');
    const before = await getPage(ctx.db, gone);

    const report = await syncPages(ctx.db, profiles({ alpha: '1', gone: '50' }), [
      managedPage('1', false),
    ]);

    expect(report.matched.map((page) => [page.key, page.canPublish])).toEqual([['alpha', false]]);
    expect(await getPage(ctx.db, alpha)).toMatchObject({
      name: 'Profile alpha',
      niche: 'niche of alpha',
    });
    expect(await getPageState(ctx.db, alpha)).toMatchObject({ paused: true, reason: 'owner' });
    expect(await getPage(ctx.db, gone)).toEqual(before);
  });
});
