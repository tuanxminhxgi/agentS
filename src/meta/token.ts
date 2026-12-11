// Access tokens as values that cannot be printed by accident, and the proof Meta asks for with them.
import { createHmac } from 'node:crypto';
import { inspect } from 'node:util';

export class AccessToken {
  readonly #value: string;
  readonly label: string;

  constructor(value: string, label: string) {
    if (value === '') throw new TypeError(`empty access token: ${label}`);
    this.#value = value;
    this.label = label;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return `[REDACTED token ${this.label}]`;
  }

  toJSON(): string {
    return this.toString();
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

export interface PageTokenProvider {
  tokenFor(fbPageId: string): Promise<AccessToken>;
}

/** `appsecret_proof`: HMAC-SHA256 of the token with the app secret as key, lowercase hex. */
export function appSecretProof(token: AccessToken, appSecret: string): string {
  return createHmac('sha256', appSecret).update(token.reveal()).digest('hex');
}
