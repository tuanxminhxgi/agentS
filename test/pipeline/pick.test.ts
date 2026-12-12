import { describe, expect, it } from 'vitest';

import { asPageId } from '../../src/core/ids.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { pickArticles } from '../../src/pipeline/pick.js';
import { profilePlaybook, profilePlaybookProvider } from '../../src/pipeline/playbook.js';
import type { PlannableArticle, Playbook, Slot } from '../../src/pipeline/types.js';

const DAY = 24 * 60 * 60 * 1000;
const SLOT_TIME = new Date('2026-12-12T03:00:00Z');

function slot(n: number, date = '2026-12-12', at = new Date(SLOT_TIME.getTime() + n * 3_600_000)): Slot {
  return { key: `${date}#${n}`, at, windowIndex: 0 };
}

function article(id: string, over: Partial<PlannableArticle> = {}): PlannableArticle {
  return {
    id,
    title: `Tiêu đề ${id}`,
    canonicalUrl: `https://example.com/${id}`,
    publishedAt: new Date(SLOT_TIME.getTime() - DAY),
    fetchedAt: new Date(SLOT_TIME.getTime() - DAY),
    relevance: 8,
    timeliness: 'timely',
    sensitivity: [],
    summary: 's',
    body: 'b',
    ...over,
  };
}

const playbook = (over: Partial<Playbook> = {}): Playbook => ({
  version: null,
  timelyShare: 0.6,
  formats: ['news-brief', 'explainer', 'listicle', 'quote'],
  hookStyles: ['question', 'number', 'surprising-fact', 'quote', 'direct'],
  imageTemplates: ['headline-card', 'quote-card'],
  experiments: [],
  notes: [],
  ...over,
});

const policy = { sensitivityAllowed: [], datingAfterDays: 7 };

const idOf = (picks: ReturnType<typeof pickArticles>, key: string) => picks.get(key)?.article.id ?? null;

describe('pickArticles - mix', () => {
  const slots = [slot(1), slot(2), slot(3)];

  it('gives 2 timely and 1 evergreen for 3 slots at timelyShare 0.6 (rounded, halves up)', () => {
    const candidates = [
      article('t1'),
      article('t2'),
      article('t3'),
      article('e1', { timeliness: 'evergreen' }),
      article('e2', { timeliness: 'evergreen' }),
    ];
    const picks = pickArticles(slots, candidates, playbook(), policy);
    const kinds = slots.map((s) => picks.get(s.key)?.article.timeliness);
    expect(kinds.filter((k) => k === 'timely')).toHaveLength(2);
    expect(kinds.filter((k) => k === 'evergreen')).toHaveLength(1);
  });

  it('rounds half up: 5 slots at 0.5 -> 3 timely', () => {
    const five = [1, 2, 3, 4, 5].map((n) => slot(n));
    const candidates = [
      ...['t1', 't2', 't3', 't4', 't5'].map((id) => article(id)),
      ...['e1', 'e2', 'e3', 'e4', 'e5'].map((id) => article(id, { timeliness: 'evergreen' })),
    ];
    const picks = pickArticles(five, candidates, playbook({ timelyShare: 0.5 }), policy);
    const timely = five.filter((s) => picks.get(s.key)?.article.timeliness === 'timely');
    expect(timely).toHaveLength(3);
  });

  it('fills with evergreen when there is not enough timely, and the other way round', () => {
    const fewTimely = pickArticles(
      slots,
      [article('t1'), ...['e1', 'e2', 'e3'].map((id) => article(id, { timeliness: 'evergreen' }))],
      playbook(),
      policy,
    );
    expect(slots.map((s) => fewTimely.get(s.key)?.article.timeliness).sort()).toEqual([
      'evergreen',
      'evergreen',
      'timely',
    ]);
    const fewEvergreen = pickArticles(
      slots,
      [article('e1', { timeliness: 'evergreen' }), ...['t1', 't2', 't3'].map((id) => article(id))],
      playbook(),
      policy,
    );
    expect(slots.map((s) => fewEvergreen.get(s.key)?.article.timeliness).sort()).toEqual([
      'evergreen',
      'timely',
      'timely',
    ]);
  });

  it('does not let a fallback take the article another slot asks for', () => {
    // 2 slots at 0.5: one timely, one evergreen. Only one evergreen exists; the timely slot must keep
    // the timely article even though it is served first.
    const two = [slot(1), slot(2)];
    const picks = pickArticles(
      two,
      [article('t1'), article('e1', { timeliness: 'evergreen' })],
      playbook({ timelyShare: 0.5 }),
      policy,
    );
    expect(idOf(picks, two[0]?.key ?? '')).toBe('t1');
    expect(idOf(picks, two[1]?.key ?? '')).toBe('e1');
  });

  it('uses one article for one slot only and gives null when nothing is left', () => {
    const picks = pickArticles(slots, [article('t1'), article('t2')], playbook(), policy);
    const ids = slots.map((s) => idOf(picks, s.key));
    expect(ids.filter((id) => id !== null)).toHaveLength(2);
    expect(new Set(ids.filter((id) => id !== null)).size).toBe(2);
    expect(ids.filter((id) => id === null)).toHaveLength(1);
    expect(pickArticles(slots, [], playbook(), policy).get(slots[0]?.key ?? '')).toBeNull();
    expect(pickArticles([], [article('t1')], playbook(), policy).size).toBe(0);
  });

  it('never picks the same id twice even when it is listed twice', () => {
    const picks = pickArticles([slot(1), slot(2)], [article('t1'), article('t1')], playbook(), policy);
    expect([...picks.values()].filter((p) => p !== null)).toHaveLength(1);
  });
});

describe('pickArticles - eligibility and order', () => {
  it('never picks an article whose flag is not allowed, and picks one whose flag is', () => {
    const risky = article('r1', { sensitivity: ['politics'], relevance: 10 });
    const safe = article('s1', { relevance: 5 });
    const blocked = pickArticles([slot(1)], [risky, safe], playbook(), policy);
    expect(idOf(blocked, '2026-12-12#1')).toBe('s1');
    expect(idOf(pickArticles([slot(1)], [risky], playbook(), policy), '2026-12-12#1')).toBeNull();
    const partly = pickArticles(
      [slot(1)],
      [article('r2', { sensitivity: ['politics', 'minors'] })],
      playbook(),
      { ...policy, sensitivityAllowed: ['politics'] },
    );
    expect(idOf(partly, '2026-12-12#1')).toBeNull();
    const allowed = pickArticles([slot(1)], [risky, safe], playbook(), {
      ...policy,
      sensitivityAllowed: ['politics'],
    });
    expect(idOf(allowed, '2026-12-12#1')).toBe('r1');
  });

  it('never picks an article without a valid publication date', () => {
    const undated = article('u1', { publishedAt: new Date(Number.NaN), relevance: 10 });
    expect(idOf(pickArticles([slot(1)], [undated], playbook(), policy), '2026-12-12#1')).toBeNull();
  });

  it('breaks ties by relevance, then recency, then id - whatever the input order', () => {
    const a = article('a', { relevance: 9 });
    const b = article('b', { relevance: 8, publishedAt: new Date(SLOT_TIME.getTime() - 2 * DAY) });
    const c = article('c', { relevance: 8, publishedAt: new Date(SLOT_TIME.getTime() - 1 * DAY) });
    const d = article('d', { relevance: 8, publishedAt: new Date(SLOT_TIME.getTime() - 1 * DAY) });
    const three = [slot(1), slot(2), slot(3), slot(4)];
    const pb = playbook({ timelyShare: 1 });
    const forward = pickArticles(three, [a, b, c, d], pb, policy);
    const backward = pickArticles(three, [d, c, b, a], pb, policy);
    expect(three.map((s) => idOf(forward, s.key))).toEqual(['a', 'c', 'd', 'b']);
    expect(three.map((s) => idOf(backward, s.key))).toEqual(['a', 'c', 'd', 'b']);
  });

  it('serves the slots in time order whatever the order they are given in', () => {
    const picks = pickArticles(
      [slot(2), slot(1)],
      [article('lo', { relevance: 6 }), article('hi', { relevance: 9 })],
      playbook({ timelyShare: 1 }),
      policy,
    );
    expect(idOf(picks, '2026-12-12#1')).toBe('hi');
    expect(idOf(picks, '2026-12-12#2')).toBe('lo');
  });
});

describe('pickArticles - dating', () => {
  it('flags an article older than datingAfterDays at the slot time and gives its year', () => {
    const at = new Date('2026-12-12T03:00:00Z');
    const oldNews = article('old', { publishedAt: new Date('2026-12-04T02:00:00Z') }); // 8 days + 1 h
    const edge = article('edge', { publishedAt: new Date('2026-12-05T03:00:00Z') }); // exactly 7 days
    const ancient = article('ancient', {
      publishedAt: new Date('2019-05-03T00:00:00Z'),
      timeliness: 'evergreen',
    });
    const s = { key: '2026-12-12#1', at, windowIndex: 0 };
    const pick = (a: PlannableArticle) =>
      pickArticles([s], [a], playbook({ timelyShare: a.timeliness === 'timely' ? 1 : 0 }), policy).get(s.key);
    expect(pick(oldNews)).toMatchObject({ mustStateDate: true, publishedYear: 2026 });
    expect(pick(edge)).toMatchObject({ mustStateDate: false, publishedYear: 2026 });
    expect(pick(ancient)).toMatchObject({ mustStateDate: true, publishedYear: 2019 });
  });

  it('measures the age against the slot, not against the clock', () => {
    const published = new Date('2026-12-10T00:00:00Z');
    const a = article('a', { publishedAt: published });
    const soon = { key: '2026-12-12#1', at: new Date('2026-12-12T03:00:00Z'), windowIndex: 0 };
    const later = { key: '2026-12-20#1', at: new Date('2026-12-20T03:00:00Z'), windowIndex: 0 };
    expect(pickArticles([soon], [a], playbook(), policy).get(soon.key)?.mustStateDate).toBe(false);
    expect(pickArticles([later], [a], playbook(), policy).get(later.key)?.mustStateDate).toBe(true);
  });
});

describe('pickArticles - rotation and experiments', () => {
  it('rotates format, hook style and template by slot number', () => {
    const five = [1, 2, 3, 4, 5].map((n) => slot(n));
    const candidates = ['a', 'b', 'c', 'd', 'e'].map((id) => article(id));
    const picks = pickArticles(five, candidates, playbook({ timelyShare: 1 }), policy);
    const at = (n: number) => picks.get(`2026-12-12#${n}`);
    expect(five.map((s) => picks.get(s.key)?.format)).toEqual([
      'news-brief',
      'explainer',
      'listicle',
      'quote',
      'news-brief',
    ]);
    expect(at(1)?.hookStyle).toBe('question');
    expect(at(5)?.hookStyle).toBe('direct');
    expect(five.map((s) => picks.get(s.key)?.imageTemplate)).toEqual([
      'headline-card',
      'quote-card',
      'headline-card',
      'quote-card',
      'headline-card',
    ]);
  });

  it('keeps the rotation of a slot when earlier slots were filtered out', () => {
    const picks = pickArticles([slot(3)], [article('a')], playbook(), policy);
    expect(picks.get('2026-12-12#3')).toMatchObject({ format: 'listicle', hookStyle: 'surprising-fact' });
  });

  it('falls back to every value when a playbook list is empty', () => {
    const picks = pickArticles(
      [slot(1)],
      [article('a')],
      playbook({ formats: [], hookStyles: [], imageTemplates: [] }),
      policy,
    );
    expect(picks.get('2026-12-12#1')).toMatchObject({
      format: 'news-brief',
      hookStyle: 'question',
      imageTemplate: 'headline-card',
    });
  });

  it('alternates the arm of one experiment by slot key, also across days', () => {
    const pb = playbook({ experiments: [{ name: 'hook', arms: ['a', 'b'] }], timelyShare: 1 });
    const arms = (date: string, count: number) => {
      const day = Array.from({ length: count }, (_, i) => slot(i + 1, date));
      const picks = pickArticles(
        day,
        day.map((_, i) => article(`${date}-${i}`)),
        pb,
        policy,
      );
      return day.map((s) => picks.get(s.key)?.experimentArm);
    };
    const first = arms('2026-12-12', 4);
    expect(first[0]).not.toBe(first[1]);
    expect(first[0]).toBe(first[2]);
    expect(first[1]).toBe(first[3]);
    expect(arms('2026-12-12', 4)).toEqual(first);
    // A page with one post a day sees both arms over two days.
    expect(new Set([arms('2026-12-12', 1)[0], arms('2026-12-13', 1)[0]]).size).toBe(2);
  });

  it('gives null without experiments', () => {
    const picks = pickArticles([slot(1)], [article('a')], playbook(), policy);
    expect(picks.get('2026-12-12#1')?.experimentArm).toBeNull();
  });
});

describe('profilePlaybook', () => {
  const profile = PageProfileSchema.parse({
    facebookPageId: '123456789',
    name: 'Trang',
    niche: 'tin tức',
    persona: 'p',
    voiceRules: ['ngắn gọn'],
    sources: [{ kind: 'rss', url: 'https://example.com/feed.xml' }],
    postingWindows: [{ start: '09:00', end: '11:00' }],
    postsPerDay: 2,
    imageTemplates: ['quote-card', 'unknown-card', 'quote-card', 'headline-card'],
    content: { timelyShare: 0.25, formats: ['quote', 'explainer'], hookStyles: ['direct'] },
  });

  it('derives the playbook from the profile', () => {
    expect(profilePlaybook(profile)).toEqual({
      version: null,
      timelyShare: 0.25,
      formats: ['quote', 'explainer'],
      hookStyles: ['direct'],
      imageTemplates: ['quote-card', 'headline-card'],
      experiments: [],
      notes: [],
    });
  });

  it('does not share its lists with the profile', () => {
    const playbookOf = profilePlaybook(profile);
    playbookOf.formats.push('listicle');
    expect(profile.content.formats).toEqual(['quote', 'explainer']);
  });

  it('serves the playbook of a known page and null for an unknown one', async () => {
    const provider = profilePlaybookProvider(new Map([[asPageId('trang'), profile]]));
    expect(await provider.latest(asPageId('trang'))).toEqual(profilePlaybook(profile));
    expect(await provider.latest(asPageId('khac'))).toBeNull();
  });
});
