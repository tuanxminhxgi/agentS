// Deterministic caption guards. Pure functions: no LLM, no DB, no network.
// Every rule returns the findings it has; `runGuards` runs all of them (no early exit).

import type { PipelineConfig } from '../core/config/app-schema.js';
import type { PageContentPolicy } from '../core/config/page-schema.js';
import { findNearDuplicate, normalizeForFingerprint, simhash64 } from '../ingest/dedupe.js';
import type { BriefContent, GuardFinding, GuardReport } from './types.js';

export interface GuardInput {
  /** The whole caption: body + hashtag line + credit line + optional AI label line. */
  caption: string;
  /** The caption without hashtags, credit and label lines. */
  body: string;
  hashtags: string[];
  brief: Pick<
    BriefContent,
    'mustStateDate' | 'publishedYear' | 'sourceName' | 'sourceUrl' | 'keyFacts'
  >;
  /** The source article body; key-fact passages are compared as well. */
  sourceText: string;
  policy: PageContentPolicy;
  bannedTopics: string[];
  guards: PipelineConfig['guards'];
  recent: { draftId: string; caption: string; fingerprint: string | null }[];
  image: { aiGenerated: boolean; aiLabel: string };
}

const FINGERPRINT = /^[0-9a-f]{16}$/i;
const QUOTE_EXEMPT_WORDS = 40;
const OPENING_MIN_WORDS = 3;
const MAX_VERBATIM_FINDINGS = 3;

// ---------------------------------------------------------------------------------------------
// Text helpers

/**
 * NFC + lower case. Diacritics are kept: `ma túy` and `ma tuy` are different words. The two
 * accepted tone placements of a final `oa`, `oe`, `uy` (`túy` / `tuý`) fold to the same word.
 */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .toLowerCase()
    .replace(/o([̣̀́̃̉])([ae])(?![\p{L}\p{M}])/gu, 'o$2$1')
    .replace(/u([̣̀́̃̉])y(?![\p{L}\p{M}])/gu, 'uy$1')
    .normalize('NFC');
}

function words(text: string): string[] {
  return normalizeForFingerprint(text).split(' ').filter((word) => word !== '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function creditLine(sourceName: string): string {
  return `Nguồn: ${sourceName}`.normalize('NFC');
}

function squashSpaces(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** The caption with its code-built credit line removed (a source name may look like a domain). */
function withoutCredit(caption: string, sourceName: string): string {
  const credit = squashSpaces(creditLine(sourceName));
  return caption
    .normalize('NFC')
    .split(/\r?\n/u)
    .filter((line) => squashSpaces(line) !== credit)
    .join('\n');
}

function excerpt(text: string, maxWords = 8): string {
  const parts = text.trim().split(/\s+/u);
  return parts.length > maxWords ? `${parts.slice(0, maxWords).join(' ')}…` : parts.join(' ');
}

/** Drops credit, label and hashtag-only lines to get at the prose of a stored caption. */
function bodyOfCaption(caption: string, sourceName: string, aiLabel: string): string {
  const label = squashSpaces(aiLabel.normalize('NFC'));
  return withoutCredit(caption, sourceName)
    .split('\n')
    .filter((line) => {
      const trimmed = squashSpaces(line);
      if (trimmed === label) return false;
      if (/^Nguồn:/u.test(trimmed)) return false;
      return !(trimmed !== '' && trimmed.split(' ').every((token) => token.startsWith('#')));
    })
    .join('\n');
}

/** `simhash64` with three-word shingles; stored in `drafts.fingerprint`. */
export function captionFingerprint(body: string): string {
  return simhash64(body, { shingleWords: 3 });
}

// ---------------------------------------------------------------------------------------------
// length

export function checkLength(body: string, policy: PageContentPolicy): GuardFinding[] {
  const length = [...body.normalize('NFC').trim()].length;
  if (length < policy.minChars) {
    return [
      {
        rule: 'length',
        detail: `The body has ${length} characters; the minimum is ${policy.minChars}. Add ${policy.minChars - length} more.`,
      },
    ];
  }
  if (length > policy.maxChars) {
    return [
      {
        rule: 'length',
        detail: `The body has ${length} characters; the maximum is ${policy.maxChars}. Cut ${length - policy.maxChars}.`,
      },
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// banned

function phrasePattern(phrase: string): RegExp | null {
  const tokens = fold(phrase).split(/\s+/u).filter((token) => token !== '');
  if (tokens.length === 0) return null;
  const inner = tokens.map(escapeRegExp).join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${inner}(?![\\p{L}\\p{N}])`, 'u');
}

function bannedList(bannedTopics: readonly string[], guards: PipelineConfig['guards']): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const entry of [...bannedTopics, ...guards.bannedWords]) {
    const key = squashSpaces(fold(entry));
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    list.push(entry.trim());
  }
  return list;
}

/** Whole-word, case-insensitive, diacritic-sensitive match of each banned word or topic phrase. */
export function checkBanned(
  body: string,
  bannedTopics: readonly string[],
  guards: PipelineConfig['guards'],
): GuardFinding[] {
  const text = fold(body);
  const findings: GuardFinding[] = [];
  for (const entry of bannedList(bannedTopics, guards)) {
    const pattern = phrasePattern(entry);
    if (pattern?.test(text)) {
      findings.push({
        rule: 'banned',
        detail: `The text contains the banned word or topic "${entry}". Remove it or rephrase.`,
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// links

/** `vn` -> `[vV][nN]`: `LINK_PATTERN` has no `i` flag, because letter case matters for unknown TLDs. */
function anyCase(word: string): string {
  return word.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
}

/** TLDs that make a bare domain in any letter case (`ABC.VN`). */
const KNOWN_TLDS = [
  'com', 'net', 'org', 'info', 'biz', 'edu', 'gov', 'io', 'tv', 'app', 'dev', 'xyz', 'vn', 'asia',
  'news', 'online', 'site', 'top', 'club', 'shop', 'store', 'link', 'ly', 'fm', 'me', 'co', 'gle',
  'gg', 'be', 'cc', 'vip', 'bet', 'win', 'live',
].map(anyCase);

/** Any other TLD counts only in lower case, so `TP.HCM` and `rồi.Sau` are not domains. */
const TLD = `(?:${[...KNOWN_TLDS, '[a-z]{2,63}', 'xn--[a-z0-9-]+'].join('|')})`;

const LINK_PATTERN = new RegExp(
  `(?:(?:${anyCase('http')}[sS]?:\\/\\/|${anyCase('www')}\\.)[^\\s<>"“”]+)` +
    '|' +
    '(?<![\\p{L}\\p{N}@._-])(?:[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]*[\\p{L}\\p{N}])?\\.)+' +
    // The second lookahead leaves the local part of an email (`ten.ho@...`) to `checkContact`.
    `${TLD}(?![\\p{L}\\p{N}-])(?![\\p{L}\\p{N}._%+-]*@)(?:[/:?#][^\\s<>"“”]*)?`,
  'gu',
);

function cleanLink(raw: string): string {
  return raw.replace(/[.,;:!?)\]}'"’”»…]+$/u, '');
}

function normalizeLink(raw: string): string {
  return cleanLink(raw)
    .toLowerCase()
    .replace(/^https?:\/\//u, '')
    .replace(/^www\./u, '')
    .replace(/#.*$/u, '')
    .replace(/\/+$/u, '');
}

/** `links: none` allows no URL or bare domain; `links: source` allows only the brief's source URL. */
export function checkLinks(
  caption: string,
  policy: PageContentPolicy,
  brief: Pick<BriefContent, 'sourceName' | 'sourceUrl'>,
): GuardFinding[] {
  const text = withoutCredit(caption, brief.sourceName);
  const allowed = policy.links === 'source' ? normalizeLink(brief.sourceUrl) : null;
  const findings: GuardFinding[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(LINK_PATTERN)) {
    const link = cleanLink(match[0]);
    const key = normalizeLink(link);
    if (seen.has(key)) continue;
    seen.add(key);
    if (allowed !== null && key === allowed) continue;
    findings.push({
      rule: 'links',
      detail:
        allowed === null
          ? `The text contains the link "${link}"; this page publishes no links. Remove it.`
          : `The text contains the link "${link}"; only the source URL ${brief.sourceUrl} is allowed. Remove it.`,
    });
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// contact

const EMAIL_PATTERN = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const NUMBER_RUN = /[+(]?\d(?:[\d ().-]*\d)?\)?/gu;
const MAX_PHONE_GROUPS = 5;

const MOBILE_OR_LANDLINE = /^\(?0\d{1,3}\)?(?:[ .-]?\d{2,4}){2,3}$/u;
const INTERNATIONAL = /^(?:\+|00)\s?84(?:[ .-]?\(?0?\)?)?(?:[ .-]?\d{1,4}){2,4}$/u;
const HOTLINE = /^1[89]00(?:[ .-]?\d{3,4}){1,2}$/u;
const URL_IN_TEXT = /(?:https?:\/\/|www\.)[^\s<>"“”]+/giu;
/** `02.09.2025`, `2-9-2025`: masked so that a following number cannot complete a phone shape. */
const DOTTED_DATE = /(?<![\d.-])\d{1,2}([.-])\d{1,2}\1(?:19|20)\d{2}(?!\d)/gu;

function isPhoneShape(window: string): boolean {
  const digits = window.replace(/\D/gu, '');
  if (INTERNATIONAL.test(window)) {
    const national = digits.replace(/^(?:00)?84/u, '').replace(/^0/u, '');
    return national.length >= 9 && national.length <= 10;
  }
  if (MOBILE_OR_LANDLINE.test(window)) return digits.length >= 10 && digits.length <= 11;
  if (HOTLINE.test(window)) return digits.length >= 8 && digits.length <= 10;
  return false;
}

/** The first phone-like window of a run of digits and separators, or null. */
function findPhone(run: string): string | null {
  const groups = run.split(/\s+/u).filter((group) => group !== '');
  for (let start = 0; start < groups.length; start += 1) {
    for (let end = Math.min(groups.length, start + MAX_PHONE_GROUPS); end > start; end -= 1) {
      // A closing bracket or separator at the end belongs to the sentence, not to the number.
      const window = groups.slice(start, end).join(' ').replace(/[().-]+$/u, '');
      if (isPhoneShape(window)) return window;
    }
  }
  return null;
}

/**
 * Vietnamese phone numbers (`0912 345 678`, `+84 912.345.678`, `(028) 3822 1234`, `1900 1234`) and
 * emails. Years, dates (`3/5/2024`), prices (`1.200.000`) and percentages do not have these shapes.
 */
export function checkContact(
  caption: string,
  brief: Pick<BriefContent, 'sourceName'>,
): GuardFinding[] {
  const text = withoutCredit(caption, brief.sourceName);
  const findings: GuardFinding[] = [];

  for (const match of text.matchAll(EMAIL_PATTERN)) {
    findings.push({
      rule: 'contact',
      detail: `The text contains the email address "${match[0]}". Remove it.`,
    });
  }

  // Numeric ids in URLs are not phone numbers; `checkLinks` judges the URLs themselves.
  const numbers = text.replace(URL_IN_TEXT, ' link ').replace(DOTTED_DATE, ' date ');
  for (const match of numbers.matchAll(NUMBER_RUN)) {
    if (numbers[(match.index ?? 0) + match[0].length] === '%') continue;
    const phone = findPhone(match[0]);
    if (phone !== null) {
      findings.push({
        rule: 'contact',
        detail: `The text contains the phone number "${phone}". Remove it.`,
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// repetition

function openingSentence(body: string): string {
  const text = body.normalize('NFC').trim();
  const end = text.search(/[.!?…]+(?:\s|$)|\n/u);
  return words(end === -1 ? text : text.slice(0, end)).join(' ');
}

/**
 * Fails when the body's simhash is within `repetitionMaxHamming` of a recent caption, or when its
 * opening sentence (at least three words) equals the opening sentence of a recent caption.
 */
export function checkRepetition(
  body: string,
  recent: GuardInput['recent'],
  guards: PipelineConfig['guards'],
  brief: Pick<BriefContent, 'sourceName'>,
  aiLabel: string,
): GuardFinding[] {
  if (words(body).length === 0) return [];
  const findings: GuardFinding[] = [];
  const reported = new Set<string>();

  const fingerprint = captionFingerprint(body);
  const entries = recent.map((entry) => ({
    id: entry.draftId,
    fingerprint:
      entry.fingerprint !== null && FINGERPRINT.test(entry.fingerprint)
        ? entry.fingerprint
        : captionFingerprint(bodyOfCaption(entry.caption, brief.sourceName, aiLabel)),
  }));
  const near = findNearDuplicate(fingerprint, entries, guards.repetitionMaxHamming);
  if (near !== null) {
    reported.add(near.id);
    findings.push({
      rule: 'repetition',
      detail: `The body is nearly identical to the recent draft ${near.id} (distance ${near.distance}). Write it differently.`,
    });
  }

  const opening = openingSentence(body);
  if (opening.split(' ').length >= OPENING_MIN_WORDS) {
    for (const entry of recent) {
      if (reported.has(entry.draftId)) continue;
      const previous = openingSentence(bodyOfCaption(entry.caption, brief.sourceName, aiLabel));
      if (previous === opening) {
        reported.add(entry.draftId);
        findings.push({
          rule: 'repetition',
          detail: `The opening sentence repeats the opening of the recent draft ${entry.draftId}. Start differently.`,
        });
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// old-news-year

export function checkOldNewsYear(
  body: string,
  brief: Pick<BriefContent, 'mustStateDate' | 'publishedYear'>,
): GuardFinding[] {
  if (!brief.mustStateDate) return [];
  const year = String(brief.publishedYear);
  if (new RegExp(`(?<!\\d)${escapeRegExp(year)}(?!\\d)`, 'u').test(body)) return [];
  return [
    {
      rule: 'old-news-year',
      detail: `This is old news: the text must state the year ${year} (for example "Năm ${year}, ...").`,
    },
  ];
}

// ---------------------------------------------------------------------------------------------
// verbatim

/** Words of `body` in runs that a quotation (up to 40 words) separates; long quotes stay in the run. */
function bodySegments(body: string): string[][] {
  const segments: string[][] = [];
  let current: string[] = [];
  let last = 0;
  const quote = /“([^”]*)”|"([^"]*)"/gu;
  const text = body.normalize('NFC');
  for (const match of text.matchAll(quote)) {
    const start = match.index ?? 0;
    current.push(...words(text.slice(last, start)));
    const inner = words(match[1] ?? match[2] ?? '');
    if (inner.length <= QUOTE_EXEMPT_WORDS) {
      segments.push(current);
      current = [];
    } else {
      current.push(...inner);
    }
    last = start + match[0].length;
  }
  current.push(...words(text.slice(last)));
  segments.push(current);
  return segments;
}

/** More than `verbatimMaxWords` consecutive words equal to the source text or a key-fact passage. */
export function checkVerbatim(
  body: string,
  sourceText: string,
  passages: readonly string[],
  guards: PipelineConfig['guards'],
): GuardFinding[] {
  const size = guards.verbatimMaxWords + 1;
  const known = new Set<string>();
  for (const source of [sourceText, ...passages]) {
    const tokens = words(source);
    for (let i = 0; i + size <= tokens.length; i += 1) known.add(tokens.slice(i, i + size).join(' '));
  }
  if (known.size === 0) return [];

  const findings: GuardFinding[] = [];
  for (const tokens of bodySegments(body)) {
    let i = 0;
    while (i + size <= tokens.length) {
      if (!known.has(tokens.slice(i, i + size).join(' '))) {
        i += 1;
        continue;
      }
      let end = i + size;
      while (end < tokens.length && known.has(tokens.slice(end - size + 1, end + 1).join(' '))) end += 1;
      if (findings.length < MAX_VERBATIM_FINDINGS) {
        findings.push({
          rule: 'verbatim',
          detail: `A run of ${end - i} words is copied from the source ("${excerpt(tokens.slice(i, end).join(' '))}"); the limit is ${guards.verbatimMaxWords}. Reword it or put a short quote in quotation marks.`,
        });
      }
      i = end;
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// source-credit

export function checkSourceCredit(
  caption: string,
  brief: Pick<BriefContent, 'sourceName'>,
): GuardFinding[] {
  const credit = squashSpaces(creditLine(brief.sourceName));
  const found = caption
    .normalize('NFC')
    .split(/\r?\n/u)
    .some((line) => squashSpaces(line) === credit);
  return found
    ? []
    : [{ rule: 'source-credit', detail: `The caption must have the line "${credit}".` }];
}

// ---------------------------------------------------------------------------------------------
// hashtags

const HASHTAG_IN_TEXT = /(?<![\p{L}\p{N}&#])#[\p{L}\p{N}_]+/gu;

/** `#CờBạc` -> `cờ bạc`: splits at underscores and lower-to-upper transitions. */
function hashtagWords(tag: string): string {
  const spaced = tag
    .replace(/^#+/u, '')
    .normalize('NFC')
    .replace(/_+/gu, ' ')
    .replace(/(?<=\p{Ll}|\p{N})(?=\p{Lu})/gu, ' ');
  return fold(spaced);
}

export function checkHashtags(
  hashtags: readonly string[],
  body: string,
  policy: PageContentPolicy,
  bannedTopics: readonly string[],
  guards: PipelineConfig['guards'],
): GuardFinding[] {
  const findings: GuardFinding[] = [];
  if (hashtags.length > policy.hashtags.max) {
    findings.push({
      rule: 'hashtags',
      detail: `There are ${hashtags.length} hashtags; the maximum is ${policy.hashtags.max}. Remove ${hashtags.length - policy.hashtags.max}.`,
    });
  }

  const inBody = body.normalize('NFC').match(HASHTAG_IN_TEXT);
  if (inBody !== null) {
    findings.push({
      rule: 'hashtags',
      detail: `The body contains the hashtag ${inBody[0]}; hashtags belong only on the hashtag line. Remove the "#".`,
    });
  }

  const banned = bannedList(bannedTopics, guards);
  for (const tag of hashtags) {
    const spaced = hashtagWords(tag);
    const joined = spaced.replace(/\s+/gu, '');
    const hit = banned.find((entry) => {
      const pattern = phrasePattern(entry);
      return (
        (pattern?.test(spaced) ?? false) || (joined !== '' && joined === fold(entry).replace(/\s+/gu, ''))
      );
    });
    if (hit !== undefined) {
      findings.push({
        rule: 'hashtags',
        detail: `The hashtag ${tag} contains the banned word or topic "${hit}". Remove the hashtag.`,
      });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// ai-label

/** The label line must be present exactly when the image is AI-generated. */
export function checkAiLabel(
  caption: string,
  image: GuardInput['image'],
): GuardFinding[] {
  const present = squashSpaces(caption.normalize('NFC')).includes(
    squashSpaces(image.aiLabel.normalize('NFC')),
  );
  if (image.aiGenerated && !present) {
    return [
      { rule: 'ai-label', detail: `The image is AI-generated; the caption must have the line "${image.aiLabel}".` },
    ];
  }
  if (!image.aiGenerated && present) {
    return [
      { rule: 'ai-label', detail: `The caption has the AI label "${image.aiLabel}" but the image is not AI-generated. Remove the label.` },
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------

export function runGuards(input: GuardInput): GuardReport {
  const findings: GuardFinding[] = [
    ...checkLength(input.body, input.policy),
    ...checkBanned(input.body, input.bannedTopics, input.guards),
    ...checkLinks(input.caption, input.policy, input.brief),
    ...checkContact(input.caption, input.brief),
    ...checkRepetition(input.body, input.recent, input.guards, input.brief, input.image.aiLabel),
    ...checkOldNewsYear(input.body, input.brief),
    ...checkVerbatim(
      input.body,
      input.sourceText,
      input.brief.keyFacts.map((fact) => fact.passage),
      input.guards,
    ),
    ...checkSourceCredit(input.caption, input.brief),
    ...checkHashtags(input.hashtags, input.body, input.policy, input.bannedTopics, input.guards),
    ...checkAiLabel(input.caption, input.image),
  ];
  return { ok: findings.length === 0, findings };
}
