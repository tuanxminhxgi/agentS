import { createHmac } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';

import { AccessToken, appSecretProof } from '../../src/meta/token.js';

const VALUE = 'EAAB-FAKE-PAGE-TOKEN-000001';

describe('AccessToken', () => {
  it('reveals the value only on request', () => {
    const token = new AccessToken(VALUE, 'page-1');
    expect(token.reveal()).toBe(VALUE);
    expect(token.label).toBe('page-1');
  });

  it('never prints the value', () => {
    const token = new AccessToken(VALUE, 'page-1');
    const printed = [
      String(token),
      `${token.toString()}`,
      JSON.stringify({ token }),
      inspect(token),
      inspect({ nested: [token] }, { showHidden: true, depth: 10 }),
    ];
    for (const text of printed) {
      expect(text).toContain('[REDACTED token page-1]');
      expect(text).not.toContain(VALUE);
    }
  });

  it('rejects an empty value', () => {
    expect(() => new AccessToken('', 'page-1')).toThrow(
      new TypeError('empty access token: page-1'),
    );
  });
});

describe('appSecretProof', () => {
  it('is the HMAC-SHA256 hex of the token keyed with the app secret', () => {
    const expected = createHmac('sha256', 'secret').update('tok').digest('hex');
    expect(appSecretProof(new AccessToken('tok', 'test'), 'secret')).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });
});
