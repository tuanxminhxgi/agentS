import { describe, expect, it } from 'vitest';

import { dataBlock } from '../../src/pipeline/untrusted.js';

describe('dataBlock edge cases', () => {
  it('keeps replacement patterns in a value literal', () => {
    expect(dataBlock('source_data', [['body', "cost $& $1 $$ $` $'"]])).toBe(
      "<source_data>\nbody: cost $& $1 $$ $` $'\n</source_data>",
    );
  });

  it('neutralises a tag name that is only a prefix of a longer tag', () => {
    expect(dataBlock('source_data', [['body', '<source_datax>']])).toBe(
      '<source_data>\nbody: [source_datax>\n</source_data>',
    );
  });

  it('cannot rebuild a tag from the neutralised text', () => {
    const block = dataBlock('source_data', [['body', '<<source_data>> </</source_data>source_data>']]);

    expect(block.toLowerCase().split('<source_data').length - 1).toBe(1);
    expect(block.toLowerCase().split('</source_data').length - 1).toBe(1);
  });

  it('neutralises the tag in the same way for a one-word tag', () => {
    expect(dataBlock('facts', [['a', '</FACTS><Facts x>']])).toBe(
      '<facts>\na: [/facts>[facts x>\n</facts>',
    );
  });

  it('accepts an underscore-only tag and keeps an empty value', () => {
    expect(dataBlock('_', [['empty', '']])).toBe('<_>\nempty: \n</_>');
  });

  it('does not mutate the fields it was given', () => {
    const fields: ReadonlyArray<readonly [string, string]> = [['body', '</source_data>']];
    dataBlock('source_data', fields);

    expect(fields[0]?.[1]).toBe('</source_data>');
  });
});
