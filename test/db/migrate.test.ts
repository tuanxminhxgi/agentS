import { randomBytes } from 'node:crypto';

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb, type Db } from '../../src/db/connection.js';
import { migrateToLatest, pendingMigrations } from '../../src/db/migrate.js';
import { PAGE_OWNED_TABLES } from '../../src/db/schema.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const TABLES = ['pages', ...PAGE_OWNED_TABLES, 'events'];

describe.skipIf(!hasTestDb())('migrations', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  // An empty schema next to the helper's migrated one: its migration table must not count here.
  const withEmptySchema = async (run: (db: Db, schema: string) => Promise<void>) => {
    const schema = `t_${randomBytes(4).toString('hex')}`;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    // The queue puts a worker's search_path in the URL; searchPath has to win over it.
    url.searchParams.set('options', `-c search_path=${testDb.schema}`);
    const db = createDb(url.toString(), { searchPath: schema, max: 2 });
    try {
      await db.schema.createSchema(schema).execute();
      await run(db, schema);
    } finally {
      await db.schema.dropSchema(schema).ifExists().cascade().execute();
      await db.destroy();
    }
  };

  const tablesIn = async (db: Db, schema: string) => {
    const { rows } = await sql<{ table_name: string }>`
      select table_name from information_schema.tables where table_schema = ${schema}
    `.execute(db);
    return rows.map((row) => row.table_name);
  };

  it('applies every migration once to an empty schema', async () => {
    await withEmptySchema(async (db, schema) => {
      const all = [
        '0001_init',
        '0002_ingest',
        '0003_pipeline',
        '0004_watchdog',
        '0005_analytics',
      ];
      expect(await pendingMigrations(db)).toEqual(all);
      expect(await migrateToLatest(db)).toEqual({ applied: all });
      expect(await tablesIn(db, schema)).toEqual(expect.arrayContaining(TABLES));
      expect(await migrateToLatest(db)).toEqual({ applied: [] });
      expect(await pendingMigrations(db)).toEqual([]);
    });
  });

  it('creates every table in the schema of the helper', async () => {
    expect(await tablesIn(testDb.db, testDb.schema)).toEqual(expect.arrayContaining(TABLES));
  });

  it('has a page_id on exactly the page-owned tables and events, nullable only on events', async () => {
    const { rows } = await sql<{ table_name: string; is_nullable: 'YES' | 'NO' }>`
      select table_name, is_nullable from information_schema.columns
      where table_schema = ${testDb.schema} and column_name = 'page_id'
    `.execute(testDb.db);

    expect(Object.fromEntries(rows.map((row) => [row.table_name, row.is_nullable]))).toEqual({
      ...Object.fromEntries(PAGE_OWNED_TABLES.map((table) => [table, 'NO'])),
      events: 'YES',
    });
  });

  it('rejects a source of an unknown page', async () => {
    const insert = testDb.db
      .insertInto('sources')
      .values({ page_id: 'no-such-page', kind: 'rss', url: 'https://example.com/feed' })
      .execute();

    await expect(insert).rejects.toMatchObject({ code: '23503' });
  });
});
