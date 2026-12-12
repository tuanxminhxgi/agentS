// QA for T-019: the `meta:insights` example in docs/meta-graph.md must be output the command can print.
// `meta:insights` prints one line per collected metric, then `unsupported: a, b` for the metrics Meta
// refused (src/cli/commands/meta.ts). A metric is never both: it cannot be a value line and be unsupported.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const doc = readFileSync(resolve(__dirname, '../../docs/meta-graph.md'), 'utf8');

function insightsExample(): string[] {
  const section = doc.split('### `meta:insights`')[1] ?? '';
  const block = /```\n([\s\S]*?)```/.exec(section)?.[1] ?? '';
  return block
    .split('\n')
    .filter((line) => line.length > 0 && !line.startsWith('$'));
}

describe('docs/meta-graph.md meta:insights example', () => {
  it('has an example block', () => {
    expect(insightsExample().length).toBeGreaterThan(0);
  });

  it('does not list a metric both as a value and as unsupported', () => {
    const lines = insightsExample();
    const unsupportedLine = lines.find((line) => line.startsWith('unsupported:'));
    const unsupported = (unsupportedLine?.slice('unsupported:'.length) ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    const printed = lines
      .filter((line) => !line.startsWith('unsupported:'))
      .map((line) => line.split(/\s+/)[0]);
    expect(printed.filter((name) => unsupported.includes(name!))).toEqual([]);
  });
});
