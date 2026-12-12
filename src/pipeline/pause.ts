// The global kill switch; the per-page one is `page_state.paused`.
import type { AppConfig } from '../core/config/app-schema.js';

/** `AGENTS_PAUSE=1` works without editing a file during an incident. */
export function isGloballyPaused(
  app: AppConfig,
  env: NodeJS.ProcessEnv,
): { paused: boolean; reason: string | null } {
  if (app.pipeline.paused) return { paused: true, reason: 'pipeline.paused' };
  if (env.AGENTS_PAUSE === '1') return { paused: true, reason: 'AGENTS_PAUSE' };
  return { paused: false, reason: null };
}
