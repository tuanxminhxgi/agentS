import { afterEach, describe, expect, it } from 'vitest';

import { commands, type CliIo } from '../../src/cli/commands/index.js';
import { main } from '../../src/cli/main.js';

function fakeIo(env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env,
    cwd: process.cwd(),
  };
  return { io, out, err };
}

afterEach(() => {
  delete commands.fake;
});

const registerFake = (run: () => Promise<number>) => {
  commands.fake = { summary: 'a fake command', run };
};

describe('main', () => {
  it.each([[[]], [['help']]])('lists the registered commands for %j', async (argv) => {
    registerFake(() => Promise.resolve(0));
    const { io, out } = fakeIo();

    expect(await main(argv, io)).toBe(0);
    expect(out.join('\n')).toContain('fake  a fake command');
  });

  it('returns the exit code of the command', async () => {
    registerFake(() => Promise.resolve(3));

    expect(await main(['fake'], fakeIo().io)).toBe(3);
  });

  it.each(['nope', 'toString'])('returns 2 for the unknown command %s', async (name) => {
    registerFake(() => Promise.resolve(0));
    const { io, out, err } = fakeIo();

    expect(await main([name], io)).toBe(2);
    expect(err[0]).toBe(`unknown command: ${name}`);
    expect(err.join('\n')).toContain('fake  a fake command');
    expect(out).toEqual([]);
  });

  it('returns 1 and prints only the message when a command throws', async () => {
    registerFake(() => Promise.reject(new Error('boom')));
    const { io, err } = fakeIo();

    expect(await main(['fake'], io)).toBe(1);
    expect(err).toEqual(['boom']);
  });

  it('prints the stack when DEBUG=1', async () => {
    registerFake(() => Promise.reject(new Error('boom')));
    const { io, err } = fakeIo({ DEBUG: '1' });

    expect(await main(['fake'], io)).toBe(1);
    expect(err.join('\n')).toMatch(/Error: boom\n\s+at /);
  });
});
