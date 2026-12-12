import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sql } from 'kysely';
import { type Migration, type MigrationProvider, Migrator } from 'kysely/migration';

import { createDb, type Db } from './connection.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));

const sqlFileProvider: MigrationProvider = {
  async getMigrations() {
    const migrations: Record<string, Migration> = {};
    const files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith('.sql')).sort();
    for (const file of files) {
      const text = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
      migrations[file.slice(0, -'.sql'.length)] = {
        async up(db) {
          await sql.raw(text).execute(db);
        },
      };
    }
    return migrations;
  },
};

// Kysely's Migrator checks for its own tables through `db.introspection`. The default Postgres introspector
// lists the tables of EVERY schema, and a schema another connection drops in the meantime fails that query
// (3F000). This view of the same connection lists only `current_schema()`, which is all the migrator needs.
function currentSchemaOnly(db: Db): Db {
  const introspection = {
    async getSchemas() {
      const { rows } = await sql<{ name: string }>`
        select nspname as name from pg_catalog.pg_namespace where nspname = current_schema()`.execute(db);
      return rows;
    },
    async getTables() {
      const { rows } = await sql<{ name: string; schema: string; relkind: string }>`
        select c.relname as name, n.nspname as schema, c.relkind
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = current_schema() and c.relkind in ('r', 'p', 'v', 'm')`.execute(db);
      return rows.map((row) => ({
        name: row.name,
        schema: row.schema,
        isView: row.relkind === 'v' || row.relkind === 'm',
        columns: [],
      }));
    },
  };
  return new Proxy(db, {
    get(target, property) {
      if (property === 'introspection') return introspection;
      const value: unknown = Reflect.get(target, property, target);
      // Kysely methods read private fields, so they must run with the real instance as `this`.
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

// Without an explicit schema, Kysely takes a `kysely_migration` table from ANY schema for its own.
async function createMigrator(db: Db): Promise<Migrator> {
  const { rows } = await sql<{ schema: string | null }>`select current_schema() as schema`.execute(
    db,
  );
  const schema = rows[0]?.schema;
  if (!schema) throw new Error('no current schema: check the connection search_path');
  return new Migrator({
    db: currentSchemaOnly(db),
    provider: sqlFileProvider,
    migrationTableSchema: schema,
  });
}

export async function migrateToLatest(db: Db): Promise<{ applied: string[] }> {
  const migrator = await createMigrator(db);
  const { error, results = [] } = await migrator.migrateToLatest();
  if (error) {
    const failed = results.find((result) => result.status === 'Error');
    const name = failed ? ` ${failed.migrationName}` : '';
    const reason = error instanceof Error ? error.message : JSON.stringify(error);
    throw new Error(`migration${name} failed: ${reason}`, { cause: error });
  }
  return { applied: results.map((result) => result.migrationName) };
}

export async function pendingMigrations(db: Db): Promise<string[]> {
  const migrator = await createMigrator(db);
  const migrations = await migrator.getMigrations();
  return migrations.filter((migration) => !migration.executedAt).map((migration) => migration.name);
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('missing environment variable DATABASE_URL');

  const db = createDb(url);
  try {
    const { applied } = await migrateToLatest(db);
    console.log(applied.length > 0 ? `applied: ${applied.join(', ')}` : 'no pending migrations');
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message || error.name : error);
    process.exitCode = 1;
  });
}
