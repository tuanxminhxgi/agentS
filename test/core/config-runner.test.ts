import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/core/config/index.js';

const repoPath = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

const DEFAULTS = {
  concurrency: 4,
  lockFile: null,
  schedule: { times: ['05:30'], unitName: 'agents-daily' },
};

describe('runner config', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'config-runner-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  // JSON is valid YAML.
  async function load(app: object) {
    await writeFile(join(dir, 'app.yaml'), JSON.stringify(app));
    return (await loadConfig(dir)).app.runner;
  }

  it('fills every default when the block is omitted', async () => {
    await expect(load({})).resolves.toEqual(DEFAULTS);
  });

  it('keeps the other defaults of a partly written block', async () => {
    await expect(load({ runner: { schedule: { unitName: 'news-2' } } })).resolves.toEqual({
      ...DEFAULTS,
      schedule: { ...DEFAULTS.schedule, unitName: 'news-2' },
    });
  });

  it('accepts the bounds', async () => {
    const times = ['00:00', '05:30', '12:00', '18:45', '20:00', '23:59'];

    await expect(
      load({ runner: { concurrency: 16, lockFile: 'run/daily.lock', schedule: { times } } }),
    ).resolves.toEqual({
      concurrency: 16,
      lockFile: 'run/daily.lock',
      schedule: { ...DEFAULTS.schedule, times },
    });
    await expect(load({ runner: { concurrency: 1 } })).resolves.toMatchObject({ concurrency: 1 });
  });

  it.each([0, 17])('rejects concurrency %i', async (concurrency) => {
    await expect(load({ runner: { concurrency } })).rejects.toThrow('runner.concurrency');
  });

  it.each([[['5:30']], [['24:00']], [[]], [Array<string>(7).fill('05:30')]])(
    'rejects the times %j',
    async (times) => {
      await expect(load({ runner: { schedule: { times } } })).rejects.toThrow(
        'runner.schedule.times',
      );
    },
  );

  it('rejects a unit name with capitals and spaces', async () => {
    await expect(load({ runner: { schedule: { unitName: 'Agents Daily' } } })).rejects.toThrow(
      'runner.schedule.unitName',
    );
  });

  it('rejects an unknown key', async () => {
    await expect(load({ runner: { foo: 1 } })).rejects.toThrow(/runner - .*foo/);
  });

  it('is written out in config/app.yaml with the defaults', async () => {
    const { app } = await loadConfig(repoPath('config'));

    expect(app.runner).toEqual(DEFAULTS);
  });
});
