// QA edge cases for T-004: the SQL against the context pack's table, failure paths, the entry point.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb, type Db } from '../../src/db/connection.js';
import { migrateToLatest, MIGRATIONS_DIR, pendingMigrations } from '../../src/db/migrate.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

// "type [null] [=default|identity]" per column, copied from the context pack.
const ID = 'int8 identity';
const NOW = 'timestamptz =now()';
const COLUMNS: Record<string, Record<string, string>> = {
  pages: {
    id: 'text',
    fb_page_id: 'text null',
    name: 'text',
    niche: 'text',
    created_at: NOW,
    updated_at: NOW,
  },
  page_state: { page_id: 'text', paused: 'bool =false', reason: 'text null', updated_at: NOW },
  sources: {
    id: ID,
    page_id: 'text',
    kind: 'text',
    url: 'text',
    settings: "jsonb ='{}'::jsonb",
    enabled: 'bool =true',
    created_at: NOW,
    etag: 'text null',
    last_modified: 'text null',
    last_fetched_at: 'timestamptz null',
    last_status: 'text null',
    last_error: 'text null',
  },
  articles: {
    id: ID,
    page_id: 'text',
    source_id: 'int8 null',
    url: 'text',
    canonical_url: 'text',
    url_hash: 'text',
    title: 'text',
    author: 'text null',
    published_at: 'timestamptz null',
    date_unknown: 'bool =false',
    language: 'text null',
    body: 'text',
    fingerprint: 'text null',
    triage: 'jsonb null',
    fetched_at: NOW,
    origin: "text ='run'::text",
    triage_status: "text ='pending'::text",
    triaged_at: 'timestamptz null',
    relevance: 'int2 null',
    timeliness: 'text null',
  },
  ingest_seen: {
    id: ID,
    page_id: 'text',
    url_hash: 'text',
    url: 'text',
    outcome: 'text',
    reason: 'text null',
    article_id: 'int8 null',
    created_at: NOW,
  },
  briefs: {
    id: ID,
    page_id: 'text',
    article_ids: '_int8',
    slot_at: 'timestamptz null',
    content: 'jsonb',
    status: 'text',
    created_at: NOW,
    slot_key: 'text null',
    attributes: "jsonb ='{}'::jsonb",
    dropped_reason: 'text null',
    updated_at: NOW,
  },
  drafts: {
    id: ID,
    page_id: 'text',
    brief_id: 'int8',
    version: 'int4',
    text: 'text',
    image_path: 'text null',
    status: 'text',
    created_at: NOW,
    caption: 'text null',
    hashtags: "_text ='{}'::text[]",
    guard: 'jsonb null',
    image: 'jsonb null',
    prompt_version: 'text null',
    model: 'text null',
    fingerprint: 'text null',
    updated_at: NOW,
  },
  reviews: {
    id: ID,
    page_id: 'text',
    draft_id: 'int8',
    score: 'numeric(4,2)',
    issues: "jsonb ='[]'::jsonb",
    model: 'text',
    created_at: NOW,
    prompt_version: 'text null',
    passed: 'bool =false',
  },
  posts: {
    id: ID,
    page_id: 'text',
    draft_id: 'int8 null',
    idempotency_key: 'text',
    fb_post_id: 'text null',
    scheduled_at: 'timestamptz null',
    status: 'text',
    permalink: 'text null',
    created_at: NOW,
    updated_at: NOW,
  },
  post_metrics: {
    id: ID,
    page_id: 'text',
    post_id: 'int8',
    window: 'text',
    metrics: 'jsonb',
    collected_at: NOW,
  },
  comment_moderation: {
    id: ID,
    page_id: 'text',
    post_id: 'int8 null',
    fb_post_id: 'text',
    fb_comment_id: 'text',
    message: 'text',
    category: 'text',
    sentiment: 'text',
    action: "text ='none'::text",
    hide_attempts: 'int4 =0',
    last_error: 'text null',
    model: 'text',
    prompt_version: 'text',
    comment_created_at: 'timestamptz',
    classified_at: NOW,
    hidden_at: 'timestamptz null',
    updated_at: NOW,
  },
  audit_scores: {
    id: ID,
    page_id: 'text',
    post_id: 'int8',
    score: 'int2',
    note: 'text null',
    created_at: NOW,
    updated_at: NOW,
  },
  page_snapshots: {
    id: ID,
    page_id: 'text',
    snapshot_date: 'date',
    metrics: 'jsonb',
    unsupported: "_text ='{}'::text[]",
    collected_at: NOW,
  },
  playbooks: {
    id: ID,
    page_id: 'text',
    version: 'int4',
    content: 'jsonb',
    model: 'text',
    prompt_version: 'text',
    run_id: 'text null',
    based_on: "jsonb ='{}'::jsonb",
    created_at: NOW,
  },
  events: {
    id: ID,
    page_id: 'text null',
    run_id: 'text null',
    type: 'text',
    stage: 'text null',
    payload: "jsonb ='{}'::jsonb",
    created_at: NOW,
  },
};

const newSchemaName = () => `t_${randomBytes(4).toString('hex')}`;

const urlFor = (schema: string) => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return url.toString();
};

const withEmptySchema = async (run: (db: Db, schema: string) => Promise<void>) => {
  const schema = newSchemaName();
  const db = createDb(process.env.TEST_DATABASE_URL!, { searchPath: schema, max: 4 });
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
    select table_name from information_schema.tables
    where table_schema = ${schema} and table_name not like 'kysely%'
  `.execute(db);
  return rows.map((row) => row.table_name).sort();
};

const runEntryPoint = (databaseUrl: string | undefined) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.DATABASE_URL;
    if (databaseUrl !== undefined) env.DATABASE_URL = databaseUrl;
    execFile(
      process.execPath,
      ['--import', 'tsx', 'src/db/migrate.ts'],
      { cwd: ROOT, env, timeout: 30_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        done({ code, stdout: stdout.trim(), stderr: stderr.trim() });
      },
    );
  });

describe('migrate module without a database', () => {
  it('exports the absolute migrations directory', () => {
    expect(isAbsolute(MIGRATIONS_DIR)).toBe(true);
    expect(MIGRATIONS_DIR).toBe(join(ROOT, 'src/db/migrations'));
  });

  it('entry point exits 1 naming DATABASE_URL when it is unset or empty', async () => {
    for (const value of [undefined, '']) {
      const result = await runEntryPoint(value);
      expect(result.code).toBe(1);
      expect(result.stderr).toBe('missing environment variable DATABASE_URL');
    }
  });

  it('entry point exits 1 when the server is unreachable', async () => {
    const result = await runEntryPoint('postgres://nobody:nothing@127.0.0.1:1/none');
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toBe('');
  });
});

describe.skipIf(!hasTestDb())('migrations against the context pack', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('has exactly the listed tables, columns, types, nullability and defaults', async () => {
    const { rows } = await sql<{
      table_name: string;
      column_name: string;
      udt_name: string;
      is_nullable: 'YES' | 'NO';
      column_default: string | null;
      identity_generation: string | null;
      numeric_precision: number | null;
      numeric_scale: number | null;
    }>`
      select table_name, column_name, udt_name, is_nullable, column_default,
             identity_generation, numeric_precision, numeric_scale
      from information_schema.columns
      where table_schema = ${testDb.schema} and table_name not like 'kysely%'
    `.execute(testDb.db);

    const actual: Record<string, Record<string, string>> = {};
    for (const row of rows) {
      let spec = row.udt_name;
      if (spec === 'numeric') spec += `(${row.numeric_precision},${row.numeric_scale})`;
      if (row.is_nullable === 'YES') spec += ' null';
      if (row.column_default !== null) spec += ` =${row.column_default}`;
      if (row.identity_generation === 'ALWAYS') spec += ' identity';
      (actual[row.table_name] ??= {})[row.column_name] = spec;
    }
    expect(actual).toEqual(COLUMNS);
  });

  it('has the listed primary, unique and foreign keys and checks', async () => {
    const { rows } = await sql<{ def: string }>`
      select r.relname || ': ' || pg_get_constraintdef(c.oid) as def
      from pg_constraint c
      join pg_class r on r.oid = c.conrelid
      join pg_namespace n on n.oid = r.relnamespace
      where n.nspname = ${testDb.schema} and r.relname not like 'kysely%'
        and c.contype in ('p', 'u', 'f', 'c')
    `.execute(testDb.db);

    const pageFk = (table: string) => `${table}: FOREIGN KEY (page_id) REFERENCES pages(id)`;
    const owned = Object.keys(COLUMNS).filter((table) => table !== 'pages');
    expect(rows.map((row) => row.def).sort()).toEqual(
      [
        ...Object.keys(COLUMNS)
          .filter((table) => table !== 'page_state')
          .map((table) => `${table}: PRIMARY KEY (id)`),
        'page_state: PRIMARY KEY (page_id)',
        ...owned.map(pageFk),
        'pages: UNIQUE (fb_page_id)',
        'sources: UNIQUE (page_id, url)',
        'articles: UNIQUE (page_id, url_hash)',
        'posts: UNIQUE (idempotency_key)',
        'post_metrics: UNIQUE (post_id, "window")',
        'articles: FOREIGN KEY (source_id) REFERENCES sources(id)',
        'drafts: FOREIGN KEY (brief_id) REFERENCES briefs(id)',
        'reviews: FOREIGN KEY (draft_id) REFERENCES drafts(id)',
        'posts: FOREIGN KEY (draft_id) REFERENCES drafts(id)',
        'post_metrics: FOREIGN KEY (post_id) REFERENCES posts(id)',
        "sources: CHECK ((kind = ANY (ARRAY['rss'::text, 'sitemap'::text, 'html'::text])))",
        'ingest_seen: UNIQUE (page_id, url_hash)',
        'ingest_seen: FOREIGN KEY (article_id) REFERENCES articles(id)',
        "articles: CHECK ((origin = ANY (ARRAY['run'::text, 'backfill'::text])))",
        "articles: CHECK ((triage_status = ANY (ARRAY['pending'::text, 'done'::text, 'failed'::text])))",
        'articles: CHECK (((relevance >= 0) AND (relevance <= 10)))',
        "articles: CHECK ((timeliness = ANY (ARRAY['timely'::text, 'evergreen'::text])))",
        "ingest_seen: CHECK ((outcome = ANY (ARRAY['inserted'::text, 'duplicate'::text, 'skipped'::text])))",
        'briefs: UNIQUE (page_id, slot_key)',
        'drafts: UNIQUE (brief_id, version)',
        "briefs: CHECK ((status = ANY (ARRAY['briefed'::text, 'accepted'::text, 'awaiting-approval'::text, 'scheduled'::text, 'dropped'::text, 'no-article'::text])))",
        "drafts: CHECK ((status = ANY (ARRAY['pending-review'::text, 'guard-failed'::text, 'rejected'::text, 'accepted'::text])))",
        'comment_moderation: UNIQUE (page_id, fb_comment_id)',
        'comment_moderation: FOREIGN KEY (post_id) REFERENCES posts(id)',
        "comment_moderation: CHECK ((category = ANY (ARRAY['spam-scam'::text, 'abusive'::text, 'normal'::text])))",
        "comment_moderation: CHECK ((sentiment = ANY (ARRAY['negative'::text, 'neutral'::text, 'positive'::text])))",
        "comment_moderation: CHECK ((action = ANY (ARRAY['none'::text, 'pending-hide'::text, 'hidden'::text, 'hide-failed'::text])))",
        'audit_scores: UNIQUE (post_id)',
        'audit_scores: FOREIGN KEY (post_id) REFERENCES posts(id)',
        'audit_scores: CHECK (((score >= 1) AND (score <= 5)))',
        'page_snapshots: UNIQUE (page_id, snapshot_date)',
        'playbooks: UNIQUE (page_id, version)',
        'playbooks: CHECK ((version >= 1))',
      ].sort(),
    );
  });

  it('indexes page_id on every page-owned table, and the two event indexes', async () => {
    const { rows } = await sql<{ tablename: string; indexdef: string }>`
      select tablename, indexdef from pg_indexes where schemaname = ${testDb.schema}
    `.execute(testDb.db);
    const indexed = rows.map((row) => `${row.tablename} ${row.indexdef.split(' USING btree ')[1]}`);

    for (const table of ['sources', 'articles', 'briefs', 'drafts', 'reviews', 'posts']) {
      expect(indexed).toContain(`${table} (page_id)`);
    }
    expect(indexed).toContain('post_metrics (page_id)');
    expect(indexed).toContain('page_state (page_id)');
    expect(indexed).toContain('events (page_id, created_at)');
    expect(indexed).toContain('events (type, created_at)');
    expect(indexed).toContain('ingest_seen (page_id)');
    expect(indexed).toContain('articles (page_id, triage_status)');
    expect(indexed).toContain('articles (page_id, published_at)');
    expect(indexed).toContain('articles (page_id, fetched_at)');
    expect(indexed).toContain('comment_moderation (page_id, classified_at)');
    expect(indexed).toContain('audit_scores (page_id)');
  });

  it('round-trips a row of every table through the Database types', async () => {
    const { db } = testDb;
    await db.insertInto('pages').values({ id: 'p', name: 'P', niche: 'n' }).execute();
    await db.insertInto('page_state').values({ page_id: 'p' }).execute();
    const source = await db
      .insertInto('sources')
      .values({ page_id: 'p', kind: 'html', url: 'u' })
      .returningAll()
      .executeTakeFirstOrThrow();
    const article = await db
      .insertInto('articles')
      .values({
        page_id: 'p',
        source_id: source.id,
        url: 'u',
        canonical_url: 'u',
        url_hash: 'h',
        title: 't',
        body: 'b',
        triage: JSON.stringify(['a']),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    const brief = await db
      .insertInto('briefs')
      .values({ page_id: 'p', article_ids: [article.id], content: '[1]', status: 'briefed' })
      .returningAll()
      .executeTakeFirstOrThrow();
    const draft = await db
      .insertInto('drafts')
      .values({ page_id: 'p', brief_id: brief.id, version: 1, text: 't', status: 'pending-review' })
      .returningAll()
      .executeTakeFirstOrThrow();
    const review = await db
      .insertInto('reviews')
      .values({ page_id: 'p', draft_id: draft.id, score: 9.5, model: 'm' })
      .returningAll()
      .executeTakeFirstOrThrow();
    const post = await db
      .insertInto('posts')
      .values({ page_id: 'p', draft_id: draft.id, idempotency_key: 'k', status: 's' })
      .returningAll()
      .executeTakeFirstOrThrow();
    const metric = await db
      .insertInto('post_metrics')
      .values({ page_id: 'p', post_id: post.id, window: '24h', metrics: '{}' })
      .returningAll()
      .executeTakeFirstOrThrow();
    const event = await db
      .insertInto('events')
      .values({ type: 'run' })
      .returningAll()
      .executeTakeFirstOrThrow();

    expect(typeof source.id).toBe('string');
    expect(source.settings).toEqual({});
    expect(article.triage).toEqual(['a']);
    expect(article.date_unknown).toBe(false);
    expect(brief.article_ids).toEqual([article.id]);
    expect(brief.content).toEqual([1]);
    expect(review.score).toBe('9.50');
    expect(review.issues).toEqual([]);
    expect(post.created_at).toBeInstanceOf(Date);
    expect(metric.window).toBe('24h');
    expect(event.page_id).toBeNull();
    expect(event.payload).toEqual({});
  });

  it('rolls a failing migration back and names it in the error', async () => {
    await withEmptySchema(async (db, schema) => {
      // `events` is the last table of the file, so everything before it has run when it fails.
      await sql`create table events (x int)`.execute(db);

      await expect(migrateToLatest(db)).rejects.toThrow(/0001_init.*already exists/);
      expect(await tablesIn(db, schema)).toEqual(['events']);
      expect(await pendingMigrations(db)).toEqual([
        '0001_init',
        '0002_ingest',
        '0003_pipeline',
        '0004_watchdog',
        '0005_analytics',
      ]);
    });
  });

  it('applies each migration once when two runners start together', async () => {
    await withEmptySchema(async (db) => {
      const results = await Promise.all([migrateToLatest(db), migrateToLatest(db)]);
      expect(results.flatMap((result) => result.applied)).toEqual([
        '0001_init',
        '0002_ingest',
        '0003_pipeline',
        '0004_watchdog',
        '0005_analytics',
      ]);
    });
  });

  it('gives each helper call its own t_<8 hex> schema and drop() removes it', async () => {
    const other = await withTestDb();
    expect(other.schema).toMatch(/^t_[0-9a-f]{8}$/);
    expect(other.schema).not.toBe(testDb.schema);
    await other.drop();
    expect(await tablesIn(testDb.db, other.schema)).toEqual([]);
  });

  it('entry point prints the applied names, then that nothing is pending', async () => {
    await withEmptySchema(async (db, schema) => {
      const first = await runEntryPoint(urlFor(schema));
      expect(first).toMatchObject({
        code: 0,
        stdout: 'applied: 0001_init, 0002_ingest, 0003_pipeline, 0004_watchdog, 0005_analytics',
      });
      const second = await runEntryPoint(urlFor(schema));
      expect(second).toMatchObject({ code: 0, stdout: 'no pending migrations' });
      expect(await tablesIn(db, schema)).toEqual(Object.keys(COLUMNS).sort());
    });
  });
});
