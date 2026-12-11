import { describe, expect, it } from 'vitest';

import { MetaConfigSchema } from '../../src/core/config/app-schema.js';
import * as meta from '../../src/meta/index.js';
import { FAKE_APP_SECRET, FAKE_SYSTEM_TOKEN, graphFake } from '../helpers/graph-fake.js';

const config = MetaConfigSchema.parse({});
const env = { META_SYSTEM_USER_TOKEN: FAKE_SYSTEM_TOKEN, META_APP_SECRET: FAKE_APP_SECRET };

describe('createMetaClient', () => {
  it.each(['META_SYSTEM_USER_TOKEN', 'META_APP_SECRET'] as const)(
    'throws naming %s when it is missing, without any value',
    (name) => {
      const create = () => meta.createMetaClient({ config, env: { ...env, [name]: '' } });

      expect(create).toThrow(`missing environment variable ${name}`);
      expect(create).not.toThrow(/FAKE|fake-app-secret/);
    },
  );

  it('hands out narrow capabilities', () => {
    const client = meta.createMetaClient({ config, env });

    expect(Object.keys(client.publisher(meta.memoryPostStore()))).toEqual(['publishPhotoPost']);
    expect(Object.keys(client.moderator).sort()).toEqual(['hideComment', 'unhideComment']);
    expect(Object.keys(client.reader).sort()).toEqual([
      'getPageInsights',
      'getPostInsights',
      'getPostStatus',
      'listComments',
      'refreshPostStatus',
    ]);
  });

  it('wires the injected fetch and the system user token into the page listing', async () => {
    const graph = graphFake([
      { method: 'GET', path: '/me/accounts', fixture: 'pages/me-accounts-2.json' },
    ]);
    const client = meta.createMetaClient({ config, env, fetch: graph.fetch });

    const pages = await client.pages.list();

    expect(pages.map((page) => page.fbPageId)).toEqual(['1000000000000004']);
    expect(graph.calls[0]?.headers.get('authorization')).toBe(`Bearer ${FAKE_SYSTEM_TOKEN}`);
    graph.assertAllUsed();
  });

  it('exports the public API from the module index', () => {
    const names = [
      'AccessToken',
      'GraphClient',
      'MetaAuthError',
      'MetaError',
      'PageTokenStore',
      'assertSchedulable',
      'createMetaClient',
      'createMetaModerator',
      'createMetaPublisher',
      'dbPostStore',
      'getPageInsights',
      'getPostInsights',
      'getPostStatus',
      'listComments',
      'listManagedPages',
      'matchPages',
      'memoryPostStore',
      'pageIdOfPost',
      'refreshPostStatus',
      'schedulableWindow',
      'syncPages',
      'toUnixSeconds',
    ];

    expect(Object.keys(meta)).toEqual(expect.arrayContaining(names));
  });
});
