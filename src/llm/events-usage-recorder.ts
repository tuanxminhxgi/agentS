import type { Db } from '../db/connection.js';
import { appendEvent } from '../db/repositories/events.js';
import type { UsageRecord, UsageRecorder } from './usage.js';

/** Stores each call's token usage as an `llm.usage` event. */
export class EventsUsageRecorder implements UsageRecorder {
  constructor(private readonly db: Db) {}

  async record(u: UsageRecord): Promise<void> {
    const { context, role, model, usage, outcome, stopReason, batchId, customId } = u;
    await appendEvent(this.db, {
      pageId: context.pageId,
      runId: context.runId,
      type: 'llm.usage',
      stage: context.stage,
      // An absent batchId or customId is left out of the stored JSON.
      payload: { role, model, outcome, stopReason, ...usage, batchId, customId },
    });
  }
}
