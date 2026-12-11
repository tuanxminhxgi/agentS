import { createServer, type AddressInfo, type Socket } from 'node:net';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runDoctor } from '../../src/cli/commands/doctor.js';

const validDir = resolve(import.meta.dirname, '../fixtures/config/valid');

describe('doctor against a silent database server', () => {
  it('returns a database FAIL when the server accepts the connection but never answers', async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    let timer: NodeJS.Timeout | undefined;
    const run = runDoctor({
      configDir: validDir,
      env: { DATABASE_URL: `postgres://agents:pw@127.0.0.1:${port}/agents` },
    });

    try {
      const result = await Promise.race([
        run,
        new Promise<'hung'>((done) => {
          timer = setTimeout(() => done('hung'), 15_000);
        }),
      ]);

      expect(result).not.toBe('hung');
      expect(result).toContainEqual(expect.objectContaining({ name: 'database', status: 'fail' }));
    } finally {
      clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      server.close();
      await run;
    }
  }, 30_000);
});
