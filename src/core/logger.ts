import { pino } from 'pino';
import type { PageId, RunId } from './ids.js';
import { secretValues } from './secrets.js';

export type Logger = pino.Logger;

export interface LogContext {
  pageId?: PageId | null;
  runId?: RunId;
  stage?: string;
}

const CENSOR = '[REDACTED]';
const MAX_DEPTH = 8;

// `*.token` does not match a top-level `token`, so each name is listed both ways.
const SECRET_KEYS = [
  'token',
  'apiKey',
  'api_key',
  'password',
  'secret',
  'authorization',
  'access_token',
];
const REDACT_PATHS = [...SECRET_KEYS, ...SECRET_KEYS.map((key) => `*.${key}`), 'headers.authorization'];

/** Longest first, so a whole URL is replaced before the password inside it. */
function secretsByLength(env: NodeJS.ProcessEnv): string[] {
  return secretValues(env).sort((a, b) => b.length - a.length);
}

function replaceAll(text: string, secrets: string[]): string {
  return secrets.reduce((result, secret) => result.replaceAll(secret, CENSOR), text);
}

/** Returns a scrubbed copy; the caller's objects are never changed. */
function scrub(value: unknown, secrets: string[], ancestors: Set<object>, depth: number): unknown {
  if (typeof value === 'string') return replaceAll(value, secrets);
  if (typeof value !== 'object' || value === null || depth >= MAX_DEPTH) return value;
  if (ancestors.has(value)) return '[Circular]';

  // An Error's message and stack are not enumerable, so serialize it before copying.
  if (value instanceof Error) {
    return scrubEntries(pino.stdSerializers.err(value), value, secrets, ancestors, depth);
  }
  if ('toJSON' in value && typeof value.toJSON === 'function') {
    const json = (value.toJSON as () => unknown).call(value);
    if (json !== value) return scrub(json, secrets, ancestors, depth + 1);
  }
  if (Array.isArray(value)) {
    ancestors.add(value);
    const copy = value.map((item) => scrub(item, secrets, ancestors, depth + 1));
    ancestors.delete(value);
    return copy;
  }
  return scrubEntries(value, value, secrets, ancestors, depth);
}

function scrubEntries(
  entries: object,
  source: object,
  secrets: string[],
  ancestors: Set<object>,
  depth: number,
): Record<string, unknown> {
  ancestors.add(source);
  const copy = Object.fromEntries(
    Object.entries(entries).map(([key, item]) => [key, scrub(item, secrets, ancestors, depth + 1)]),
  );
  ancestors.delete(source);
  return copy;
}

export function createLogger(
  opts: { level?: string; env?: NodeJS.ProcessEnv; destination?: pino.DestinationStream } = {},
): Logger {
  const env = opts.env ?? process.env;
  const options: pino.LoggerOptions = {
    level: opts.level ?? env.LOG_LEVEL ?? 'info',
    redact: { paths: REDACT_PATHS, censor: CENSOR },
    serializers: {
      // formatters.log has already turned Errors into plain objects; pino would relabel their type.
      err: (value: unknown) => (value instanceof Error ? pino.stdSerializers.err(value) : value),
    },
    formatters: {
      log: (object) => scrubEntries(object, object, secretsByLength(env), new Set(), 0),
    },
    hooks: {
      // formatters.log sees neither the message nor child bindings, so scrub the finished line too.
      // A secret appears there in its JSON-escaped form.
      streamWrite: (line) =>
        replaceAll(
          line,
          secretsByLength(env).map((secret) => JSON.stringify(secret).slice(1, -1)),
        ),
    },
  };
  return opts.destination ? pino(options, opts.destination) : pino(options);
}

export function withContext(logger: Logger, ctx: LogContext): Logger {
  const bindings: Record<string, string> = {};
  if (ctx.pageId) bindings.page_id = ctx.pageId;
  if (ctx.runId) bindings.run_id = ctx.runId;
  if (ctx.stage) bindings.stage = ctx.stage;
  return logger.child(bindings);
}
