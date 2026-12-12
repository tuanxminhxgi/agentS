// Article picker: pure. Gives each slot the best unused article, with the playbook's timely/evergreen mix.
import type { SensitivityFlag } from '../ingest/types.js';
import {
  HOOK_STYLES,
  IMAGE_TEMPLATES,
  POST_FORMATS,
  type HookStyle,
  type ImageTemplateId,
  type PlannableArticle,
  type Playbook,
  type PostFormat,
  type Slot,
} from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SlotPick {
  slot: Slot;
  article: PlannableArticle;
  mustStateDate: boolean;
  publishedYear: number;
  format: PostFormat;
  hookStyle: HookStyle;
  imageTemplate: ImageTemplateId;
  experimentArm: string | null;
}

/** `YYYY-MM-DD#<n>` -> n, or null when the key has another shape. */
function slotNumber(key: string): number | null {
  const match = /#(\d+)$/.exec(key);
  return match === null ? null : Number(match[1]);
}

/** Days since 1970-01-01 of the date part of a slot key; 0 when there is none. */
function slotDay(key: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})#/.exec(key);
  if (match === null) return 0;
  return Math.floor(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS);
}

/** Item `number - 1` of the list, wrapping around. An empty list falls back to `all`. */
function rotate<T>(list: readonly T[], all: readonly T[], number: number): T {
  const source = list.length > 0 ? list : all;
  const item = source[(((number - 1) % source.length) + source.length) % source.length];
  if (item === undefined) throw new Error('rotate: empty list');
  return item;
}

/** Best first: relevance, then the more recent, then id so the order is total. */
function byRank(a: PlannableArticle, b: PlannableArticle): number {
  return (
    b.relevance - a.relevance ||
    b.publishedAt.getTime() - a.publishedAt.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * How many of `total` slots ask for a timely article: `round(total * timelyShare)`, halves up
 * (0.6 and 3 slots -> 2).
 */
function timelyCount(total: number, share: number): number {
  const wanted = Math.round(Number((total * Math.min(1, Math.max(0, share))).toFixed(6)));
  return Math.min(total, wanted);
}

/**
 * Picks one article per slot (`null` when none is left).
 *
 * - Never picked: an article with a sensitivity flag outside `sensitivityAllowed`, or without a valid
 *   publication date. One article fills at most one slot.
 * - `round(slots * timelyShare)` slots ask for a timely article, spread evenly with the timely ones
 *   first; the rest ask for evergreen. A slot with no article of its kind takes the best of the other.
 * - Best = higher relevance, then more recent, then smaller id. Slots are served in time order.
 * - `mustStateDate` is true when the article is older than `datingAfterDays` at the slot time;
 *   `publishedYear` is the UTC year of the publication date.
 * - Format, hook style and image template rotate through the playbook lists by slot number (an empty
 *   list falls back to every value). The experiment arm rotates by slot key (day and number), so a page
 *   with one post a day still sees every arm; only the first experiment with arms is used.
 */
export function pickArticles(
  slots: Slot[],
  candidates: PlannableArticle[],
  playbook: Playbook,
  policy: { sensitivityAllowed: SensitivityFlag[]; datingAfterDays: number },
): Map<string, SlotPick | null> {
  const allowed = new Set<SensitivityFlag>(policy.sensitivityAllowed);
  const pool = candidates
    .filter(
      (article) =>
        !Number.isNaN(article.publishedAt.getTime()) &&
        article.sensitivity.every((flag) => allowed.has(flag)),
    )
    .sort(byRank);
  const ordered = [...slots].sort(
    (a, b) => a.at.getTime() - b.at.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

  const timely = timelyCount(ordered.length, playbook.timelyShare);
  const total = ordered.length;
  const chosen = new Map<string, PlannableArticle>();
  const used = new Set<string>();
  const take = (slot: Slot, kind: 'timely' | 'evergreen' | null) => {
    const article = pool.find(
      (item) => !used.has(item.id) && (kind === null || item.timeliness === kind),
    );
    if (article === undefined) return;
    used.add(article.id);
    chosen.set(slot.key, article);
  };

  // First the slots get an article of the kind they ask for, then the rest take anything left.
  ordered.forEach((slot, i) => {
    const wantsTimely = Math.ceil(((i + 1) * timely) / total) > Math.ceil((i * timely) / total);
    take(slot, wantsTimely ? 'timely' : 'evergreen');
  });
  for (const slot of ordered) if (!chosen.has(slot.key)) take(slot, null);

  const experiment = playbook.experiments.find((item) => item.arms.length > 0);
  const picks = new Map<string, SlotPick | null>();
  ordered.forEach((slot, i) => {
    const article = chosen.get(slot.key);
    if (article === undefined) {
      picks.set(slot.key, null);
      return;
    }
    const number = slotNumber(slot.key) ?? i + 1;
    const ageDays = (slot.at.getTime() - article.publishedAt.getTime()) / DAY_MS;
    picks.set(slot.key, {
      slot,
      article,
      mustStateDate: ageDays > policy.datingAfterDays,
      publishedYear: article.publishedAt.getUTCFullYear(),
      format: rotate(playbook.formats, POST_FORMATS, number),
      hookStyle: rotate(playbook.hookStyles, HOOK_STYLES, number),
      imageTemplate: rotate(playbook.imageTemplates, IMAGE_TEMPLATES, number),
      experimentArm:
        experiment === undefined
          ? null
          : rotate(experiment.arms, experiment.arms, slotDay(slot.key) + number),
    });
  });
  return picks;
}
