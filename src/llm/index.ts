import type { AppConfig } from '../core/config/app-schema.js';
import type { Logger } from '../core/logger.js';
import { readSecret } from '../core/secrets.js';
import type { Db } from '../db/connection.js';
import { AnthropicBatchGateway } from './anthropic-batches.js';
import { createAnthropicClient } from './anthropic-client.js';
import { AnthropicGateway } from './anthropic.js';
import { EventsUsageRecorder } from './events-usage-recorder.js';
import type { LlmBatchGateway, LlmGateway } from './types.js';

export * from './errors.js';
export { FakeLlmGateway } from './fake.js';
export { modelForRole } from './models.js';
export type * from './types.js';

export function createLlmGateway(
  cfg: AppConfig,
  deps: { db: Db; env?: NodeJS.ProcessEnv; logger?: Logger },
): LlmGateway {
  if (cfg.llm.auth === 'claude-code') {
    throw new Error('llm.auth claude-code is not implemented yet (T-010, Q-003)');
  }
  return new AnthropicGateway({
    client: createAnthropicClient(readSecret('ANTHROPIC_API_KEY', deps.env)),
    llm: cfg.llm,
    recorder: new EventsUsageRecorder(deps.db),
    logger: deps.logger,
  });
}

export function createLlmBatchGateway(
  cfg: AppConfig,
  deps: { db: Db; env?: NodeJS.ProcessEnv; logger?: Logger },
): LlmBatchGateway {
  if (cfg.llm.auth === 'claude-code') {
    throw new Error('batches need llm.auth api-key');
  }
  return new AnthropicBatchGateway({
    client: createAnthropicClient(readSecret('ANTHROPIC_API_KEY', deps.env)),
    llm: cfg.llm,
    recorder: new EventsUsageRecorder(deps.db),
    logger: deps.logger,
  });
}
