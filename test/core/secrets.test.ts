import { describe, expect, it } from 'vitest';
import { readSecret, secretValues } from '../../src/core/secrets.js';

describe('readSecret', () => {
  it('returns the value of a set variable', () => {
    expect(readSecret('META_APP_SECRET', { META_APP_SECRET: 'fake-app-secret' })).toBe('fake-app-secret');
  });

  it('throws for an unset or empty variable, naming it', () => {
    expect(() => readSecret('ANTHROPIC_API_KEY', {})).toThrow(
      /^missing environment variable ANTHROPIC_API_KEY$/,
    );
    expect(() => readSecret('DATABASE_URL', { DATABASE_URL: '' })).toThrow(
      /^missing environment variable DATABASE_URL$/,
    );
  });
});

describe('secretValues', () => {
  it('keeps only secret variables with at least 8 characters', () => {
    const env = {
      ANTHROPIC_API_KEY: 'fake-key-123',
      META_APP_SECRET: 'short',
      META_SYSTEM_USER_TOKEN: '',
      HOME: '/home/someone-else',
    };

    expect(secretValues(env)).toEqual(['fake-key-123']);
  });

  it('includes the password of a postgres URL on its own, as written and decoded', () => {
    const url = 'postgres://app:fake%40pass-word@localhost:5432/agents';

    expect(secretValues({ DATABASE_URL: url })).toEqual([url, 'fake%40pass-word', 'fake@pass-word']);
  });

  it('keeps the URL but not a short password', () => {
    const url = 'postgresql://app:pg@localhost:5432/agents';

    expect(secretValues({ TEST_DATABASE_URL: url })).toEqual([url]);
  });
});
