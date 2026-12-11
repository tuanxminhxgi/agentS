import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { sql } from 'kysely';

import { loadConfig } from '../../core/config/index.js';
import { createDb, type Db } from '../../db/connection.js';
import { pendingMigrations } from '../../db/migrate.js';
import type { CliCommand, CliIo } from './index.js';

export interface DoctorCheck {
  name: 'config' | 'database' | 'migrations';
  status: 'ok' | 'fail' | 'skipped';
  detail: string;
}

const DB_TIMEOUT_MS = 5000;
// pool.end() waits for connections still being opened, so a silent server would block it forever.
const CLOSE_TIMEOUT_MS = 2000;

function withTimeout<T>(work: Promise<T>, ms = DB_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(`no answer after ${ms} ms`), { code: 'TIMEOUT' }));
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

// Only the pg/node error code: messages can echo the user name or the connection string.
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'unknown error';
}

// Host, port and database name only: the URL's credentials never reach the output.
// An unencoded "/", "?" or "#" in the password makes the parser end the authority early, so the host, port
// or "database name" then holds part of the password. Treat that as an invalid URL instead of printing it.
function describeTarget(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const database = parsed.pathname.slice(1);
    if (database.includes('/') || database.includes('@')) return undefined;
    const userInfoEnd = url.lastIndexOf('@');
    const authorityStart = url.indexOf('://') + 3;
    if (userInfoEnd > authorityStart && /[/?#]/.test(url.slice(authorityStart, userInfoEnd))) return undefined;
    return `${parsed.hostname}:${parsed.port || '5432'}/${database}`;
  } catch {
    return undefined;
  }
}

async function checkConfig(configDir: string): Promise<DoctorCheck> {
  try {
    const { pages } = await loadConfig(configDir);
    const keys = [...pages.keys()];
    const list = keys.length > 0 ? ` (${keys.join(', ')})` : '';
    return { name: 'config', status: 'ok', detail: `${keys.length} pages${list}` };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { name: 'config', status: 'fail', detail };
  }
}

async function checkDatabase(
  env: NodeJS.ProcessEnv,
  varName: string,
  makeDb: (url: string) => Db,
): Promise<[DoctorCheck, DoctorCheck]> {
  const skipMigrations: DoctorCheck = {
    name: 'migrations',
    status: 'skipped',
    detail: 'database check failed',
  };

  const url = env[varName];
  if (url === undefined || url === '') {
    return [
      { name: 'database', status: 'fail', detail: `environment variable ${varName} is not set` },
      skipMigrations,
    ];
  }

  const target = describeTarget(url);
  if (target === undefined) {
    return [
      { name: 'database', status: 'fail', detail: `${varName} is not a valid URL` },
      skipMigrations,
    ];
  }

  let db: Db | undefined;
  try {
    db = makeDb(url);
    try {
      await withTimeout(sql`select 1`.execute(db));
    } catch (error) {
      return [
        {
          name: 'database',
          status: 'fail',
          detail: `cannot reach ${target} (${errorCode(error)})`,
        },
        { name: 'migrations', status: 'skipped', detail: 'database unreachable' },
      ];
    }

    const database: DoctorCheck = { name: 'database', status: 'ok', detail: target };
    try {
      const pending = await withTimeout(pendingMigrations(db));
      const migrations: DoctorCheck =
        pending.length === 0
          ? { name: 'migrations', status: 'ok', detail: 'all applied' }
          : { name: 'migrations', status: 'fail', detail: `pending: ${pending.join(', ')}` };
      return [database, migrations];
    } catch (error) {
      return [
        database,
        {
          name: 'migrations',
          status: 'fail',
          detail: `cannot read migration state (${errorCode(error)})`,
        },
      ];
    }
  } catch (error) {
    return [
      { name: 'database', status: 'fail', detail: `cannot open connection (${errorCode(error)})` },
      skipMigrations,
    ];
  } finally {
    // Bounded: the CLI exits via process.exit, so an abandoned socket cannot keep it alive.
    if (db) await withTimeout(db.destroy(), CLOSE_TIMEOUT_MS).catch(() => undefined);
  }
}

export async function runDoctor(opts: {
  configDir: string;
  env: NodeJS.ProcessEnv;
  createDb?: (url: string) => Db;
  databaseUrlEnv?: string;
}): Promise<DoctorCheck[]> {
  const makeDb = opts.createDb ?? ((url: string) => createDb(url));
  const config = await checkConfig(opts.configDir);
  const [database, migrations] = await checkDatabase(
    opts.env,
    opts.databaseUrlEnv ?? 'DATABASE_URL',
    makeDb,
  );
  return [config, database, migrations];
}

const LABELS: Record<DoctorCheck['status'], string> = {
  ok: 'ok',
  fail: 'FAIL',
  skipped: 'skipped',
};

function printCheck(check: DoctorCheck, io: CliIo): void {
  const prefix = `${LABELS[check.status].padEnd(9)}${check.name.padEnd(12)}`;
  const print = (line: string) => (check.status === 'fail' ? io.err(line) : io.out(line));
  const [first = '', ...rest] = check.detail.split('\n');
  print(`${prefix}${first}`);
  for (const line of rest) print(`${' '.repeat(prefix.length)}${line}`);
}

export const doctorCommand: CliCommand = {
  summary: 'check config, database and migrations',
  async run(args, io) {
    let values: { 'config-dir'?: string; 'database-url-env'?: string; 'search-path'?: string };
    try {
      ({ values } = parseArgs({
        args,
        options: {
          'config-dir': { type: 'string' },
          'database-url-env': { type: 'string' },
          'search-path': { type: 'string' },
        },
        strict: true,
        allowPositionals: false,
      }));
    } catch (error) {
      io.err(`doctor: ${(error as Error).message}`);
      return 2;
    }

    const searchPath = values['search-path'];
    const checks = await runDoctor({
      configDir: resolve(io.cwd, values['config-dir'] ?? 'config'),
      env: io.env,
      databaseUrlEnv: values['database-url-env'] ?? 'DATABASE_URL',
      createDb: (url) => createDb(url, { searchPath }),
    });

    for (const check of checks) printCheck(check, io);
    return checks.every((check) => check.status === 'ok') ? 0 : 1;
  },
};
