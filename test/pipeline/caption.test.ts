import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { PageProfileSchema, type PageContentPolicy } from '../../src/core/config/page-schema.js';
import { assembleCaption } from '../../src/pipeline/caption.js';
import type { BriefContent } from '../../src/pipeline/types.js';

const dir = new URL('../fixtures/pipeline/writer/', import.meta.url);
const load = (name: string): unknown => JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
const brief = load('brief-fresh.json') as BriefContent;
const base: PageContentPolicy = PageProfileSchema.parse(load('page-b.json')).content;

const noAi = { aiGenerated: false, aiLabel: 'Ảnh minh họa được tạo bằng AI.' };
const policy = (patch: Partial<PageContentPolicy> = {}): PageContentPolicy => ({ ...base, ...patch });
const tags = (max: number, always: string[] = []) => ({ hashtags: { max, always } });

describe('assembleCaption', () => {
  it('is text, blank line, hashtags, then the source credit', () => {
    const caption = assembleCaption(
      { text: 'Metro số 2 đã mở cửa.', hashtags: ['MetroSo2'] },
      brief,
      policy(),
      noAi,
    );

    expect(caption).toBe('Metro số 2 đã mở cửa.\n\n#MetroSo2\nNguồn: Báo Ví Dụ');
  });

  it('leaves out the hashtag line when there are none', () => {
    const caption = assembleCaption(
      { text: 'Nội dung.', hashtags: [] },
      brief,
      policy(tags(0, ['TinNhanh'])),
      noAi,
    );

    expect(caption).toBe('Nội dung.\n\nNguồn: Báo Ví Dụ');
  });

  it('normalises hashtags to #CamelCase, keeping Vietnamese letters', () => {
    const caption = assembleCaption(
      { text: 'a', hashtags: ['#tin tức', 'giao-thông', '##đô_thị!', '  '] },
      brief,
      policy(tags(5)),
      noAi,
    );

    expect(caption.split('\n')[2]).toBe('#TinTức #GiaoThông #ĐôThị');
  });

  it('keeps inner capitals of a hashtag', () => {
    const caption = assembleCaption({ text: 'a', hashtags: ['vnExpress'] }, brief, policy(), noAi);

    expect(caption).toContain('#VnExpress');
  });

  it('deduplicates ignoring case, puts "always" first and cuts to max', () => {
    const caption = assembleCaption(
      { text: 'a', hashtags: ['metro', 'TinNhanh', 'GiaoThong', 'ĐôThị'] },
      brief,
      policy(tags(3, ['tin nhanh', 'Metro'])),
      noAi,
    );

    expect(caption.split('\n')[2]).toBe('#TinNhanh #Metro #GiaoThong');
  });

  it('adds the source URL after the credit when links is "source"', () => {
    const caption = assembleCaption(
      { text: 'a', hashtags: [] },
      brief,
      policy({ links: 'source' }),
      noAi,
    );

    expect(caption).toBe('a\n\nNguồn: Báo Ví Dụ\nhttps://example.com/metro-so-2');
  });

  it('adds no URL when links is "none"', () => {
    const caption = assembleCaption({ text: 'a', hashtags: [] }, brief, policy({ links: 'none' }), noAi);

    expect(caption).not.toContain('https://');
  });

  it('adds the AI label last for an AI image, and not otherwise', () => {
    const withAi = assembleCaption(
      { text: 'a', hashtags: [] },
      brief,
      policy({ links: 'source' }),
      { aiGenerated: true, aiLabel: 'Ảnh minh họa được tạo bằng AI.' },
    );

    expect(withAi.split('\n').at(-1)).toBe('Ảnh minh họa được tạo bằng AI.');
    expect(assembleCaption({ text: 'a', hashtags: [] }, brief, policy(), noAi)).not.toContain('AI');
  });

  it('leaves URLs the writer put in the text in place', () => {
    const caption = assembleCaption(
      { text: 'Xem https://spam.example/x ngay', hashtags: [] },
      brief,
      policy(),
      noAi,
    );

    expect(caption).toContain('Xem https://spam.example/x ngay');
  });

  it('trims the text and the credit name, and returns NFC', () => {
    const decomposed = 'Tiếng Việt'.normalize('NFD');
    const caption = assembleCaption(
      { text: `\n ${decomposed} \n`, hashtags: ['việt'] },
      { ...brief, sourceName: '  Báo \n Ví   Dụ ' },
      policy(),
      noAi,
    );

    expect(caption).toBe(caption.normalize('NFC'));
    expect(caption.startsWith('Tiếng Việt\n\n')).toBe(true);
    expect(caption).toContain('#Việt');
    expect(caption.endsWith('Nguồn: Báo Ví Dụ')).toBe(true);
  });
});
