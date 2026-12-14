import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import type { AppConfig } from '../core/config/app-schema.js';
import type { Logger } from '../core/logger.js';
import { LlmApiError } from './errors.js';
import { modelForRole } from './models.js';
import { interpretReply, outcomeOf } from './outcome.js';
import { toToolDefinition } from './structured.js';
import type { LlmGateway, LlmUsage, StructuredRequest, StructuredResult } from './types.js';
import { ZERO_USAGE, type UsageRecord, type UsageRecorder } from './usage.js';

export type ClaudeRunner = (
  args: string[],
  stdin: string,
  opts: { timeoutMs: number; env: NodeJS.ProcessEnv; cwd: string },
) => Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }>;

const DEFAULT_TIMEOUT_MS = 300_000;
const KILL_GRACE_MS = 5_000;
const STDERR_LIMIT = 2_000;

/** Replaces Claude Code's agent prompt; the real instructions travel on stdin. */
const SYSTEM_PROMPT =
  'Follow the instructions at the top of the input and answer with the requested structured output.';

/** Removed from the child so that it uses the subscription login. */
const API_CREDENTIALS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

const RETRYABLE_TEXT = /(usage|rate|session|weekly)[ _-]?limit|hit your .*limit|overload/i;

export const spawnClaude: ClaudeRunner = (args, stdin, { timeoutMs, env, cwd }) =>
  new Promise((resolve) => {
    const child = spawn('claude', args, { cwd, env, stdio: 'pipe' });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    let spawnError = '';
    let killTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    // A child that exits early closes the pipe; its exit code tells the story.
    child.stdin.on('error', () => {});
    child.on('error', (error) => {
      spawnError = error.message;
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({
        exitCode,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: spawnError || Buffer.concat(stderr).toString('utf8'),
        timedOut,
      });
    });
    child.stdin.end(stdin);
  });

/** The one place that turns a request into CLI input. Page content goes to stdin only. */
export function buildClaudeInvocation<T>(
  req: StructuredRequest<T>,
  llm: AppConfig['llm'],
): { args: string[]; stdin: string } {
  const { input_schema: schema } = toToolDefinition(req.schemaName, req.schema);
  delete schema['$schema'];
  const args = [
    '-p',
    '--output-format',
    'json',
    '--model',
    modelForRole(llm, req.role),
    '--tools',
    '',
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--no-session-persistence',
    '--system-prompt',
    SYSTEM_PROMPT,
    '--json-schema',
    JSON.stringify(schema),
  ];

  const instructions = [req.cachedPrefix, req.system].filter(Boolean).join('\n\n');
  const [first, ...rest] = req.messages;
  const conversation =
    first && rest.length === 0 && first.role === 'user'
      ? first.content
      : req.messages.map(({ role, content }) => `<${role}>${content}</${role}>`).join('\n');
  const stdin = instructions
    ? `<instructions>\n${instructions}\n</instructions>\n\n${conversation}`
    : conversation;

  return { args, stdin };
}

const tokens = z.number().nullish();

const resultSchema = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().nullish(),
  structured_output: z.unknown().optional(),
  stop_reason: z.string().nullish(),
  usage: z
    .object({
      input_tokens: tokens,
      output_tokens: tokens,
      cache_creation_input_tokens: tokens,
      cache_read_input_tokens: tokens,
    })
    .nullish(),
});

type CliResult = z.infer<typeof resultSchema>;

function parseResult(stdout: string): CliResult | null {
  try {
    const parsed = resultSchema.safeParse(JSON.parse(stdout));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function toUsage(usage: CliResult['usage']): LlmUsage {
  return {
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    cacheCreationInputTokens: usage?.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: usage?.cache_read_input_tokens ?? 0,
  };
}

let emptyDir: string | undefined;

/** Outside the repository, so the child loads no project instructions or hooks. */
function defaultCwd(): string {
  emptyDir ??= mkdtempSync(join(tmpdir(), 'agents-claude-'));
  return emptyDir;
}

/** Runs `claude -p` on the owner's subscription, one process per call. */
export class ClaudeCodeGateway implements LlmGateway {
  private readonly run: ClaudeRunner;
  private readonly llm: AppConfig['llm'];
  private readonly recorder: UsageRecorder;
  private readonly env: NodeJS.ProcessEnv;
  private readonly cwd: string | undefined;
  private readonly timeoutMs: number;
  private readonly logger: Logger | undefined;

  constructor(deps: {
    run: ClaudeRunner;
    llm: AppConfig['llm'];
    recorder: UsageRecorder;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    timeoutMs?: number;
    logger?: Logger;
  }) {
    this.run = deps.run;
    this.llm = deps.llm;
    this.recorder = deps.recorder;
    this.env = deps.env ?? process.env;
    this.cwd = deps.cwd;
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.logger = deps.logger;
  }

  async generate<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const invocation = buildClaudeInvocation(req, this.llm);
    const model = modelForRole(this.llm, req.role);

    let usage: LlmUsage = ZERO_USAGE;
    let stopReason: string | null = null;
    let outcome: UsageRecord['outcome'] = 'api_error';
    try {
      const reply = await this.send(invocation);
      const { result } = reply;
      usage = toUsage(result.usage);
      stopReason = result.stop_reason ?? null;

      const cutOff = stopReason === 'refusal' || stopReason === 'max_tokens';
      if (!cutOff && (result.is_error || result.subtype !== 'success')) {
        const text = `${result.subtype}: ${result.result ?? reply.stderr}`.slice(0, STDERR_LIMIT);
        throw new LlmApiError(`claude returned an error: ${text}`, {
          retryable: RETRYABLE_TEXT.test(text),
          usage,
        });
      }

      const value = interpretReply(
        {
          model,
          usage,
          // Older CLI output has no stop reason on success.
          stop_reason: stopReason ?? 'end_turn',
          content:
            result.structured_output === undefined
              ? []
              : [{ type: 'tool_use', name: req.schemaName, input: result.structured_output }],
        },
        req.schemaName,
        req.schema,
      );
      outcome = 'ok';
      return value;
    } catch (error) {
      outcome = outcomeOf(error);
      throw error;
    } finally {
      await this.recorder.record({
        context: req.context,
        role: req.role,
        model,
        usage,
        stopReason,
        outcome,
      });
    }
  }

  private async send(invocation: {
    args: string[];
    stdin: string;
  }): Promise<{ result: CliResult; stderr: string }> {
    const env = { ...this.env };
    for (const name of API_CREDENTIALS) delete env[name];

    let output: Awaited<ReturnType<ClaudeRunner>>;
    try {
      output = await this.run(invocation.args, invocation.stdin, {
        timeoutMs: this.timeoutMs,
        env,
        cwd: this.cwd ?? defaultCwd(),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new LlmApiError(`could not run claude: ${reason}`, { retryable: false, cause: error });
    }

    const stderr = output.stderr.slice(0, STDERR_LIMIT);
    if (stderr) this.logger?.debug({ stderr }, 'claude stderr');
    if (output.timedOut) {
      throw new LlmApiError(`claude timed out after ${this.timeoutMs} ms`, { retryable: true });
    }
    const result = parseResult(output.stdout);
    if (!result) {
      throw new LlmApiError(
        `claude gave no readable result (exit ${String(output.exitCode)}): ${stderr}`,
        { retryable: false },
      );
    }
    return { result, stderr };
  }
}
