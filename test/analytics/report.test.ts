import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { aggregateFacts, compareExperiments, toPostFact } from '../../src/analytics/aggregate.js';
import { renderReport } from '../../src/analytics/report.js';
import type { PageAggregates } from '../../src/analytics/types.js';
import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { asPageId } from '../../src/core/ids.js';

type Row = Parameters<typeof toPostFact>[0];

const text = (name: string) =>
  readFileSync(new URL(`../fixtures/analytics/aggregate/${name}`, import.meta.url), 'utf8');

const facts = (
  JSON.parse(text('facts.json')) as (Omit<Row, 'scheduledAt'> & { scheduledAt: string })[]
).map((row) => toPostFact({ ...row, scheduledAt: new Date(row.scheduledAt) }));

const opts = {
  objectiveUsed: 'reach' as const,
  metrics: AppConfigSchema.parse({}).analytics.metrics,
  minSamples: 5,
};

const aggregates: PageAggregates = {
  pageId: asPageId('alpha-news'),
  objective: 'reach',
  objectiveUsed: 'reach',
  window: '7d',
  since: new Date('2026-02-20T12:00:00Z'),
  until: new Date('2026-03-13T12:00:00Z'),
  posts: { total: 24, withMetrics: 22, deleted: 1 },
  followers: { latest: 1240, change7d: 40, change28d: null },
  attributes: aggregateFacts(facts, opts),
  experiments: compareExperiments(facts, [{ name: 'hook-test', arms: ['question', 'number'] }], opts),
  playbookVersion: 3,
};

const empty: PageAggregates = {
  ...aggregates,
  posts: { total: 0, withMetrics: 0, deleted: 0 },
  followers: { latest: null, change7d: null, change28d: -3 },
  attributes: [],
  experiments: [],
  playbookVersion: null,
};

describe('renderReport', () => {
  it('matches the fixture report byte for byte', () => {
    expect(renderReport(aggregates)).toBe(text('report.md'));
  });

  it('says when posts are compared on reach instead of the objective', () => {
    expect(renderReport({ ...empty, objective: 'follower-growth' })).toContain(
      '- Mục tiêu: follower-growth (so sánh theo reach)\n',
    );
  });

  it('says what is missing on a page without data', () => {
    const report = renderReport(empty, { generatedAt: new Date('2026-03-20T12:00:00Z') });

    expect(report).toContain('- Tạo lúc: 2026-03-20 12:00 UTC\n');
    expect(report).toContain('- Phiên bản playbook: chưa có\n');
    expect(report).toContain('- Hiện tại: –\n');
    expect(report).toContain('- Thay đổi 28 ngày: -3\n');
    expect(report.match(/Chưa có dữ liệu\./g)).toHaveLength(7);
    expect(report).toContain('Chưa có thử nghiệm nào.');
    expect(report).not.toContain('|');
  });

  it('shows rates as percentages and marks an experiment short of posts', () => {
    const report = renderReport({
      ...empty,
      objective: 'engagement-rate',
      objectiveUsed: 'engagement-rate',
      experiments: [
        {
          name: 'a|b',
          attribute: 'format',
          enough: false,
          leader: null,
          arms: [
            { arm: 'quote', n: 2, meanObjective: 0.05, medianObjective: 0.05, liftVsFirst: 0 },
            { arm: 'explainer', n: 0, meanObjective: null, medianObjective: null, liftVsFirst: null },
          ],
        },
      ],
    });

    expect(report).toContain('### a\\|b (format)\n');
    expect(report).toContain('| quote | 2 | 5.00% | 5.00% | 0.0% |\n');
    expect(report).toContain('| explainer | 0 | – | – | – |\n');
    expect(report).toContain('Kết luận: ít dữ liệu, chưa chọn nhánh dẫn đầu.\n');
    expect(report).not.toContain('so sánh theo');
  });
});
