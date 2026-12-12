import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb } from '../../src/db/connection.js';
import { migrateToLatest, pendingMigrations } from '../../src/db/migrate.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

// Test files run in parallel workers and each creates and drops its own schema in the same database.
// The migrator must keep working while another connection creates and drops unrelated schemas.
describe.skipIf(!hasTestDb())('migrator next to schemas that are dropped meanwhile', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('pendingMigrations and migrateToLatest do not fail while other schemas come and go', async () => {
    const churn = createDb(process.env.TEST_DATABASE_URL!, { max: 4 });
    let running = true;
    const churner = async () => {
      while (running) {
        const schema = `t_${randomBytes(4).toString('hex')}`;
        await churn.schema.createSchema(schema).execute();
        await churn.schema.createTable(`${schema}.probe`).addColumn('id', 'integer').execute();
        await churn.schema.dropSchema(schema).ifExists().cascade().execute();
      }
    };
    const churners = [churner(), churner(), churner()];

    const failures: string[] = [];
    try {
      for (let i = 0; i < 300; i += 1) {
        try {
          expect(await pendingMigrations(testDb.db)).toEqual([]);
          expect(await migrateToLatest(testDb.db)).toEqual({ applied: [] });
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
          break;
        }
      }
    } finally {
      running = false;
      await Promise.all(churners);
      await churn.destroy();
    }

    expect(failures).toEqual([]);
  }, 60_000);
});
