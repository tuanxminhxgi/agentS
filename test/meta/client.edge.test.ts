import { describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import * as comments from '../../src/meta/comments.js';
import * as errors from '../../src/meta/errors.js';
import * as http from '../../src/meta/http.js';
import * as meta from '../../src/meta/index.js';
import * as insights from '../../src/meta/insights.js';
import * as pages from '../../src/meta/pages.js';
import * as publish from '../../src/meta/publish.js';
import * as schedule from '../../src/meta/schedule.js';
import * as status from '../../src/meta/status.js';
import { FAKE_APP_SECRET, FAKE_SYSTEM_TOKEN, graphFake } from '../helpers/graph-fake.js';

const config = MetaConfigSchema.parse({});
const env = { META_SYSTEM_USER_TOKEN: FAKE_SYSTEM_TOKEN, META_APP_SECRET: FAKE_APP_SECRET };
const POST = '1000000000000001_3000000000000001';

const accounts = [
  { method: 'GET', path: '/me/accounts', fixture: 'pages/me-accounts-1.json' },
  { method: 'GET', path: '/me/accounts', fixture: 'pages/me-accounts-2.json' },
];

describe('src/meta/index.ts', () => {
  it.each(
    Object.entries({ comments, errors, http, insights, pages, publish, schedule, status }),
  )('re-exports every value %s exports', (_name, module) => {
    for (const [name, value] of Object.entries(module)) {
      expect((meta as Record<string, unknown>)[name], name).toBe(value);
    }
  });

  it('does not hand out the app secret proof', () => {
    expect(Object.keys(meta)).not.toContain('appSecretProof');
  });
});

describe('createMetaClient wiring', () => {
  it('lists the managed pages once for all capabilities, and reads with the page token', async () => {
    const graph = graphFake([
      ...accounts,
      { method: 'GET', path: `/${POST}`, fixture: 'status/published.json' },
      { method: 'POST', path: '/555', body: { success: true } },
    ]);
    const client = meta.createMetaClient({ config, env, fetch: graph.fetch });

    await client.pages.list();
    const remote = await client.reader.getPostStatus(POST);
    await client.moderator.hideComment('1000000000000001', '555');

    expect(remote.status).toBe('published');
    expect(graph.calls.slice(2).map((call) => call.headers.get('authorization'))).toEqual([
      'Bearer EAAB-FAKE-PAGE-TOKEN-000001',
      'Bearer EAAB-FAKE-PAGE-TOKEN-000001',
    ]);
    graph.assertAllUsed();
  });

  it('applies the injected clock to the publisher', async () => {
    const graph = graphFake([]);
    const client = meta.createMetaClient({
      config,
      env,
      fetch: graph.fetch,
      now: () => new Date('2030-01-01T00:00:00Z'),
    });
    const store = meta.memoryPostStore();

    await expect(
      client.publisher(store).publishPhotoPost({
        pageId: 'alpha-news' as Parameters<typeof store.claim>[0],
        fbPageId: '1000000000000001',
        idempotencyKey: 'k',
        imagePath: '/nonexistent.jpg',
        caption: 'c',
        mode: { kind: 'scheduled', at: new Date('2029-01-01T00:00:00Z') },
      }),
    ).rejects.toThrow(meta.MetaScheduleWindowError);
    expect(store.rows).toHaveLength(0);
    expect(graph.calls).toHaveLength(0);
  });
});
