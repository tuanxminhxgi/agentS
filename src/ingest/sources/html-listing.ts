// HTML listing pages read by CSS selector. The HTML is untrusted: jsdom runs no scripts and loads nothing.
import { JSDOM, VirtualConsole } from 'jsdom';

import { parseLooseDate } from '../dates.js';
import type { CandidateLink } from '../types.js';
import { SourceParseError } from './collect.js';
import { resolveUrl } from './feed.js';

/** The first match inside the item; the item itself counts, so `item` may be the link. */
function pick(item: Element, selector: string | undefined): Element | null {
  if (selector === undefined) return null;
  return item.matches(selector) ? item : item.querySelector(selector);
}

function cleanText(element: Element | null): string | null {
  return element?.textContent?.replace(/\s+/g, ' ').trim() || null;
}

export function parseListing(
  html: string,
  baseUrl: string,
  selectors: { item: string; link: string; title?: string; date?: string },
  opts: { timeZone: string; now?: Date },
): CandidateLink[] {
  const { window } = new JSDOM(html, { virtualConsole: new VirtualConsole() });
  try {
    for (const selector of [selectors.item, selectors.link, selectors.title, selectors.date]) {
      if (selector === undefined) continue;
      try {
        window.document.querySelector(selector);
      } catch {
        throw new SourceParseError(`invalid CSS selector: ${selector}`);
      }
    }

    const links = new Map<string, CandidateLink>();
    for (const item of window.document.querySelectorAll(selectors.item)) {
      const url = resolveUrl(pick(item, selectors.link)?.getAttribute('href'), baseUrl);
      if (url === null || links.has(url)) continue;
      const date = pick(item, selectors.date);
      links.set(url, {
        url,
        title: cleanText(pick(item, selectors.title)),
        publishedAt:
          parseLooseDate(date?.getAttribute('datetime'), opts) ??
          parseLooseDate(cleanText(date), opts),
      });
    }
    return [...links.values()];
  } finally {
    window.close();
  }
}
