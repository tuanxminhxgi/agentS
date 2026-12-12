import { describe, expect, it } from 'vitest';

import { PlaybookDocumentSchema } from '../../src/analytics/playbook-schema.js';

const experiment = {
  name: 'hook-question-vs-number',
  attribute: 'hookStyle',
  arms: ['question', 'number'],
  hypothesis: 'Câu hỏi mở đầu có thể tăng lượt tiếp cận.',
};

const document = (extra: Record<string, unknown> = {}) => ({
  summary: 'Bài dạng giải thích có lượt tiếp cận cao hơn.',
  doMore: ['Đăng nhiều bài giải thích.'],
  doLess: ['Bớt bài trích dẫn.'],
  timelyShare: 0.5,
  formats: ['explainer', 'news-brief'],
  hookStyles: ['question'],
  imageTemplates: ['headline-card'],
  experiments: [experiment],
  ...extra,
});

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } | undefined }) =>
  result.error?.issues.map((issue) => issue.path.join('.'));

describe('PlaybookDocumentSchema', () => {
  it('parses a full valid document', () => {
    const input = document();

    expect(PlaybookDocumentSchema.parse(input)).toEqual(input);
  });

  it('accepts null lists, a null timelyShare and no advice or experiments', () => {
    const input = document({
      timelyShare: null,
      formats: null,
      hookStyles: null,
      imageTemplates: null,
      doMore: [],
      doLess: [],
      experiments: [],
    });

    expect(PlaybookDocumentSchema.parse(input)).toEqual(input);
  });

  it.each(['bannedTopics', 'grounding', 'autoPublish', 'reviewThreshold'])(
    'rejects the extra key %s at the top level',
    (key) => {
      const result = PlaybookDocumentSchema.safeParse(document({ [key]: [] }));

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
    },
  );

  it.each(['bannedTopics', 'grounding', 'autoPublish', 'reviewThreshold'])(
    'rejects the extra key %s inside an experiment',
    (key) => {
      const result = PlaybookDocumentSchema.safeParse(
        document({ experiments: [{ ...experiment, [key]: true }] }),
      );

      expect(result.success).toBe(false);
      expect(issuePaths(result)).toEqual(['experiments.0']);
    },
  );

  it.each([
    ['doMore with 6 items', { doMore: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'doMore'],
    ['doLess with 6 items', { doLess: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'doLess'],
    ['an empty advice line', { doMore: [''] }, 'doMore.0'],
    ['a 201-character advice line', { doLess: ['x'.repeat(201)] }, 'doLess.0'],
    ['an empty summary', { summary: '' }, 'summary'],
    ['a 501-character summary', { summary: 'x'.repeat(501) }, 'summary'],
    ['a format that does not exist', { formats: ['meme'] }, 'formats.0'],
    ['an empty formats list', { formats: [] }, 'formats'],
    ['an unknown hook style', { hookStyles: ['shock'] }, 'hookStyles.0'],
    ['an unknown image template', { imageTemplates: ['poster'] }, 'imageTemplates.0'],
    ['timelyShare 1.5', { timelyShare: 1.5 }, 'timelyShare'],
    ['timelyShare -0.1', { timelyShare: -0.1 }, 'timelyShare'],
    ['six experiments', { experiments: Array.from({ length: 6 }, () => experiment) }, 'experiments'],
    ['a missing field', { summary: undefined }, 'summary'],
  ])('rejects %s', (_label, extra, path) => {
    expect(issuePaths(PlaybookDocumentSchema.safeParse(document(extra)))).toEqual([path]);
  });

  it.each([
    ['one arm', { arms: ['question'] }, 'experiments.0.arms'],
    ['four arms', { arms: ['a', 'b', 'c', 'd'] }, 'experiments.0.arms'],
    ['duplicate arms', { arms: ['question', 'question'] }, 'experiments.0.arms'],
    ['attribute hourBucket', { attribute: 'hourBucket' }, 'experiments.0.attribute'],
    ['a name with spaces', { name: 'hook test' }, 'experiments.0.name'],
    ['an upper-case name', { name: 'Hook' }, 'experiments.0.name'],
    ['a 41-character name', { name: 'a'.repeat(41) }, 'experiments.0.name'],
    ['an empty hypothesis', { hypothesis: '' }, 'experiments.0.hypothesis'],
    ['a 201-character hypothesis', { hypothesis: 'x'.repeat(201) }, 'experiments.0.hypothesis'],
  ])('rejects an experiment with %s', (_label, change, path) => {
    const result = PlaybookDocumentSchema.safeParse(
      document({ experiments: [{ ...experiment, ...change }] }),
    );

    expect(issuePaths(result)).toEqual([path]);
  });

  it('accepts arm values that are free strings and three arms', () => {
    const input = document({
      experiments: [{ ...experiment, arms: ['a', 'b', 'c'] }],
    });

    expect(PlaybookDocumentSchema.safeParse(input).success).toBe(true);
  });

  it('has no field for a safety rule', () => {
    const keys = Object.keys(PlaybookDocumentSchema.shape).sort();

    expect(keys).toEqual(
      [
        'summary',
        'doMore',
        'doLess',
        'timelyShare',
        'formats',
        'hookStyles',
        'imageTemplates',
        'experiments',
      ].sort(),
    );
  });
});
