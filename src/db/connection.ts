import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';

import type { Database } from './schema.js';

export type Db = Kysely<Database>;

// pg lets `options` in the URL override the pool's `options`, which would silently ignore searchPath.
function withoutUrlOptions(url: string): string {
  const parsed = new URL(url);
  if (!parsed.searchParams.has('options')) return url;
  parsed.searchParams.delete('options');
  return parsed.toString();
}

export function createDb(url: string, opts: { searchPath?: string; max?: number } = {}): Db {
  const { searchPath, max } = opts;
  const pool = new pg.Pool({
    connectionString: searchPath ? withoutUrlOptions(url) : url,
    options: searchPath ? `-c search_path=${searchPath}` : undefined,
    max,
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** Round trip to the server; rejects when it cannot be reached. */
export async function pingDb(db: Db): Promise<void> {
  await sql`select 1`.execute(db);
}
