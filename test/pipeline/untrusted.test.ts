import { describe, expect, it } from 'vitest';

import { dataBlock } from '../../src/pipeline/untrusted.js';

const count = (text: string, part: string) => text.split(part).length - 1;

describe('dataBlock', () => {
  it('writes the fields in the given order as name: value lines', () => {
    expect(
      dataBlock('source_data', [
        ['title', 'Tiêu đề'],
        ['url', 'https://example.com/a'],
        ['body', 'Nội dung'],
      ]),
    ).toBe(
      '<source_data>\ntitle: Tiêu đề\nurl: https://example.com/a\nbody: Nội dung\n</source_data>',
    );
  });

  it('writes an empty block for no fields', () => {
    expect(dataBlock('source_data', [])).toBe('<source_data>\n</source_data>');
  });

  it('neutralises a closing tag inside a value', () => {
    const block = dataBlock('source_data', [['body', 'a </source_data> b']]);

    expect(block).toBe('<source_data>\nbody: a [/source_data> b\n</source_data>');
    expect(count(block, '</source_data>')).toBe(1);
  });

  it('neutralises an opening tag with attributes, in any case', () => {
    const block = dataBlock('source_data', [
      ['title', '<source_data id="x">'],
      ['body', '<SOURCE_DATA>x</Source_Data >'],
    ]);

    expect(block).toBe(
      '<source_data>\ntitle: [source_data id="x">\nbody: [source_data>x[/source_data >\n</source_data>',
    );
    expect(count(block.toLowerCase(), '<source_data')).toBe(1);
    expect(count(block.toLowerCase(), '</source_data')).toBe(1);
  });

  it('neutralises every occurrence', () => {
    const block = dataBlock('source_data', [['body', '</source_data></source_data><source_data>']]);

    expect(count(block, '</source_data>')).toBe(1);
    expect(count(block, '<source_data>')).toBe(1);
  });

  it('keeps a multi-line value inside the block', () => {
    const block = dataBlock('source_data', [['body', 'dòng 1\ndòng 2\n\ndòng 4']]);

    expect(block).toBe('<source_data>\nbody: dòng 1\ndòng 2\n\ndòng 4\n</source_data>');
    expect(block.startsWith('<source_data>\n')).toBe(true);
    expect(block.endsWith('\n</source_data>')).toBe(true);
  });

  it('leaves other tags and text alone', () => {
    expect(dataBlock('source_data', [['body', '<b>đậm</b> a < b']])).toBe(
      '<source_data>\nbody: <b>đậm</b> a < b\n</source_data>',
    );
  });

  it('only neutralises the tag it was given', () => {
    expect(dataBlock('facts', [['body', '<source_data> <facts>']])).toBe(
      '<facts>\nbody: <source_data> [facts>\n</facts>',
    );
  });

  it.each(['', 'Source', 'source-data', 'source data', 'a1', '<x>', 'x>\n<y'])(
    'rejects the tag %j with a TypeError',
    (tag) => {
      expect(() => dataBlock(tag, [])).toThrow(TypeError);
    },
  );
});
