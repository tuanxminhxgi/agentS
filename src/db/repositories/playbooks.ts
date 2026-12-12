// Versioned playbooks, numbered per page. A version is immutable: nothing here updates or deletes.
import { type Selectable, sql } from 'kysely';

import type { PageId } from '../../core/ids.js';
import type { Db } from '../connection.js';
import type { PlaybooksTable } from '../schema.js';
import { selectForPage } from './scope.js';

export interface PlaybookRow {
  id: string;
  pageId: PageId;
  version: number;
  content: Record<string, unknown>;
  model: string;
  promptVersion: string;
  runId: string | null;
  basedOn: Record<string, unknown>;
  createdAt: Date;
}

function toRow(pageId: PageId, row: Selectable<PlaybooksTable>): PlaybookRow {
  return {
    id: row.id,
    pageId,
    version: row.version,
    content: row.content as Record<string, unknown>,
    model: row.model,
    promptVersion: row.prompt_version,
    runId: row.run_id,
    basedOn: row.based_on as Record<string, unknown>,
    createdAt: row.created_at,
  };
}

const UNIQUE_VIOLATION = '23505';

/**
 * Stores the page's next version. The insert numbers itself; when a concurrent insert took that
 * number first, it is tried once more.
 */
export async function insertPlaybookVersion(
  db: Db,
  pageId: PageId,
  p: {
    content: Record<string, unknown>;
    model: string;
    promptVersion: string;
    runId: string | null;
    basedOn: Record<string, unknown>;
  },
): Promise<PlaybookRow> {
  const insert = () =>
    db
      .insertInto('playbooks')
      .values({
        page_id: pageId,
        version: selectForPage(db, 'playbooks', pageId).select(
          sql<number>`coalesce(max(version), 0) + 1`.as('next'),
        ),
        content: JSON.stringify(p.content),
        model: p.model,
        prompt_version: p.promptVersion,
        run_id: p.runId,
        based_on: JSON.stringify(p.basedOn),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

  const row = await insert().catch((error: unknown) => {
    if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
    return insert();
  });
  return toRow(pageId, row);
}

export async function latestPlaybook(db: Db, pageId: PageId): Promise<PlaybookRow | undefined> {
  const [latest] = await listPlaybookVersions(db, pageId, { limit: 1 });
  return latest;
}

export async function getPlaybookVersion(
  db: Db,
  pageId: PageId,
  version: number,
): Promise<PlaybookRow | undefined> {
  const row = await selectForPage(db, 'playbooks', pageId)
    .selectAll()
    .where('version', '=', version)
    .executeTakeFirst();
  return row && toRow(pageId, row);
}

/** Newest version first. */
export async function listPlaybookVersions(
  db: Db,
  pageId: PageId,
  opts: { limit?: number } = {},
): Promise<PlaybookRow[]> {
  const rows = await selectForPage(db, 'playbooks', pageId)
    .selectAll()
    .orderBy('version', 'desc')
    .limit(opts.limit ?? 10)
    .execute();
  return rows.map((row) => toRow(pageId, row));
}
