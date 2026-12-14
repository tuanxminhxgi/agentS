import type { AppConfig } from '../core/config/app-schema.js';
import type { Logger } from '../core/logger.js';
import { readSecret } from '../core/secrets.js';
import type { Db } from '../db/connection.js';
import { AnthropicBatchGateway } from './anthropic-batches.js';
import { createAnthropicClient } from './anthropic-client.js';
import { AnthropicGateway } from './anthropic.js';
import { ClaudeCodeGateway, spawnClaude } from './claude-code.js';
import { EventsUsageRecorder } from './events-usage-recorder.js';
import { SequentialBatchGateway } from './sequential-batch.js';
import type { LlmBatchGateway, LlmGateway } from './types.js';

export { ClaudeCodeGateway } from './claude-code.js';
export * from './errors.js';
export { FakeLlmGateway } from './fake.js';
export { modelForRole } from './models.js';
export { SequentialBatchGateway } from './sequential-batch.js';
export type * from './types.js';

export function createLlmGateway(
  cfg: AppConfig,
  deps: { db: Db; env?: NodeJS.ProcessEnv; logger?: Logger },
): LlmGateway {
  if (cfg.llm.auth === 'claude-code') {
    return new ClaudeCodeGateway({
      run: spawnClaude,
      llm: cfg.llm,
      recorder: new EventsUsageRecorder(deps.db),
      env: deps.env ?? process.env,
      logger: deps.logger,
    });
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
    return new SequentialBatchGateway({
      gateway: createLlmGateway(cfg, deps),
      logger: deps.logger,
    });
  }
  return new AnthropicBatchGateway({
    client: createAnthropicClient(readSecret('ANTHROPIC_API_KEY', deps.env)),
    llm: cfg.llm,
    recorder: new EventsUsageRecorder(deps.db),
    logger: deps.logger,
  });
}
