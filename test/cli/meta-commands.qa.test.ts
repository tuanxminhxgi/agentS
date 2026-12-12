import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CliIo } from '../../src/cli/commands/index.js';
import { createMetaCommands } from '../../src/cli/commands/meta.js';
import {
  FAKE_APP_SECRET,
  FAKE_SYSTEM_TOKEN,
  type FakeRoute,
  graphFake,
} from '../helpers/graph-fake.js';

const configDir = resolve(import.meta.dirname, '../fixtures/meta/cli/config');
const env = { META_SYSTEM_USER_TOKEN: FAKE_SYSTEM_TOKEN, META_APP_SECRET: FAKE_APP_SECRET };

async function run(name: 'meta:pages' | 'meta:insights' | 'meta:status', args: string[], routes: FakeRoute[] = []) {
  const graph = graphFake(routes);
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (l) => out.push(l), err: (l) => err.push(l), env, cwd: process.cwd() };
  const code = await createMetaCommands({ fetch: graph.fetch, openDb: () => null })[name].run(args, io);
  return { code, out, err, graph };
}

describe('meta commands (qa)', () => {
  it('exits 1 with a config error, and no call, when the config dir does not exist', async () => {
    const { code, err, graph } = await run('meta:pages', ['--no-sync', '--config-dir', '/nonexistent-dir']);

    expect(code).toBe(1);
    expect(err[0]).toMatch(/^config: /);
    expect(graph.calls).toHaveLength(0);
  });

  it('meta:insights with a malformed post id exits 2 and makes no call', async () => {
    for (const post of ['abc', '_5', '5_', '1000000000000001_']) {
      const { code, graph } = await run('meta:insights', ['--post', post, '--config-dir', configDir]);

      expect(code, post).toBe(2);
      expect(graph.calls, post).toHaveLength(0);
    }
  });

  it('meta:status with --post given without a value exits 2', async () => {
    const { code, graph } = await run('meta:status', ['--config-dir', configDir, '--post']);

    expect(code).toBe(2);
    expect(graph.calls).toHaveLength(0);
  });

  it('meta:pages --no-sync needs no DATABASE_URL and prints nothing secret on a 190', async () => {
    const { code, err, out } = await run('meta:pages', ['--no-sync', '--config-dir', configDir], [
      {
        method: 'GET',
        path: '/me/accounts',
        status: 400,
        body: { error: { message: `bad ${FAKE_SYSTEM_TOKEN}`, type: 'OAuthException', code: 190 } },
      },
    ]);

    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err.join('\n')).not.toContain(FAKE_SYSTEM_TOKEN);
    expect(err).toContain('hint: check META_SYSTEM_USER_TOKEN');
  });
});
