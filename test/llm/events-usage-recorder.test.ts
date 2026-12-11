import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asPageId, newRunId } from '../../src/core/ids.js';
import { listEvents, listGlobalEvents } from '../../src/db/repositories/events.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { EventsUsageRecorder } from '../../src/llm/events-usage-recorder.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const pageId = asPageId('page-one');
const runId = newRunId();
const usage = {
  inputTokens: 120,
  outputTokens: 45,
  cacheCreationInputTokens: 300,
  cacheReadInputTokens: 2048,
};

describe.skipIf(!hasTestDb())('EventsUsageRecorder', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  beforeAll(async () => {
    testDb = await withTestDb();
    await upsertPage(testDb.db, { id: pageId, fbPageId: null, name: 'One', niche: 'news' });
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('stores each usage as an llm.usage event of the page', async () => {
    const recorder = new EventsUsageRecorder(testDb.db);
    const call = {
      context: { pageId, runId, stage: 'write' },
      role: 'writer',
      model: 'claude-test',
      usage,
    };

    await recorder.record({ ...call, stopReason: 'tool_use', outcome: 'ok' });
    await recorder.record({
      ...call,
      stopReason: null,
      outcome: 'api_error',
      batchId: 'batch-1',
      customId: 'item-1',
    });

    const events = await listEvents(testDb.db, pageId, { type: 'llm.usage' });
    expect(events).toHaveLength(2);
    for (const event of events) {
      expect(event).toMatchObject({ page_id: pageId, run_id: runId, stage: 'write' });
    }
    const common = { role: 'writer', model: 'claude-test', ...usage };
    // Newest first.
    expect(events.map((event) => event.payload)).toEqual([
      {
        ...common,
        stopReason: null,
        outcome: 'api_error',
        batchId: 'batch-1',
        customId: 'item-1',
      },
      { ...common, stopReason: 'tool_use', outcome: 'ok' },
    ]);
  });

  it('stores a usage that belongs to no page', async () => {
    const recorder = new EventsUsageRecorder(testDb.db);

    await recorder.record({
      context: { pageId: null, runId, stage: 'analyse' },
      role: 'analyst',
      model: 'claude-test',
      usage,
      stopReason: 'tool_use',
      outcome: 'ok',
    });

    const events = await listGlobalEvents(testDb.db, { type: 'llm.usage' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      page_id: null,
      stage: 'analyse',
      payload: { role: 'analyst', outcome: 'ok', ...usage },
    });
  });
});
