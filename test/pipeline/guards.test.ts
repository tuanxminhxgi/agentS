import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { PipelineConfigSchema } from '../../src/core/config/app-schema.js';
import type { PageContentPolicy } from '../../src/core/config/page-schema.js';
import { simhash64 } from '../../src/ingest/dedupe.js';
import {
  captionFingerprint,
  checkAiLabel,
  checkBanned,
  checkContact,
  checkHashtags,
  checkLength,
  checkLinks,
  checkOldNewsYear,
  checkRepetition,
  checkSourceCredit,
  checkVerbatim,
  runGuards,
  type GuardInput,
} from '../../src/pipeline/guards.js';
import { HOOK_STYLES, POST_FORMATS } from '../../src/pipeline/types.js';

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/pipeline/guards/${name}`, import.meta.url)), 'utf8');

const SOURCE = fixture('source.txt').trim();
const BODY = fixture('body-ok.txt').trim();
const RECENT = JSON.parse(fixture('recent.json')) as GuardInput['recent'];

const POLICY: PageContentPolicy = {
  minChars: 300,
  maxChars: 1500,
  hashtags: { max: 3, always: [] },
  links: 'none',
  timelyShare: 0.6,
  formats: [...POST_FORMATS],
  hookStyles: [...HOOK_STYLES],
  sensitivityAllowed: [],
  branding: { primary: '#0B5FFF', secondary: '#00C2A8', text: '#FFFFFF', handle: null },
};
const GUARDS = PipelineConfigSchema.parse({}).guards;
const AI_LABEL = 'Ảnh minh họa được tạo bằng AI.';
const SOURCE_NAME = 'Báo Thành Phố';
const SOURCE_URL = 'https://baothanhpho.example/cau-vuot-hoa-cam';
const BRIEF = {
  mustStateDate: false,
  publishedYear: 2025,
  sourceName: SOURCE_NAME,
  sourceUrl: SOURCE_URL,
  keyFacts: [
    {
      fact: 'Cầu dài 650 mét',
      passage: 'Công trình có tổng mức đầu tư 420 tỷ đồng, dài 650 mét với bốn làn xe.',
    },
  ],
};

function captionOf(body: string, hashtags: string[], extra: string[] = []): string {
  const lines = [body];
  if (hashtags.length > 0) lines.push(hashtags.join(' '));
  lines.push(`Nguồn: ${SOURCE_NAME}`, ...extra);
  return lines.join('\n\n');
}

function input(overrides: Partial<GuardInput> = {}): GuardInput {
  const hashtags = overrides.hashtags ?? ['#DaNang', '#GiaoThong'];
  const body = overrides.body ?? BODY;
  return {
    caption: captionOf(body, hashtags),
    body,
    hashtags,
    brief: BRIEF,
    sourceText: SOURCE,
    policy: POLICY,
    bannedTopics: ['chính trị'],
    guards: GUARDS,
    recent: RECENT,
    image: { aiGenerated: false, aiLabel: AI_LABEL },
    ...overrides,
  };
}

const rules = (findings: { rule: string }[]) => [...new Set(findings.map((f) => f.rule))];

describe('runGuards', () => {
  it('passes the fixture caption', () => {
    expect(runGuards(input())).toEqual({ ok: true, findings: [] });
  });

  it('lists every failing rule - there is no early exit', () => {
    const body = `Gọi 0912 345 678 hoặc xem abc.vn. Cờ bạc #hot ${'x'.repeat(10)}`;
    const report = runGuards(
      input({
        body,
        caption: `${body}\n\n#a #b #c #d`,
        hashtags: ['#a', '#b', '#c', '#d'],
        bannedTopics: ['cờ bạc'],
        brief: { ...BRIEF, mustStateDate: true, publishedYear: 2019 },
        image: { aiGenerated: true, aiLabel: AI_LABEL },
      }),
    );
    expect(report.ok).toBe(false);
    expect(rules(report.findings)).toEqual([
      'length',
      'banned',
      'links',
      'contact',
      'old-news-year',
      'source-credit',
      'hashtags',
      'ai-label',
    ]);
  });

  it('returns findings with a non-empty detail', () => {
    const report = runGuards(input({ body: 'ngắn' }));
    expect(report.ok).toBe(false);
    for (const finding of report.findings) expect(finding.detail.length).toBeGreaterThan(10);
  });

  it('is ok only when there are no findings', () => {
    for (const body of [BODY, 'ngắn']) {
      const report = runGuards(input({ body }));
      expect(report.ok).toBe(report.findings.length === 0);
    }
  });
});

describe('length', () => {
  const filler = (n: number) => 'x'.repeat(n);

  it('fails below minChars and passes exactly at minChars', () => {
    expect(rules(checkLength(filler(299), POLICY))).toEqual(['length']);
    expect(checkLength(filler(300), POLICY)).toEqual([]);
  });

  it('fails above maxChars and passes exactly at maxChars', () => {
    expect(rules(checkLength(filler(1501), POLICY))).toEqual(['length']);
    expect(checkLength(filler(1500), POLICY)).toEqual([]);
  });

  it('counts characters, not UTF-16 units, and ignores surrounding whitespace', () => {
    expect(checkLength(`  ${'đ'.repeat(300)}\n`, POLICY)).toEqual([]);
    expect(checkLength('😀'.repeat(300), POLICY)).toEqual([]);
  });

  it('says how far off the body is', () => {
    expect(checkLength(filler(250), POLICY)[0]?.detail).toContain('50');
    expect(checkLength(filler(1520), POLICY)[0]?.detail).toContain('20');
  });
});

describe('banned', () => {
  it('matches a phrase case-insensitively', () => {
    const findings = checkBanned('Chuyện Cờ Bạc ở đây.', ['cờ bạc'], GUARDS);
    expect(rules(findings)).toEqual(['banned']);
    expect(findings[0]?.detail).toContain('cờ bạc');
  });

  it('matches a decomposed (NFD) spelling and any run of spaces', () => {
    expect(checkBanned('Cờ   Bạc'.normalize('NFD'), ['cờ bạc'], GUARDS)).toHaveLength(1);
  });

  it('does not match inside another word', () => {
    expect(checkBanned('Anh Bạch đi qua.', ['bạc'], GUARDS)).toEqual([]);
    expect(checkBanned('Mama mang theo.', ['ma'], GUARDS)).toEqual([]);
    expect(checkBanned('Có bạc, có tiền.', ['bạc'], GUARDS)).toHaveLength(1);
  });

  it('is diacritic-aware', () => {
    expect(checkBanned('Chuyện ma tuy.', ['ma túy'], GUARDS)).toEqual([]);
    expect(checkBanned('Chuyện ma túy.', ['ma túy'], GUARDS)).toHaveLength(1);
  });

  it('treats both Vietnamese tone placements as the same word', () => {
    expect(checkBanned('Chuyện ma tuý.', ['ma túy'], GUARDS)).toHaveLength(1);
    expect(checkBanned('Chuyện ma túy.', ['ma tuý'], GUARDS)).toHaveLength(1);
    expect(checkBanned('Đe doạ người khác.', ['đe dọa'], GUARDS)).toHaveLength(1);
  });

  it('adds the global guards.bannedWords to the profile topics', () => {
    const guards = { ...GUARDS, bannedWords: ['cá độ'] };
    expect(rules(checkBanned('Chuyện cá độ.', ['chính trị'], guards))).toEqual(['banned']);
    expect(rules(checkBanned('Bàn chuyện chính trị.', ['chính trị'], guards))).toEqual(['banned']);
    expect(checkBanned('Chuyện bóng đá.', ['chính trị'], guards)).toEqual([]);
  });

  it('reports a word listed twice once', () => {
    expect(checkBanned('cờ bạc', ['Cờ Bạc'], { ...GUARDS, bannedWords: ['cờ bạc'] })).toHaveLength(1);
  });

  it('ignores empty entries', () => {
    expect(checkBanned('bất kỳ', ['', '  '], GUARDS)).toEqual([]);
  });
});

describe('links', () => {
  const check = (text: string, policy: PageContentPolicy = POLICY) =>
    checkLinks(`${text}\n\nNguồn: ${SOURCE_NAME}`, policy, BRIEF);

  it.each([
    'Xem https://abc.com/bai-viet để biết thêm.',
    'Xem http://abc.com',
    'Xem www.abc.vn nhé',
    'Vào abc.vn nhé',
    'Vào tin.abc.com.vn/bai-viet?id=3 nhé',
    'Đọc VnExpress.NET ngay',
    'Nhắn zalo.me/abcshop nhé',
  ])('fails with links: none: %s', (text) => {
    expect(rules(check(text))).toEqual(['links']);
  });

  it.each([
    'Giá 1.200.000 đồng, tăng 2.5% so với năm trước.',
    'Họp lúc 8.30 ngày 2.9 tại TP.HCM.',
    'Anh Nam (Mr. Nam) cho biết.',
    'Hết rồi.Sau đó mới tính.',
    'Hộp thư a@abc.vn đã bị chặn.',
    'File version 2.0 ra mắt.',
  ])('does not mistake this for a link: %s', (text) => {
    expect(check(text)).toEqual([]);
  });

  it('allows only the source URL with links: source', () => {
    const policy = { ...POLICY, links: 'source' as const };
    expect(check(`Chi tiết: ${SOURCE_URL}`, policy)).toEqual([]);
    expect(check(`Chi tiết: (${SOURCE_URL}).`, policy)).toEqual([]);
    expect(check(`Chi tiết: ${SOURCE_URL.toUpperCase().replace('HTTPS', 'https')}/`, policy)).toEqual([]);
    expect(check('Chi tiết: baothanhpho.example/cau-vuot-hoa-cam', policy)).toEqual([]);
    const other = check('Chi tiết: https://khac.com/bai', policy);
    expect(rules(other)).toEqual(['links']);
    expect(other[0]?.detail).toContain(SOURCE_URL);
  });

  it('flags the source URL itself with links: none', () => {
    expect(rules(check(`Chi tiết: ${SOURCE_URL}`))).toEqual(['links']);
  });

  it('does not flag a credit line whose source name looks like a domain', () => {
    const brief = { ...BRIEF, sourceName: 'vnexpress.net' };
    expect(checkLinks('Nội dung.\n\nNguồn: vnexpress.net', POLICY, brief)).toEqual([]);
    expect(rules(checkLinks('Xem vnexpress.net.\n\nNguồn: vnexpress.net', POLICY, brief))).toEqual([
      'links',
    ]);
  });

  it('reports the same link once', () => {
    expect(check('abc.vn và abc.vn')).toHaveLength(1);
  });
});

describe('contact', () => {
  const check = (text: string) => checkContact(`${text}\n\nNguồn: ${SOURCE_NAME}`, BRIEF);

  it.each([
    '0912 345 678',
    '0912345678',
    '0912.345.678',
    '091-234-5678',
    '+84 912.345.678',
    '+84912345678',
    '+84 (0) 912 345 678',
    '0084 912 345 678',
    '(028) 3822 1234',
    '028 3822 1234',
    '028.3822.1234',
    '1900 1234',
    '1800 6789',
  ])('finds the phone number %s', (phone) => {
    const findings = check(`Liên hệ ${phone} để đặt chỗ.`);
    expect(rules(findings)).toEqual(['contact']);
    expect(findings[0]?.detail).toContain(phone);
  });

  it('finds a phone number at the end of a sentence and after another number', () => {
    expect(check('Gọi ngay 0912 345 678.')).toHaveLength(1);
    expect(check('Năm 2019 0912 345 678 là số cũ.')).toHaveLength(1);
    expect(check('Hotline: 0912 345 678, 0987 654 321')).toHaveLength(2);
  });

  it('finds a phone number inside brackets', () => {
    expect(check('Đặt chỗ (hotline: 0912 345 678) ngay.')).toHaveLength(1);
    expect(check('Đặt chỗ (0912345678) ngay.')).toHaveLength(1);
    expect(check('Đặt chỗ (+84 912 345 678) ngay.')).toHaveLength(1);
  });

  it('finds phone numbers separated by a slash', () => {
    expect(check('Gọi 0912 345 678/0987 654 321 nhé.')).toHaveLength(2);
    expect(check('Gọi 0912345678/0987654321 nhé.')).toHaveLength(2);
  });

  it('ignores a numeric id inside a URL (the links rule covers URLs)', () => {
    expect(check('Chi tiết: https://baothanhpho.example/tin/1800123456.html')).toEqual([]);
    expect(check('Chi tiết: www.baothanhpho.example/0912345678')).toEqual([]);
  });

  it.each([
    'Từ ngày 02.09.2025 50 tuyến buýt đổi lộ trình.',
    'Từ ngày 02-09-2025 100 tuyến buýt đổi lộ trình.',
    'Ngày 05.05.2024 22 người được khen.',
  ])('does not read a date followed by a number as a phone: %s', (text) => {
    expect(check(text)).toEqual([]);
  });

  it.each([
    'Năm 2019, cầu thông xe.',
    'Ngày 3/5/2024 là hạn chót.',
    'Ngày 03-05-2024 là hạn chót.',
    '2024-05-03 là ngày ký.',
    'Giá 1.200.000 đồng một vé.',
    'Giá 1 200 000 đồng một vé.',
    'Giá 1.800.000.000 đồng.',
    'Giá 1 900 123 456 đồng.',
    'Giá 10.000.000.000 đồng.',
    'Tăng 15% so với năm 2019.',
    'Công trình 420 tỷ đồng, dài 650 mét, 4 làn.',
    'Tỷ số 3-2 sau 90 phút.',
    'Từ 0 đến 100 km/h trong 3,5 giây.',
    'Điểm chuẩn 27.5 điểm.',
  ])('does not mistake this for a phone number: %s', (text) => {
    expect(check(text)).toEqual([]);
  });

  it.each(['lienhe@example.com', 'a.b-c+d@mail.example.com.vn', 'Lien.He@Example.VN'])(
    'finds the email %s',
    (email) => {
      const findings = check(`Gửi về ${email} nhé.`);
      expect(rules(findings)).toEqual(['contact']);
      expect(findings[0]?.detail).toContain(email);
    },
  );

  it('does not flag a bare @ or a handle without a domain', () => {
    expect(check('Theo dõi @danangnews và email lại sau.')).toEqual([]);
  });
});

describe('repetition', () => {
  const check = (body: string, recent = RECENT) =>
    checkRepetition(body, recent, GUARDS, BRIEF, AI_LABEL);

  it('passes a different caption', () => {
    expect(check(BODY)).toEqual([]);
  });

  it('fails a near copy of a stored fingerprint and names the draft', () => {
    const stored = [{ draftId: '777', caption: 'không dùng', fingerprint: captionFingerprint(BODY) }];
    const findings = check(`${BODY} Nhé!`, stored);
    expect(rules(findings)).toEqual(['repetition']);
    expect(findings[0]?.detail).toContain('777');
  });

  it('fails an exact repeat when the stored fingerprint is null (computed from its caption)', () => {
    const stored = [
      { draftId: '778', caption: captionOf(BODY, ['#DaNang']), fingerprint: null },
      ...RECENT,
    ];
    const findings = check(BODY, stored);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain('778');
  });

  it('computes the fingerprint when the stored one is malformed', () => {
    const stored = [{ draftId: '779', caption: BODY, fingerprint: 'not-hex' }];
    expect(check(BODY, stored)[0]?.detail).toContain('779');
  });

  it('respects repetitionMaxHamming', () => {
    const stored = [{ draftId: '780', caption: 'x', fingerprint: captionFingerprint(BODY) }];
    const other = 'Một nội dung hoàn toàn khác về giá xăng và điểm chuẩn đại học năm nay.';
    expect(check(other, stored)).toEqual([]);
    expect(checkRepetition(BODY, stored, { ...GUARDS, repetitionMaxHamming: 0 }, BRIEF, AI_LABEL)).toHaveLength(1);
  });

  it('fails an exact repeat of the opening sentence of a recent caption', () => {
    const body =
      'Giá xăng sẽ được điều chỉnh vào chiều mai, nhiều người đang theo dõi sát sao. ' +
      'Chủ phương tiện nên đổ xăng sớm hay chờ thêm thì còn tùy nhu cầu của từng người, ' +
      'nhưng điều quan trọng là theo dõi thông báo chính thức từ cơ quan quản lý.';
    const findings = check(body);
    expect(rules(findings)).toEqual(['repetition']);
    expect(findings[0]?.detail).toContain('101');
    expect(findings[0]?.detail).toContain('opening');
  });

  it('ignores case and punctuation when comparing opening sentences', () => {
    const body = 'GIÁ XĂNG sẽ được điều chỉnh vào chiều mai nhiều người đang theo dõi sát sao! Còn lại khác hẳn.';
    expect(rules(check(body))).toEqual(['repetition']);
  });

  it('passes when only the first words match', () => {
    expect(check('Giá xăng hôm nay đứng yên. Người dân thở phào vì chưa phải tính toán lại chi tiêu.')).toEqual([]);
  });

  it('does not treat a very short generic opening as a repeat', () => {
    const stored = [{ draftId: '781', caption: 'Chào bạn. Hôm nay có tin mới.', fingerprint: null }];
    expect(check('Chào bạn. Một câu chuyện hoàn toàn khác về cầu vượt và giao thông thành phố.', stored)).toEqual([]);
  });

  it('passes with no recent captions or an empty body', () => {
    expect(check(BODY, [])).toEqual([]);
    expect(check('   ', RECENT)).toEqual([]);
  });

  it('captionFingerprint is simhash64 with three-word shingles', () => {
    expect(captionFingerprint(BODY)).toMatch(/^[0-9a-f]{16}$/);
    expect(captionFingerprint(BODY)).toBe(simhash64(BODY, { shingleWords: 3 }));
  });
});

describe('old-news-year', () => {
  const old = { mustStateDate: true, publishedYear: 2019 };

  it('fails when the year is absent', () => {
    const findings = checkOldNewsYear('Cầu thông xe vào tháng 9.', old);
    expect(rules(findings)).toEqual(['old-news-year']);
    expect(findings[0]?.detail).toContain('2019');
  });

  it('fails for a different year', () => {
    expect(checkOldNewsYear('Năm 2018, cầu thông xe.', old)).toHaveLength(1);
    expect(checkOldNewsYear('Mã 12019 và 20190.', old)).toHaveLength(1);
  });

  it('passes when the year is present', () => {
    expect(checkOldNewsYear('Năm 2019, cầu thông xe.', old)).toEqual([]);
    expect(checkOldNewsYear('Ngày 3/5/2019, cầu thông xe.', old)).toEqual([]);
    expect(checkOldNewsYear('Cầu thông xe từ 2019.', old)).toEqual([]);
  });

  it('never fails with mustStateDate: false', () => {
    expect(checkOldNewsYear('Không có năm nào.', { mustStateDate: false, publishedYear: 2019 })).toEqual([]);
  });
});

describe('verbatim', () => {
  const check = (body: string, guards = GUARDS) =>
    checkVerbatim(body, SOURCE, BRIEF.keyFacts.map((f) => f.passage), guards);
  const twelve = 'Công trình có tổng mức đầu tư 420 tỷ đồng, dài 650';
  const thirteen = `${twelve} mét`;

  it('passes the fixture body', () => {
    expect(check(BODY)).toEqual([]);
  });

  it('fails a run longer than verbatimMaxWords and quotes its first words', () => {
    const findings = check(`Tin mới đây. ${thirteen}. Hết.`);
    expect(rules(findings)).toEqual(['verbatim']);
    expect(findings[0]?.detail).toContain('công trình có tổng mức đầu tư 420…');
    expect(findings[0]?.detail).toContain('13 words');
  });

  it('passes a run of exactly verbatimMaxWords', () => {
    expect(check(`Tin mới đây. ${twelve}. Hết.`)).toEqual([]);
  });

  it('follows verbatimMaxWords', () => {
    expect(check(twelve, { ...GUARDS, verbatimMaxWords: 6 })).toHaveLength(1);
    expect(check(thirteen, { ...GUARDS, verbatimMaxWords: 13 })).toEqual([]);
  });

  it('ignores case, punctuation and spacing differences', () => {
    expect(check(`CÔNG TRÌNH có tổng mức đầu tư 420 tỷ đồng... dài   650 mét!`)).toHaveLength(1);
  });

  it('does not join runs that are separated by other words', () => {
    const first = 'Công trình có tổng mức đầu tư 420 tỷ đồng';
    const second = 'dài 650 mét với bốn làn xe';
    expect(check(`${first} thật đấy ${second}`)).toEqual([]);
  });

  it('matches key-fact passages that are not in the source text', () => {
    const passage = 'một hai ba bốn năm sáu bảy tám chín mười mười một mười hai mười ba';
    const findings = checkVerbatim(`Tin: ${passage}.`, 'không liên quan', [passage], GUARDS);
    expect(rules(findings)).toEqual(['verbatim']);
  });

  it('exempts a short quotation in curly quotes', () => {
    expect(check(`Chủ đầu tư nói: “${SOURCE.split('. ')[1]}” và chỉ vậy.`)).toEqual([]);
  });

  it('exempts a short quotation in straight quotes', () => {
    expect(check(`Chủ đầu tư nói: "${SOURCE.split('. ')[1]}" và chỉ vậy.`)).toEqual([]);
  });

  it('does not exempt a quotation of more than 40 words', () => {
    expect(rules(check(`Trích: “${SOURCE}” hết.`))).toEqual(['verbatim']);
    expect(rules(check(`Trích: "${SOURCE}" hết.`))).toEqual(['verbatim']);
  });

  it('still fails copied text outside the quotation', () => {
    expect(rules(check(`“Ngắn thôi.” ${thirteen}.`))).toEqual(['verbatim']);
  });

  it('does not let a run continue through a quotation', () => {
    const before = 'Công trình có tổng mức đầu tư 420 tỷ đồng';
    const after = 'dài 650 mét với bốn làn xe';
    expect(check(`${before} “chen vào” ${after}`)).toEqual([]);
  });

  it('reports at most three runs', () => {
    const body = SOURCE.split('. ')
      .slice(0, 4)
      .map((sentence) => `${sentence} xen kẽ`)
      .join('. ');
    expect(check(body).length).toBeLessThanOrEqual(3);
  });

  it('passes with an empty source', () => {
    expect(checkVerbatim(BODY, '', [], GUARDS)).toEqual([]);
  });
});

describe('source-credit', () => {
  it('passes with the credit line', () => {
    expect(checkSourceCredit(`Nội dung.\n\nNguồn: ${SOURCE_NAME}`, BRIEF)).toEqual([]);
    expect(checkSourceCredit(`Nội dung.\r\n  Nguồn:  ${SOURCE_NAME}  \r\n`, BRIEF)).toEqual([]);
  });

  it('fails when the line is missing and names the expected line', () => {
    const findings = checkSourceCredit('Nội dung.', BRIEF);
    expect(rules(findings)).toEqual(['source-credit']);
    expect(findings[0]?.detail).toContain(`Nguồn: ${SOURCE_NAME}`);
  });

  it('fails for another source name or a credit inside a sentence', () => {
    expect(checkSourceCredit('Nội dung.\n\nNguồn: Báo Khác', BRIEF)).toHaveLength(1);
    expect(checkSourceCredit('Nội dung.\n\nNguồn: Báo Thành Phố Online', BRIEF)).toHaveLength(1);
    expect(checkSourceCredit(`Theo Nguồn: ${SOURCE_NAME} cho biết.`, BRIEF)).toHaveLength(1);
    expect(checkSourceCredit(`Báo Thành Phố đưa tin.`, BRIEF)).toHaveLength(1);
  });

  it('matches a decomposed (NFD) credit line', () => {
    expect(checkSourceCredit(`Nội dung.\n\nNguồn: ${SOURCE_NAME}`.normalize('NFD'), BRIEF)).toEqual([]);
  });
});

describe('hashtags', () => {
  const check = (
    hashtags: string[],
    body = BODY,
    banned: string[] = ['cờ bạc'],
    policy: PageContentPolicy = POLICY,
  ) => checkHashtags(hashtags, body, policy, banned, GUARDS);

  it('passes up to hashtags.max', () => {
    expect(check([])).toEqual([]);
    expect(check(['#a', '#b', '#c'])).toEqual([]);
  });

  it('fails above hashtags.max', () => {
    const findings = check(['#a', '#b', '#c', '#d']);
    expect(rules(findings)).toEqual(['hashtags']);
    expect(findings[0]?.detail).toContain('Remove 1');
  });

  it('follows the page policy', () => {
    const none = { ...POLICY, hashtags: { max: 0, always: [] } };
    expect(check(['#a'], BODY, [], none)).toHaveLength(1);
    expect(check([], BODY, [], none)).toEqual([]);
  });

  it('fails a hashtag inside the body', () => {
    const findings = check(['#a'], 'Tin nóng #GiaoThong hôm nay');
    expect(rules(findings)).toEqual(['hashtags']);
    expect(findings[0]?.detail).toContain('#GiaoThong');
  });

  it.each(['Ngôn ngữ C# rất phổ biến', 'Bậc # cao', 'Mã C#sharp', 'a&#39;b'])(
    'does not mistake this for a hashtag in the body: %s',
    (body) => {
      expect(check([], body)).toEqual([]);
    },
  );

  it.each(['#CờBạc', '#cờ_bạc', '#cờbạc', '#CỜBẠC'])('fails the banned word in %s', (tag) => {
    const findings = check([tag]);
    expect(rules(findings)).toEqual(['hashtags']);
    expect(findings[0]?.detail).toContain(tag);
  });

  it('passes a hashtag that only resembles a banned word', () => {
    expect(check(['#bạch'], BODY, ['bạc'])).toEqual([]);
    expect(check(['#CờBạch'], BODY, ['cờ bạc'])).toEqual([]);
    expect(check(['#MaiLan'], BODY, ['ma'])).toEqual([]);
  });

  it('also uses guards.bannedWords', () => {
    const guards = { ...GUARDS, bannedWords: ['cá độ'] };
    expect(checkHashtags(['#CáĐộ'], BODY, POLICY, [], guards)).toHaveLength(1);
  });

  it('reports each problem on its own', () => {
    const findings = check(['#a', '#b', '#c', '#cờbạc'], 'Có #tag trong bài');
    expect(findings).toHaveLength(3);
  });
});

describe('ai-label', () => {
  const withLabel = (extra: string) => `Nội dung.\n\nNguồn: ${SOURCE_NAME}\n\n${extra}`;

  it('passes an AI image with the label line', () => {
    expect(
      checkAiLabel(withLabel(AI_LABEL), { aiGenerated: true, aiLabel: AI_LABEL }),
    ).toEqual([]);
  });

  it('fails an AI image without the label line', () => {
    const findings = checkAiLabel(withLabel(''), { aiGenerated: true, aiLabel: AI_LABEL });
    expect(rules(findings)).toEqual(['ai-label']);
    expect(findings[0]?.detail).toContain(AI_LABEL);
  });

  it('fails a label without an AI image (no false labels)', () => {
    const findings = checkAiLabel(withLabel(AI_LABEL), { aiGenerated: false, aiLabel: AI_LABEL });
    expect(rules(findings)).toEqual(['ai-label']);
    expect(findings[0]?.detail).toContain('Remove');
  });

  it('passes a non-AI image without the label', () => {
    expect(checkAiLabel(withLabel(''), { aiGenerated: false, aiLabel: AI_LABEL })).toEqual([]);
  });

  it('is tolerant of spacing and decomposed characters in the label', () => {
    const decomposed = withLabel(AI_LABEL.normalize('NFD').replace(' ', '  '));
    expect(checkAiLabel(decomposed, { aiGenerated: true, aiLabel: AI_LABEL })).toEqual([]);
  });
});
