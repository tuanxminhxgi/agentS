import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CliIo } from '../../src/cli/commands/index.js';
import { main } from '../../src/cli/main.js';
import { createDb } from '../../src/db/connection.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const fixtures = resolve(import.meta.dirname, '../fixtures/config');
const validDir = resolve(fixtures, 'valid');
const brokenDir = resolve(fixtures, 'broken');

function fakeIo(env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env,
    cwd: process.cwd(),
  };
  return { io, out, err };
}

describe('doctor', () => {
  it('exits 1 and names the file and field of a broken page profile', async () => {
    const { io, err } = fakeIo({});

    expect(await main(['doctor', '--config-dir', brokenDir], io)).toBe(1);
    const text = err.join('\n');
    expect(text).toContain('broken-page.yaml');
    expect(text).toContain('postsPerDay');
  });

  it('reports an unreachable database as FAIL with migrations skipped, without the password', async () => {
    const { io, out, err } = fakeIo({
      DATABASE_URL: 'postgres://agents:hunter2secret@127.0.0.1:1/agents',
    });

    expect(await main(['doctor', '--config-dir', validDir], io)).toBe(1);
    expect(err.join('\n')).toMatch(/^FAIL\s+database\s+cannot reach 127\.0\.0\.1:1\/agents/m);
    expect(out.join('\n')).toMatch(/^skipped\s+migrations/m);
    expect([...out, ...err].join('\n')).not.toContain('hunter2secret');
  });

  it('reports a missing DATABASE_URL as a FAIL that names the variable', async () => {
    const { io, err } = fakeIo({});

    expect(await main(['doctor', '--config-dir', validDir], io)).toBe(1);
    expect(err.join('\n')).toMatch(/^FAIL\s+database\s+environment variable DATABASE_URL is not set/m);
  });

  it('rejects an unknown option with exit code 2', async () => {
    const { io, err } = fakeIo({});

    expect(await main(['doctor', '--nope'], io)).toBe(2);
    expect(err.join('\n')).toContain('doctor:');
  });

  describe.skipIf(!hasTestDb())('with a test database', () => {
    it('exits 0 and prints three ok lines for a valid config and a migrated schema', async () => {
      const testDb = await withTestDb();
      try {
        const { io, out, err } = fakeIo({ TEST_DATABASE_URL: process.env.TEST_DATABASE_URL });

        const code = await main(
          [
            'doctor',
            '--config-dir',
            validDir,
            '--database-url-env',
            'TEST_DATABASE_URL',
            '--search-path',
            testDb.schema,
          ],
          io,
        );

        expect(code).toBe(0);
        expect(err).toEqual([]);
        expect(out).toHaveLength(3);
        expect(out[0]).toMatch(/^ok\s+config\s+2 pages \(alpha-news, beta-tech\)$/);
        expect(out[1]).toMatch(/^ok\s+database\s+/);
        expect(out[2]).toMatch(/^ok\s+migrations\s+/);
      } finally {
        await testDb.drop();
      }
    });

    it('exits 1 and names the pending migration on an unmigrated schema', async () => {
      const url = process.env.TEST_DATABASE_URL ?? '';
      const schema = `t_doctor_${Date.now().toString(36)}`;
      const setup = createDb(url, { max: 1 });
      await setup.schema.createSchema(schema).execute();
      await setup.destroy();

      try {
        const { io, out, err } = fakeIo({ TEST_DATABASE_URL: url });
        const code = await main(
          [
            'doctor',
            '--config-dir',
            validDir,
            '--database-url-env',
            'TEST_DATABASE_URL',
            '--search-path',
            schema,
          ],
          io,
        );

        expect(code).toBe(1);
        expect(out.join('\n')).toMatch(/^ok\s+database\s+/m);
        expect(err.join('\n')).toContain('pending: 0001_init');
      } finally {
        const cleanup = createDb(url, { max: 1 });
        try {
          await cleanup.schema.dropSchema(schema).ifExists().cascade().execute();
        } finally {
          await cleanup.destroy();
        }
      }
    });
  });
});
