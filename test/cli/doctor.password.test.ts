import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runDoctor } from '../../src/cli/commands/doctor.js';
import { createDb } from '../../src/db/connection.js';

const validDir = resolve(import.meta.dirname, '../fixtures/config/valid');

describe('doctor password redaction', () => {
  // An unencoded "/" in the password makes the URL parser read the user as the host.
  it('never puts the password in a check detail, even with an unencoded "/"', async () => {
    const checks = await runDoctor({
      configDir: validDir,
      env: { DATABASE_URL: 'postgres://agents:/hunter2secret@127.0.0.1:1/agents' },
      // Connect to a closed local port instead, so the test does no DNS lookup.
      createDb: () => createDb('postgres://agents@127.0.0.1:1/agents'),
    });

    expect(checks[1]?.status).toBe('fail');
    expect(JSON.stringify(checks)).not.toContain('hunter2secret');
  });
});
