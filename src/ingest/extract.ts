// Article page -> clean text and metadata. The HTML is untrusted: jsdom runs no scripts and loads nothing.
import { Readability } from '@mozilla/readability';
import { JSDOM, VirtualConsole } from 'jsdom';

import { parseLooseDate } from './dates.js';
import type { ExtractResult } from './types.js';
import { normalizeUrl } from './url.js';

const MAX_AUTHOR_CHARS = 200;
// A longer text is a container that merely has "date" or "time" in its class, not a date label.
const MAX_DATE_LABEL_CHARS = 100;

const ARTICLE_TYPE = /(Article|Posting)$|^Report$/;
const DATE_META_NAMES = ['pubdate', 'publishdate', 'date', 'dc.date'];
// Parts of a page whose dates belong to something else than the article.
const FOREIGN = 'aside, nav, [class*="comment" i], [id*="comment" i], [class*="related" i], [id*="related" i]';
const BLOCK_TAGS = new Set(
  (
    'ADDRESS ARTICLE ASIDE BLOCKQUOTE BR CAPTION DD DIV DL DT FIGCAPTION FIGURE FOOTER H1 H2 H3 H4 H5 H6 ' +
    'HEADER HR LI MAIN NAV OL P PRE SECTION TABLE TD TH TR UL'
  ).split(' '),
);

type JsonObject = Record<string, unknown>;

/** Every object of every JSON-LD block (`@graph` and nested ones included), parents first. */
function jsonLdObjects(document: Document): JsonObject[] {
  const objects: JsonObject[] = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    let root: unknown;
    try {
      root = JSON.parse(script.textContent ?? '');
    } catch {
      continue;
    }
    // A stack, not recursion: the nesting depth is up to the page.
    const stack = [root];
    while (stack.length > 0) {
      const value = stack.pop();
      if (typeof value !== 'object' || value === null) continue;
      if (!Array.isArray(value)) objects.push(value as JsonObject);
      for (const child of Object.values(value).reverse()) stack.push(child);
    }
  }
  return objects;
}

function hasType(object: JsonObject, matches: RegExp): boolean {
  return [object['@type']].flat().some((type) => typeof type === 'string' && matches.test(type));
}

function oneLine(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.replace(/\s+/g, ' ').trim().normalize('NFC') || null;
}

function authorName(author: unknown): string | null {
  for (const entry of [author].flat()) {
    const name = oneLine(
      typeof entry === 'object' && entry !== null ? (entry as JsonObject).name : entry,
    );
    if (name !== null) return name;
  }
  return null;
}

function metaContent(document: Document, attribute: string, value: string): string[] {
  return [...document.querySelectorAll('meta')]
    .filter((meta) => meta.getAttribute(attribute)?.toLowerCase() === value.toLowerCase())
    .map((meta) => meta.getAttribute('content')?.trim() ?? '')
    .filter((content) => content !== '');
}

function canonicalUrl(document: Document, url: string): string {
  const declared =
    document.querySelector('link[rel~="canonical" i]')?.getAttribute('href')?.trim() ||
    metaContent(document, 'property', 'og:url')[0];
  if (declared !== undefined) {
    try {
      return normalizeUrl(declared, url);
    } catch {
      // Not an http(s) URL: the fetched one stands.
    }
  }
  return normalizeUrl(url);
}

function articleArea(document: Document): Element | null {
  const heading = document.querySelector('h1');
  const around = heading?.closest('article, main');
  if (around) return around;
  const articles = document.querySelectorAll('article');
  // Several `article` elements away from the heading are teaser cards.
  const found =
    document.querySelector('main') ?? (articles.length === 1 ? (articles[0] ?? null) : null);
  if (found) return found;
  // A plain layout: the box that holds the heading, a `header` around it being part of the story.
  let box = heading?.parentElement ?? null;
  if (box?.matches('header')) box = box.parentElement;
  return box && box !== document.body && box !== document.documentElement ? box : null;
}

/** An `article` inside the area is a card or a comment, unless most of the area's text is in it. */
function isCard(element: Element, area: Element): boolean {
  const length = (node: Element) => node.textContent?.length ?? 0;
  return element.matches('article') && length(element) <= length(area) / 2;
}

/**
 * On a plain layout (no `article`/`main` around the heading) the area is the page wrapper, which also
 * holds the site's `header`: one that comes before the heading without holding it is not the story's.
 */
function isSiteHeader(element: Element, area: Element): boolean {
  if (!element.matches('header') || area.closest('article, main')) return false;
  const heading = area.querySelector('h1');
  if (!heading || element.contains(heading)) return false;
  return Boolean(element.compareDocumentPosition(heading) & element.DOCUMENT_POSITION_FOLLOWING);
}

/** Looks at the element and its ancestors below the article area (or the body). */
function isForeign(element: Element, area: Element | null): boolean {
  const within = area?.contains(element) ? area : null;
  const stop = within ?? element.ownerDocument.body;
  for (let node: Element | null = element; node && node !== stop; node = node.parentElement) {
    if (node.matches(FOREIGN)) return true;
    // A `footer` is the article's own only when it is written inside one.
    if (node.matches('footer') && !(within && node.closest('article'))) return true;
    // Outside the article, `header` is the site's.
    if (within ? isCard(node, within) : node.matches('header')) return true;
    if (within && isSiteHeader(node, within)) return true;
  }
  return false;
}

function visibleText(node: Node): string {
  if (node.nodeType === node.TEXT_NODE) return node.textContent ?? '';
  if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.nodeName)) return '';
  return [...node.childNodes].map(visibleText).join(' ');
}

/** Date strings of the page, best source first. */
function* dateCandidates(document: Document, articles: JsonObject[]): Generator<string> {
  for (const article of articles) {
    if (typeof article.datePublished === 'string') yield article.datePublished;
  }
  yield* metaContent(document, 'property', 'article:published_time');
  yield* metaContent(document, 'name', 'article:published_time');
  yield* metaContent(document, 'itemprop', 'datePublished');
  for (const name of DATE_META_NAMES) yield* metaContent(document, 'name', name);

  const area = articleArea(document);
  if (area) {
    for (const time of area.querySelectorAll('time[datetime]')) {
      if (!isForeign(time, area)) yield time.getAttribute('datetime') ?? '';
    }
  }

  const labels = [
    ...document.querySelectorAll(
      ['class', 'id']
        .flatMap((attr) => ['date', 'time', 'publish'].map((word) => `body [${attr}*="${word}" i]`))
        .join(', '),
    ),
  ];
  const inArea = (element: Element) => Number(area?.contains(element) ?? false);
  labels.sort((a, b) => inArea(b) - inArea(a));
  for (const label of labels) {
    if (label.closest('script, style, template, [hidden]') || isForeign(label, area)) continue;
    const text = visibleText(label).replace(/\s+/g, ' ').trim();
    if (text.length <= MAX_DATE_LABEL_CHARS) yield text;
  }
}

/** One line per block element of the article, blank lines between them. */
function paragraphs(root: Node): string {
  let out = '';
  const visit = (node: Node) => {
    if (node.nodeType === node.TEXT_NODE) {
      out += (node.textContent ?? '').replace(/\s+/g, ' ');
      return;
    }
    const edge = BLOCK_TAGS.has(node.nodeName) ? '\n' : '';
    out += edge;
    node.childNodes.forEach(visit);
    out += edge;
  };
  visit(root);
  return out
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n\n')
    .normalize('NFC');
}

export function extractArticle(
  html: string,
  opts: {
    url: string;
    minTextChars: number;
    timeZone: string;
    hint?: { title?: string | null; publishedAt?: Date | null };
    now?: Date;
  },
): ExtractResult {
  const { window } = new JSDOM(html, { url: opts.url, virtualConsole: new VirtualConsole() });
  try {
    const { document } = window;
    const objects = jsonLdObjects(document);
    if (objects.some((o) => String(o.isAccessibleForFree).toLowerCase() === 'false')) {
      return { ok: false, reason: 'paywalled' };
    }

    // Readability rewrites the document it is given.
    const readable = new Readability<Node>(document.cloneNode(true) as Document, {
      serializer: (node) => node,
    }).parse();
    if (!readable?.content) return { ok: false, reason: 'not-article' };

    // A page may also describe other things (comments, videos) with their own dates.
    const articles = [
      ...objects.filter((o) => hasType(o, ARTICLE_TYPE)),
      ...objects.filter((o) => hasType(o, /WebPage$/)),
    ];
    const first = (read: (article: JsonObject) => string | null) =>
      articles.map(read).find((value) => value !== null) ?? null;

    const title =
      first((a) => oneLine(a.headline)) ??
      oneLine(metaContent(document, 'property', 'og:title')[0]) ??
      oneLine(readable.title) ??
      oneLine(opts.hint?.title);
    if (title === null) return { ok: false, reason: 'not-article' };

    const text = paragraphs(readable.content);
    if (text.length < opts.minTextChars) return { ok: false, reason: 'too-short' };

    const author =
      first((a) => authorName(a.author)) ??
      oneLine(metaContent(document, 'name', 'author')[0]) ??
      oneLine(readable.byline);

    const parse = (value: string) =>
      parseLooseDate(value, { timeZone: opts.timeZone, now: opts.now });
    let publishedAt: Date | null = null;
    for (const value of dateCandidates(document, articles)) {
      publishedAt = parse(value);
      if (publishedAt) break;
    }
    const hinted = opts.hint?.publishedAt;
    if (!publishedAt && hinted && !Number.isNaN(hinted.getTime())) {
      publishedAt = parse(hinted.toISOString());
    }

    const lang = document.documentElement.getAttribute('lang')?.trim() ?? '';
    return {
      ok: true,
      article: {
        url: opts.url,
        canonicalUrl: canonicalUrl(document, opts.url),
        title,
        author: author?.slice(0, MAX_AUTHOR_CHARS).trim() ?? null,
        publishedAt,
        dateUnknown: publishedAt === null,
        language: /^[a-z]{2,3}(?=$|[-_])/i.exec(lang)?.[0].toLowerCase() ?? null,
        text,
      },
    };
  } finally {
    window.close();
  }
}
