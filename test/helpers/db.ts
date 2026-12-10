import { randomBytes } from 'node:crypto';

import { createDb, type Db } from '../../src/db/connection.js';
import { migrateToLatest } from '../../src/db/migrate.js';

export function hasTestDb(): boolean {
  return Boolean(process.env.TEST_DATABASE_URL);
}

/** A freshly migrated schema of its own, so that parallel test files do not see each other. */
export async function withTestDb(): Promise<{ db: Db; schema: string; drop(): Promise<void> }> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('missing environment variable TEST_DATABASE_URL');

  const schema = `t_${randomBytes(4).toString('hex')}`;
  const db = createDb(url, { searchPath: schema, max: 4 });
  const drop = async () => {
    try {
      await db.schema.dropSchema(schema).ifExists().cascade().execute();
    } finally {
      await db.destroy();
    }
  };

  try {
    await db.schema.createSchema(schema).execute();
    await migrateToLatest(db);
  } catch (error) {
    await drop();
    throw error;
  }
  return { db, schema, drop };
}
