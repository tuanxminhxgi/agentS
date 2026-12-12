import { randomBytes } from 'node:crypto';

import { afterAll, describe, expect, it } from 'vitest';

import { createDb } from '../../src/db/connection.js';
import { pendingMigrations } from '../../src/db/migrate.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

// The apply path (a fresh schema with every migration pending) runs inside a transaction.
// It must also survive other connections that create and drop unrelated schemas at the same time.
describe.skipIf(!hasTestDb())('migrating fresh schemas next to schemas that are dropped meanwhile', () => {
  const created: Array<Awaited<ReturnType<typeof withTestDb>>> = [];

  afterAll(async () => {
    await Promise.all(created.map((entry) => entry.drop()));
  });

  it('withTestDb (migrateToLatest on an empty schema) does not fail while other schemas come and go', async () => {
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
      for (let i = 0; i < 25; i += 1) {
        try {
          const entry = await withTestDb();
          created.push(entry);
          expect(await pendingMigrations(entry.db)).toEqual([]);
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
  }, 120_000);
});
