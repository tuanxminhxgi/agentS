import { describe, expect, it } from 'vitest';
import { asPageId, newRunId } from '../../src/core/ids.js';
import { createLogger, withContext } from '../../src/core/logger.js';

const API_KEY = 'fake-anthropic-key-0001';
const DB_PASSWORD = 'fake"db\\password';
const env = {
  ANTHROPIC_API_KEY: API_KEY,
  DATABASE_URL: `postgres://app:${DB_PASSWORD}@localhost:5432/agents`,
};

function capture(level?: string, loggerEnv: NodeJS.ProcessEnv = env) {
  const raw: string[] = [];
  const logger = createLogger({
    env: loggerEnv,
    destination: { write: (line: string) => void raw.push(line) },
    ...(level ? { level } : {}),
  });
  const lines = () => raw.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, raw, lines };
}

describe('createLogger', () => {
  it('writes the context fields that are set', () => {
    const { logger, lines } = capture();
    const runId = newRunId();

    withContext(logger, { pageId: asPageId('tin-nong'), runId, stage: 'ingest' }).info('full');
    withContext(logger, { pageId: null, stage: 'plan' }).info('partial');

    const [full, partial] = lines();
    expect(full).toMatchObject({ page_id: 'tin-nong', run_id: runId, stage: 'ingest', msg: 'full' });
    expect(partial).toMatchObject({ stage: 'plan', msg: 'partial' });
    expect(partial).not.toHaveProperty('page_id');
    expect(partial).not.toHaveProperty('run_id');
  });

  it('takes the level from the option, then LOG_LEVEL, then info', () => {
    expect(capture().logger.level).toBe('info');
    expect(capture(undefined, { LOG_LEVEL: 'warn' }).logger.level).toBe('warn');
    expect(capture('debug', { LOG_LEVEL: 'warn' }).logger.level).toBe('debug');
  });

  it('redacts secret-named fields, at the top level and one level down', () => {
    const { logger, lines } = capture();

    logger.info({
      token: 'a',
      apiKey: 'b',
      authorization: 'c',
      access_token: 'd',
      headers: { authorization: 'e' },
      meta: { token: 'f', api_key: 'g', password: 'h', secret: 'i' },
    });

    expect(lines()[0]).toMatchObject({
      token: '[REDACTED]',
      apiKey: '[REDACTED]',
      authorization: '[REDACTED]',
      access_token: '[REDACTED]',
      headers: { authorization: '[REDACTED]' },
      meta: { token: '[REDACTED]', api_key: '[REDACTED]', password: '[REDACTED]', secret: '[REDACTED]' },
    });
  });

  it('redacts secret values in the message and in nested objects', () => {
    const { logger, lines } = capture();
    const input = { request: { urls: [`https://example.test/?key=${API_KEY}`] } };

    logger.info(input, `calling with ${API_KEY}`);
    logger.info('formatted %s', API_KEY);

    expect(lines()[0]).toMatchObject({
      request: { urls: ['https://example.test/?key=[REDACTED]'] },
      msg: 'calling with [REDACTED]',
    });
    expect(lines()[1]).toMatchObject({ msg: 'formatted [REDACTED]' });
    expect(input.request.urls[0]).toContain(API_KEY);
  });

  it('redacts secret values in errors and keeps the error type and stack', () => {
    const { logger, raw, lines } = capture();

    logger.error(new TypeError(`bad key ${API_KEY}`));
    logger.error({ err: new Error('request failed', { cause: new Error(API_KEY) }) }, 'failed');

    expect(raw.join('')).not.toContain(API_KEY);
    expect(lines()[0]).toMatchObject({
      msg: 'bad key [REDACTED]',
      err: { type: 'TypeError', message: 'bad key [REDACTED]' },
    });
    expect(lines()[0]).toHaveProperty('err.stack', expect.stringContaining('bad key [REDACTED]'));
    expect(lines()[1]).toHaveProperty('err.message', 'request failed: [REDACTED]');
  });

  it('redacts secret values in child bindings, including ones that JSON escapes', () => {
    const { logger, lines } = capture();

    logger.child({ source: API_KEY }).info(`login ${DB_PASSWORD}`);

    expect(lines()[0]).toMatchObject({ source: '[REDACTED]', msg: 'login [REDACTED]' });
  });

  it('survives cycles and very deep objects without leaking', () => {
    const { logger, raw, lines } = capture();
    const cyclic: Record<string, unknown> = { key: API_KEY };
    cyclic.self = cyclic;
    let deep: Record<string, unknown> = { key: API_KEY };
    for (let i = 0; i < 12; i++) deep = { deep };

    logger.info({ cyclic, deep });

    expect(raw.join('')).not.toContain(API_KEY);
    expect(lines()[0]).toHaveProperty('cyclic', { key: '[REDACTED]', self: '[Circular]' });
  });
});
