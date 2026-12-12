// The markdown report of one page's aggregates. Deterministic: fixed decimals, UTC times, no locale.
import { ATTRIBUTE_KEYS, type AttributeKey, type PageAggregates } from './types.js';

const TITLES: Record<AttributeKey, string> = {
  format: 'Định dạng',
  hookStyle: 'Kiểu mở bài',
  hourBucket: 'Khung giờ',
  lengthBucket: 'Độ dài chú thích',
  imageTemplate: 'Mẫu ảnh',
  timeliness: 'Tính thời sự',
  experimentArm: 'Nhánh thử nghiệm',
};

const NONE = '–';
const FEW = 'ít dữ liệu';

const time = (at: Date) => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const count = (value: number | null) => (value === null ? NONE : value.toFixed(1));
const percent = (value: number | null) =>
  value === null ? NONE : `${(value * 100).toFixed(2)}%`;

function signed(value: number | null, decimals: number): string {
  if (value === null) return NONE;
  const text = value.toFixed(decimals);
  if (Number(text) === 0) return (0).toFixed(decimals);
  return value > 0 ? `+${text}` : text;
}

/** A stored name must not break out of its table cell or heading. */
const cell = (text: string) => text.replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|');

const table = (head: string[], rows: string[][]) => [
  `| ${head.join(' | ')} |`,
  `| ${head.map((_, column) => (column === 0 ? '---' : '---:')).join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];

export function renderReport(a: PageAggregates, opts: { generatedAt?: Date } = {}): string {
  const objective = a.objectiveUsed === 'reach' ? count : percent;
  const change = (value: number | null) => signed(value, 0);
  const fallback = a.objective === a.objectiveUsed ? '' : ` (so sánh theo ${a.objectiveUsed})`;

  const lines = [
    `# Báo cáo phân tích: ${a.pageId}`,
    '',
    ...(opts.generatedAt ? [`- Tạo lúc: ${time(opts.generatedAt)}`] : []),
    `- Mục tiêu: ${a.objective}${fallback}`,
    `- Cửa sổ số liệu: ${a.window}`,
    `- Khoảng thời gian: ${time(a.since)} đến ${time(a.until)}`,
    `- Bài đăng: ${a.posts.total} (có số liệu: ${a.posts.withMetrics}, đã bị xoá: ${a.posts.deleted})`,
    `- Phiên bản playbook: ${a.playbookVersion ?? 'chưa có'}`,
    '',
    '## Người theo dõi',
    '',
    `- Hiện tại: ${a.followers.latest ?? NONE}`,
    `- Thay đổi 7 ngày: ${change(a.followers.change7d)}`,
    `- Thay đổi 28 ngày: ${change(a.followers.change28d)}`,
    '',
    '## Theo thuộc tính',
  ];

  for (const key of ATTRIBUTE_KEYS) {
    const stats = a.attributes.filter((stat) => stat.key === key);
    lines.push('', `### ${TITLES[key]} (${key})`, '');
    if (stats.length === 0) {
      lines.push('Chưa có dữ liệu.');
      continue;
    }
    lines.push(
      ...table(
        ['Giá trị', 'n', 'Mục tiêu TB', 'Trung vị', 'Reach TB', 'Tỷ lệ tương tác TB'],
        stats.map((stat) => [
          stat.enough ? cell(stat.value) : `${cell(stat.value)} (${FEW})`,
          String(stat.n),
          objective(stat.meanObjective),
          objective(stat.medianObjective),
          count(stat.meanReach),
          percent(stat.meanEngagementRate),
        ]),
      ),
    );
  }

  lines.push('', '## Thử nghiệm');
  if (a.experiments.length === 0) lines.push('', 'Chưa có thử nghiệm nào.');
  for (const experiment of a.experiments) {
    lines.push(
      '',
      `### ${cell(experiment.name)} (${experiment.attribute})`,
      '',
      ...table(
        ['Nhánh', 'n', 'Mục tiêu TB', 'Trung vị', 'So với nhánh đầu'],
        experiment.arms.map((arm) => [
          cell(arm.arm),
          String(arm.n),
          objective(arm.meanObjective),
          objective(arm.medianObjective),
          arm.liftVsFirst === null ? NONE : `${signed(arm.liftVsFirst * 100, 1)}%`,
        ]),
      ),
      '',
      !experiment.enough
        ? `Kết luận: ${FEW}, chưa chọn nhánh dẫn đầu.`
        : experiment.leader === null
          ? 'Kết luận: các nhánh đầu bảng ngang nhau.'
          : `Kết luận: nhánh dẫn đầu là ${cell(experiment.leader)}.`,
    );
  }

  return `${lines.join('\n')}\n`;
}
