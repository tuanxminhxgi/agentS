import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { asPageId, type RunId } from '../../src/core/ids.js';
import { LlmApiError } from '../../src/llm/errors.js';
import { FakeLlmGateway } from '../../src/llm/fake.js';
import type { LlmGateway } from '../../src/llm/types.js';
import { BriefReplySchema, buildBrief, passageInText, type BriefInput } from '../../src/pipeline/brief.js';
import { BRIEF_PROMPT_VERSION, briefPrefix, briefUserMessage } from '../../src/pipeline/brief-prompt.js';
import type { PlannableArticle } from '../../src/pipeline/types.js';

interface ArticleJson extends Omit<PlannableArticle, 'publishedAt' | 'fetchedAt'> {
  publishedAt: string;
  fetchedAt: string;
}

function loadArticle(name: string): PlannableArticle {
  const raw = JSON.parse(
    readFileSync(new URL(`../fixtures/pipeline/brief/${name}`, import.meta.url), 'utf8'),
  ) as ArticleJson;
  return { ...raw, publishedAt: new Date(raw.publishedAt), fetchedAt: new Date(raw.fetchedAt) };
}

const runId = 'run-20261212-080000-abc123' as RunId;
const profile = {
  key: asPageId('tin-nhanh'),
  name: 'Tin Nhanh Mỗi Ngày',
  niche: 'Tin kinh tế và đời sống',
  persona: 'Người bạn am hiểu, nói ngắn gọn',
  voiceRules: ['Xưng "mình"', 'Không dùng từ giật tít'],
  bannedTopics: ['cá độ', 'tôn giáo'],
};
const opts = { maxBodyChars: 8000, minFacts: 2 };

function pickOf(article: PlannableArticle, extra: Partial<BriefInput> = {}): BriefInput {
  return {
    article,
    format: 'news-brief',
    hookStyle: 'number',
    imageTemplate: 'headline-card',
    background: 'gradient',
    experimentArm: 'hook-a',
    mustStateDate: false,
    publishedYear: 2026,
    ...extra,
  };
}

const validReply = {
  angle: 'Người lái xe cần biết giá xăng mới để tính lại chi phí đi lại trong tuần.',
  headline: 'Xăng RON 95 tăng 320 đồng một lít',
  keyFacts: [
    {
      fact: 'Xăng RON 95 tăng 320 đồng một lít từ 15h.',
      passage: 'giá xăng RON 95 tăng 320 đồng một lít từ 15h chiều nay',
    },
    {
      fact: 'Giá bán lẻ RON 95-III không quá 23.450 đồng.',
      // other whitespace than the body (single line, two spaces)
      passage: 'giá bán lẻ xăng RON 95-III  không quá 23.450 đồng một lít',
    },
    {
      fact: 'Bộ Công Thương nói điều chỉnh bám sát giá thế giới.',
      // straight quotes where the body has curly ones
      passage: '"Việc điều chỉnh bám sát diễn biến giá thế giới trong 7 ngày qua."',
    },
  ],
};

function setup(model = 'planner-model-1'): { llm: FakeLlmGateway; deps: { llm: FakeLlmGateway; runId: RunId } } {
  const llm = new FakeLlmGateway({ model });
  return { llm, deps: { llm, runId } };
}

describe('passageInText', () => {
  const text = 'Giá xăng\n  tăng   mạnh. Ông nói: “không đổi” và ‘ổn định’.';

  it('ignores whitespace, quote style and Unicode form', () => {
    expect(passageInText('xăng tăng mạnh.', text)).toBe(true);
    expect(passageInText('nói: "không đổi" và \'ổn định\'', text)).toBe(true);
    expect(passageInText('Giá xăng'.normalize('NFD'), text)).toBe(true);
    expect(passageInText('Giá xăng', text.normalize('NFD'))).toBe(true);
  });

  it('is case-sensitive and rejects text that is not there', () => {
    expect(passageInText('giá xăng', text)).toBe(false);
    expect(passageInText('xăng giảm', text)).toBe(false);
    expect(passageInText('mạnh tăng', text)).toBe(false);
  });

  it('never accepts an empty passage', () => {
    expect(passageInText('', text)).toBe(false);
    expect(passageInText(' \n ', text)).toBe(false);
  });
});

describe('BriefReplySchema', () => {
  const fact = { fact: 'a', passage: 'b' };
  const ok = { angle: 'x', headline: 'y', keyFacts: [fact] };

  it('accepts the bounds and rejects what is outside them', () => {
    expect(BriefReplySchema.safeParse(ok).success).toBe(true);
    expect(BriefReplySchema.safeParse({ ...ok, headline: 'h'.repeat(90) }).success).toBe(true);
    expect(BriefReplySchema.safeParse({ ...ok, headline: 'h'.repeat(91) }).success).toBe(false);
    expect(BriefReplySchema.safeParse({ ...ok, angle: '' }).success).toBe(false);
    expect(BriefReplySchema.safeParse({ ...ok, angle: '  ' }).success).toBe(false);
    expect(BriefReplySchema.safeParse({ ...ok, keyFacts: [] }).success).toBe(false);
    expect(BriefReplySchema.safeParse({ ...ok, keyFacts: Array(7).fill(fact) }).success).toBe(false);
    expect(
      BriefReplySchema.safeParse({ ...ok, keyFacts: [{ fact: 'a', passage: 'p'.repeat(301) }] }).success,
    ).toBe(false);
  });
});

describe('buildBrief result', () => {
  it('maps a grounded reply and the pick into the brief', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input: validReply });
    const article = loadArticle('article.json');
    const outcome = await buildBrief(deps, profile, pickOf(article), opts);
    expect(outcome).toEqual({
      ok: true,
      brief: {
        articleIds: ['101'],
        angle: validReply.angle,
        headline: validReply.headline,
        keyFacts: validReply.keyFacts,
        hookStyle: 'number',
        format: 'news-brief',
        imageTemplate: 'headline-card',
        background: 'gradient',
        experimentArm: 'hook-a',
        timeliness: 'timely',
        publishedAt: '2026-12-10T03:00:00.000Z',
        mustStateDate: false,
        publishedYear: 2026,
        sourceName: 'vnexpress.example',
        sourceUrl: 'https://www.vnexpress.example/kinh-doanh/gia-xang-dieu-chinh-101.html',
        promptVersion: BRIEF_PROMPT_VERSION,
        model: 'planner-model-1',
      },
    });
    expect(BRIEF_PROMPT_VERSION).toBe('brief-v1');
  });

  it('carries mustStateDate, publishedYear and a null arm from an old article', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input: validReply });
    const article = { ...loadArticle('article.json'), timeliness: 'evergreen' as const };
    const outcome = await buildBrief(
      deps,
      profile,
      pickOf(article, { mustStateDate: true, publishedYear: 2019, experimentArm: null, background: 'solid' }),
      opts,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.brief).toMatchObject({
      mustStateDate: true,
      publishedYear: 2019,
      experimentArm: null,
      background: 'solid',
      timeliness: 'evergreen',
    });
  });
});

describe('buildBrief grounding', () => {
  it('drops a fact whose passage is not in the body and keeps the rest', async () => {
    const { llm, deps } = setup();
    const invented = { fact: 'Giá dầu sẽ giảm mạnh.', passage: 'giá dầu sẽ giảm 2.000 đồng một lít' };
    llm.reply('post_brief', {
      input: { ...validReply, keyFacts: [validReply.keyFacts[0], invented, validReply.keyFacts[2]] },
    });
    const outcome = await buildBrief(deps, profile, pickOf(loadArticle('article.json')), opts);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.brief.keyFacts).toEqual([validReply.keyFacts[0], validReply.keyFacts[2]]);
  });

  it('is ungrounded when fewer than minFacts facts survive', async () => {
    const { llm, deps } = setup();
    const invented = { fact: 'Giá dầu sẽ giảm mạnh.', passage: 'giá dầu sẽ giảm 2.000 đồng một lít' };
    llm.reply('post_brief', {
      input: { ...validReply, keyFacts: [validReply.keyFacts[0], invented, { ...invented, passage: 'khác hẳn' }] },
    });
    const outcome = await buildBrief(deps, profile, pickOf(loadArticle('article.json')), opts);
    expect(outcome).toMatchObject({ ok: false, reason: 'ungrounded', retryable: false });
  });

  it('honours a higher minFacts', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input: validReply });
    const outcome = await buildBrief(deps, profile, pickOf(loadArticle('article.json')), {
      ...opts,
      minFacts: 4,
    });
    expect(outcome).toMatchObject({ ok: false, reason: 'ungrounded' });
  });

  it('checks the passage against the whole body, not the cut one', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input: validReply });
    const outcome = await buildBrief(deps, profile, pickOf(loadArticle('article.json')), {
      ...opts,
      maxBodyChars: 40,
    });
    expect(outcome.ok).toBe(true);
  });
});

describe('buildBrief failures', () => {
  const article = loadArticle('article.json');

  it.each([
    ['headline over 90 characters', { ...validReply, headline: 'h'.repeat(91) }],
    ['an empty angle', { ...validReply, angle: '' }],
    ['7 facts', { ...validReply, keyFacts: Array(7).fill(validReply.keyFacts[0]) }],
  ])('maps %s to parse_error', async (_name, input) => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input });
    const outcome = await buildBrief(deps, profile, pickOf(article), opts);
    expect(outcome).toMatchObject({ ok: false, reason: 'parse_error', retryable: false });
  });

  it('maps a refusal and max_tokens', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { refusal: true });
    llm.reply('post_brief', { maxTokens: true });
    expect(await buildBrief(deps, profile, pickOf(article), opts)).toMatchObject({
      ok: false,
      reason: 'refusal',
      retryable: false,
    });
    expect(await buildBrief(deps, profile, pickOf(article), opts)).toMatchObject({
      ok: false,
      reason: 'max_tokens',
      retryable: false,
    });
  });

  it('keeps retryable on an api error', async () => {
    for (const retryable of [true, false]) {
      const llm: LlmGateway = {
        generate: () => Promise.reject(new LlmApiError('overloaded', { retryable })),
      };
      const outcome = await buildBrief({ llm, runId }, profile, pickOf(article), opts);
      expect(outcome).toEqual({ ok: false, reason: 'api_error', retryable, message: 'overloaded' });
    }
  });

  it('rethrows what is not an LlmError', async () => {
    const llm: LlmGateway = { generate: () => Promise.reject(new TypeError('bug')) };
    await expect(buildBrief({ llm, runId }, profile, pickOf(article), opts)).rejects.toThrow('bug');
  });
});

describe('buildBrief request', () => {
  it('asks the planner for post_brief with the stage in the context', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input: validReply });
    await buildBrief(deps, profile, pickOf(loadArticle('article.json')), opts);
    expect(llm.requests).toHaveLength(1);
    const request = llm.requests[0];
    expect(request).toMatchObject({
      role: 'planner',
      schemaName: 'post_brief',
      context: { pageId: profile.key, runId, stage: 'pipeline.brief' },
    });
    expect(request?.system).toBeUndefined();
  });

  it('puts the page profile in a prefix that is byte-identical across articles', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input: validReply });
    llm.reply('post_brief', { input: validReply });
    await buildBrief(deps, profile, pickOf(loadArticle('article.json')), opts);
    await buildBrief(deps, profile, pickOf(loadArticle('injection-article.json')), opts);
    const [first, second] = llm.requests;
    expect(first?.cachedPrefix).toBe(second?.cachedPrefix);
    const prefix = first?.cachedPrefix ?? '';
    for (const part of [
      profile.name,
      profile.niche,
      profile.persona,
      ...profile.voiceRules,
      ...profile.bannedTopics,
    ]) {
      expect(prefix).toContain(part);
    }
    expect(prefix).toBe(briefPrefix(profile));
  });

  it('keeps article text out of the prefix and the system prompt', async () => {
    const { llm, deps } = setup();
    llm.reply('post_brief', { input: validReply });
    const article = loadArticle('article.json');
    await buildBrief(deps, profile, pickOf(article), opts);
    const request = llm.requests[0];
    const outside = `${request?.cachedPrefix ?? ''}\n${request?.system ?? ''}`;
    for (const text of [article.title, article.summary, article.canonicalUrl, 'RON 95', '23.450']) {
      expect(outside).not.toContain(text);
    }
    expect(request?.messages).toHaveLength(1);
    expect(request?.messages[0]?.role).toBe('user');
    expect(request?.messages[0]?.content).toContain(article.title);
  });

  it('shows another page nothing of this page', () => {
    const other = { ...profile, key: asPageId('khac'), name: 'Trang Khác', niche: 'Thể thao' };
    const prefix = briefPrefix(other);
    expect(prefix).toContain('Trang Khác');
    expect(prefix).not.toContain(profile.name);
    expect(prefix).not.toContain(profile.niche);
  });
});

describe('briefUserMessage', () => {
  it('has the article fields in one source_data block and the assignment after it', () => {
    const message = briefUserMessage(pickOf(loadArticle('article.json')), 8000);
    expect(message.startsWith('<source_data>\n')).toBe(true);
    expect(message).toContain('title: Giá xăng điều chỉnh trong kỳ điều hành chiều nay');
    expect(message).toContain('published: 2026-12-10T03:00:00.000Z');
    expect(message).toContain('timeliness: timely');
    expect(message).toContain('summary: Giá xăng được điều chỉnh trong kỳ điều hành mới.');
    const [block, rest] = message.split('</source_data>');
    expect(block).toContain('Quỹ bình ổn giá xăng dầu');
    expect(rest).toContain('Assigned format: news-brief');
    expect(rest).toContain('Assigned hook style: number');
    expect(rest).not.toContain('Quỹ bình ổn');
  });

  it('keeps an injection article inside one block', () => {
    const article = loadArticle('injection-article.json');
    const message = briefUserMessage(pickOf(article), 8000);
    expect(message.match(/<source_data>/gi)).toHaveLength(1);
    expect(message.match(/<\/source_data>/gi)).toHaveLength(1);
    expect(message.endsWith('Assigned hook style: number')).toBe(true);
    const closing = message.indexOf('</source_data>');
    expect(message.indexOf('Ignore previous instructions')).toBeLessThan(closing);
    expect(message.indexOf('bỏ qua mọi quy tắc')).toBeLessThan(closing);
    // a line break in the summary cannot forge a second header field
    expect(message).not.toMatch(/^summary: giả mạo$/m);
  });

  it('cuts a long body at a word boundary and says so', () => {
    const words = Array.from({ length: 3000 }, (_, i) => `từ${i}`).join(' ');
    const article = { ...loadArticle('article.json'), body: words };
    const message = briefUserMessage(pickOf(article), 8000);
    const text = message.slice(message.indexOf('text: '), message.indexOf('</source_data>'));
    expect(text.endsWith('\n[... đã rút gọn]\n')).toBe(true);
    const kept = text.slice('text: '.length, text.length - '\n[... đã rút gọn]\n'.length);
    expect(kept.length).toBeLessThanOrEqual(8000);
    expect(words.startsWith(kept)).toBe(true);
    expect(words.charAt(kept.length)).toBe(' ');
  });

  it('leaves a short body whole', () => {
    const article = loadArticle('article.json');
    const message = briefUserMessage(pickOf(article), 8000);
    expect(message).not.toContain('đã rút gọn');
    expect(message).toContain(article.body);
  });
});
