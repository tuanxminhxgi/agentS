import type { AppConfig } from '../core/config/app-schema.js';
import type { LlmRole } from './types.js';

export function modelForRole(llm: AppConfig['llm'], role: LlmRole): string {
  return llm.models[role] ?? llm.defaultModel;
}
