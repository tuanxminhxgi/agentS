import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { sql } from 'kysely';
import { describe, expect, it, vi } from 'vitest';

import { runDoctor } from '../../src/cli/commands/doctor.js';
import type { CliIo } from '../../src/cli/commands/index.js';
import { main } from '../../src/cli/main.js';
import { createDb } from '../../src/db/connection.js';
import { hasTestDb } from '../helpers/db.js';

const fixtures = resolve(import.meta.dirname, '../fixtures/config');
const validDir = resolve(fixtures, 'valid');
const brokenDir = resolve(fixtures, 'broken');
const refused = 'postgres://agents:hunter2secret@127.0.0.1:1/agents';

function fakeIo(env: NodeJS.ProcessEnv = {}, cwd = process.cwd()) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line), env, cwd };
  return { io, out, err };
}

describe('doctor edge cases', () => {
  it('still checks the database when the config is broken', async () => {
    const checks = await runDoctor({ configDir: brokenDir, env: { DATABASE_URL: refused } });

    expect(checks.map((c) => [c.name, c.status])).toEqual([
      ['config', 'fail'],
      ['database', 'fail'],
      ['migrations', 'skipped'],
    ]);
    for (const line of (checks[0]?.detail ?? '').split('\n')) {
      expect(line).toMatch(/^\S+\.yaml: \S+ - .+/);
    }
  });

  it('closes the connection after a failed connection attempt', async () => {
    const db = createDb(refused);
    const destroy = vi.spyOn(db, 'destroy');

    await runDoctor({ configDir: validDir, env: { DATABASE_URL: refused }, createDb: () => db });

    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('names the variable given by --database-url-env when it is empty', async () => {
    const { io, err } = fakeIo({ OTHER_URL: '', DATABASE_URL: refused });

    const code = await main(
      ['doctor', '--config-dir', validDir, '--database-url-env', 'OTHER_URL'],
      io,
    );

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('environment variable OTHER_URL is not set');
  });

  it('does not echo a value that is not a URL', async () => {
    const { io, out, err } = fakeIo({ DATABASE_URL: 'hunter2secret' });

    expect(await main(['doctor', '--config-dir', validDir], io)).toBe(1);
    expect(err.join('\n')).toContain('DATABASE_URL is not a valid URL');
    expect([...out, ...err].join('\n')).not.toContain('hunter2secret');
  });

  it.each([
    ['digits then "?"', 'postgres://agents:4321?hunter2secret@127.0.0.1:1/agents'],
    ['digits then "#"', 'postgres://agents:4321#hunter2secret@127.0.0.1:1/agents'],
    ['digits then "/"', 'postgres://agents:4321/hunter2secret@127.0.0.1:1/agents'],
    ['"@" then "/"', 'postgres://agents:4321@cd/hunter2secret@127.0.0.1:1/agents'],
    ['"@" then "?"', 'postgres://agents:4321@hunter2secret?x@127.0.0.1:1/agents'],
  ])('prints no part of a password with an unencoded %s', async (_name, url) => {
    const checks = await runDoctor({
      configDir: validDir,
      env: { DATABASE_URL: url },
      // Never reached when the URL is rejected; keeps a regression from doing a DNS lookup.
      createDb: () => createDb('postgres://agents@127.0.0.1:1/agents'),
    });

    expect(checks[1]?.status).toBe('fail');
    expect(JSON.stringify(checks)).not.toMatch(/hunter2secret|4321/);
  });

  it('still connects with a percent-encoded password and does not print it', async () => {
    const checks = await runDoctor({
      configDir: validDir,
      env: { DATABASE_URL: 'postgres://agents:p%40ss%2Fw%3Fo%23rd@127.0.0.1:1/agents' },
    });

    expect(checks[1]?.detail).toBe('cannot reach 127.0.0.1:1/agents (ECONNREFUSED)');
    expect(JSON.stringify(checks)).not.toMatch(/p%40ss|p@ss/);
  });

  it.skipIf(!hasTestDb())('creates no table in an unmigrated schema', async () => {
    const url = process.env.TEST_DATABASE_URL ?? '';
    const schema = `t_doctor_ro_${Date.now().toString(36)}`;
    const admin = createDb(url, { max: 1 });
    try {
      await admin.schema.createSchema(schema).execute();

      const checks = await runDoctor({
        configDir: validDir,
        env: { DATABASE_URL: url },
        createDb: (u) => createDb(u, { searchPath: schema }),
      });

      expect(checks[2]).toMatchObject({ name: 'migrations', status: 'fail' });
      const { rows } = await sql<{ name: string }>`
        select table_name as name from information_schema.tables where table_schema = ${schema}
      `.execute(admin);
      expect(rows).toEqual([]);
    } finally {
      await admin.schema.dropSchema(schema).ifExists().cascade().execute();
      await admin.destroy();
    }
  });

  it('uses <io.cwd>/config when --config-dir is not given', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'doctor-'));
    try {
      cpSync(validDir, join(dir, 'config'), { recursive: true });
      const { io, out } = fakeIo({}, dir);

      await main(['doctor'], io);

      expect(out.join('\n')).toMatch(/^ok\s+config\s+2 pages \(alpha-news, beta-tech\)$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
