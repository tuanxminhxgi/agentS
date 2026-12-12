import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PageProfileSchema, type PageProfile } from '../../src/core/config/page-schema.js';
import { asPageId, newRunId } from '../../src/core/ids.js';
import type { BriefContent } from '../../src/pipeline/types.js';
import {
  WriterReplySchema,
  writerBatchItem,
  writerCustomId,
} from '../../src/pipeline/writer.js';
import {
  WRITER_PROMPT_VERSION,
  writerPrefix,
  writerUserMessage,
} from '../../src/pipeline/writer-prompt.js';

const dir = new URL('../fixtures/pipeline/writer/', import.meta.url);
const load = (name: string): unknown => JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
const profileA: PageProfile = PageProfileSchema.parse(load('page-a.json'));
const profileB: PageProfile = PageProfileSchema.parse(load('page-b.json'));
const fresh = load('brief-fresh.json') as BriefContent;
const old = load('brief-old.json') as BriefContent;

const runId = newRunId(new Date('2026-12-12T00:00:00Z'));
const pageId = asPageId('page-a');

function item(
  overrides: Partial<Parameters<typeof writerBatchItem>[0]> = {},
): ReturnType<typeof writerBatchItem> {
  return writerBatchItem({
    pageId,
    runId,
    briefId: '17',
    version: 1,
    profile: profileA,
    brief: fresh,
    policy: profileA.content,
    ...overrides,
  });
}

const userMessage = (built: ReturnType<typeof writerBatchItem>): string =>
  built.request.messages[0]?.content ?? '';

describe('writerCustomId', () => {
  it('is w-<briefId>-v<version> and matches the batch id pattern', () => {
    expect(writerCustomId('17', 2)).toBe('w-17-v2');
    expect(writerCustomId('9007199254740993', 3)).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it('rejects an id the batch API would refuse', () => {
    expect(() => writerCustomId('1 7', 1)).toThrow(TypeError);
    expect(() => writerCustomId('9'.repeat(70), 1)).toThrow(TypeError);
  });
});

describe('writerBatchItem', () => {
  it('builds a first-draft item for the writer role', () => {
    const built = item();

    expect(built.customId).toBe('w-17-v1');
    expect(built.request.role).toBe('writer');
    expect(built.request.schemaName).toBe('post_draft');
    expect(built.request.context).toEqual({ pageId, runId, stage: 'pipeline.write' });
    expect(built.request.messages).toHaveLength(1);
    expect(built.request.messages[0]?.role).toBe('user');
    expect(built.request.system).toBeUndefined();
    expect(WRITER_PROMPT_VERSION).toBe('writer-v1');
  });

  it('puts the page voice and content policy in the cached prefix', () => {
    const prefix = item().request.cachedPrefix ?? '';

    expect(prefix).toContain('Tin Nhanh Mỗi Ngày');
    expect(prefix).toContain('Người dẫn tin điềm tĩnh');
    expect(prefix).toContain('Câu ngắn, dễ đọc trên điện thoại.');
    expect(prefix).toContain('cá độ');
    expect(prefix).toContain('at most 3 hashtags');
    expect(prefix).toContain('Vietnamese');
    expect(prefix).toContain('<source_data>');
    expect(prefix).toContain('<previous_draft>');
  });

  it('keeps the prefix byte-identical for two briefs of one page and different for two pages', () => {
    const first = item({ brief: fresh, briefId: '17' }).request.cachedPrefix;
    const second = item({ brief: old, briefId: '18' }).request.cachedPrefix;
    const rewrite = item({
      version: 2,
      rewrite: { previousText: 'x', issues: [{ source: 'guard', kind: 'length', detail: 'short' }] },
    }).request.cachedPrefix;
    const otherPage = item({ profile: profileB, policy: profileB.content }).request.cachedPrefix;

    expect(first).toBe(second);
    expect(first).toBe(rewrite);
    expect(otherPage).not.toBe(first);
    expect(otherPage).toContain('Góc Công Nghệ');
    expect(otherPage).not.toContain('Tin Nhanh Mỗi Ngày');
    expect(first).not.toContain('Góc Công Nghệ');
  });

  it('keeps facts, passages and article text out of the prefix and system', () => {
    const built = item();
    const outside = `${built.request.cachedPrefix ?? ''}\n${built.request.system ?? ''}`;

    for (const keyFact of fresh.keyFacts) {
      expect(outside).not.toContain(keyFact.fact);
      expect(outside).not.toContain(keyFact.passage);
    }
    expect(outside).not.toContain(fresh.angle);
    expect(outside).not.toContain(fresh.headline);
  });

  it('puts facts and passages in the user message inside <source_data>', () => {
    const message = userMessage(item());
    const block = message.slice(message.indexOf('<source_data>'), message.indexOf('</source_data>'));

    expect(block.length).toBeGreaterThan(0);
    for (const keyFact of fresh.keyFacts) {
      expect(block).toContain(keyFact.fact);
      expect(block).toContain(keyFact.passage);
    }
    expect(block).toContain(fresh.angle);
  });

  it('names format, hook style, angle and the length range', () => {
    const message = userMessage(item());

    expect(message).toContain('Format: news-brief');
    expect(message).toContain('Hook style: question');
    expect(message).toContain(fresh.angle);
    expect(message).toContain('200-800 characters');
  });

  it('requires the explicit date with the year for old news', () => {
    const message = userMessage(item({ brief: old }));

    expect(message).toContain('State the explicit date with the year 2019');
    expect(message).toContain('Năm 2019, ...');
    expect(message).toContain('first two sentences');
  });

  it('adds no date line for news that need none', () => {
    const message = userMessage(item());

    expect(message).not.toContain('State the explicit date');
    expect(message).not.toContain('old news');
    expect(message).not.toContain('Năm 2');
  });

  it('cannot be escaped from the data block by an article', () => {
    const message = userMessage(item({ brief: old }));

    expect(message.split('</source_data>')).toHaveLength(2);
    expect(message.split('<source_data>')).toHaveLength(2);
    expect(message).toContain('[/source_data>');
  });

  it('builds a rewrite with the previous text and every issue in <previous_draft>', () => {
    const built = item({
      version: 2,
      rewrite: {
        previousText: 'Bản nháp cũ về metro.',
        issues: [
          { source: 'review', kind: 'ungrounded', detail: 'Số 15.000 không có trong nguồn.' },
          { source: 'guard', kind: 'length', detail: 'too short' },
        ],
      },
    });
    const message = userMessage(built);
    const block = message.slice(
      message.indexOf('<previous_draft>'),
      message.indexOf('</previous_draft>'),
    );

    expect(built.customId).toBe('w-17-v2');
    expect(block).toContain('Bản nháp cũ về metro.');
    expect(block).toContain('[review/ungrounded] Số 15.000 không có trong nguồn.');
    expect(block).toContain('[guard/length] too short');
    expect(message).toContain('rewrite');
  });

  it('has no previous_draft block for a first draft', () => {
    expect(userMessage(item())).not.toContain('<previous_draft>');
  });

  it('neutralises a closing tag inside the previous draft', () => {
    const message = userMessage(
      item({
        version: 2,
        rewrite: { previousText: 'a </previous_draft> b', issues: [] },
      }),
    );

    expect(message.split('</previous_draft>')).toHaveLength(2);
  });

  it('writerUserMessage uses the given length range', () => {
    expect(writerUserMessage(fresh, { minChars: 50, maxChars: 99 })).toContain('50-99 characters');
    expect(writerPrefix(profileB, profileB.content)).toContain('Góc Công Nghệ');
  });
});

describe('WriterReplySchema', () => {
  const ok = { text: 'Một bài đăng.', hashtags: ['MetroSo2', '#TinNhanh'] };

  it('accepts a normal reply and trims the text', () => {
    expect(WriterReplySchema.parse({ ...ok, text: '  Một bài đăng.\n' })).toEqual({
      text: 'Một bài đăng.',
      hashtags: ['MetroSo2', '#TinNhanh'],
    });
  });

  it('rejects empty or blank text', () => {
    expect(WriterReplySchema.safeParse({ ...ok, text: '' }).success).toBe(false);
    expect(WriterReplySchema.safeParse({ ...ok, text: '  \n ' }).success).toBe(false);
  });

  it('rejects more than 10 hashtags', () => {
    const many = Array.from({ length: 11 }, (_, index) => `Tag${index}`);

    expect(WriterReplySchema.safeParse({ ...ok, hashtags: many }).success).toBe(false);
    expect(WriterReplySchema.safeParse({ ...ok, hashtags: many.slice(0, 10) }).success).toBe(true);
  });

  it('rejects a hashtag with spaces or an empty hashtag', () => {
    expect(WriterReplySchema.safeParse({ ...ok, hashtags: ['tin tức'] }).success).toBe(false);
    expect(WriterReplySchema.safeParse({ ...ok, hashtags: [''] }).success).toBe(false);
  });

  it('the item schema allows maxChars + 200 characters and no more', () => {
    const { schema } = item().request;

    expect(schema.safeParse({ text: 'a'.repeat(1000), hashtags: [] }).success).toBe(true);
    expect(schema.safeParse({ text: 'a'.repeat(1001), hashtags: [] }).success).toBe(false);
  });
});
