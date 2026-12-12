import type { PageContentPolicy } from '../core/config/page-schema.js';
import type { BriefContent, WriterOutput } from './types.js';

/** `#CamelCase`: strip `#` and punctuation, upper-case the first letter of every word, keep the rest. */
function normaliseHashtag(raw: string): string | null {
  const words = raw
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
    .map((word) => {
      const [first = '', ...rest] = [...word];
      return first.toLocaleUpperCase('vi') + rest.join('');
    });
  return words.length === 0 ? null : `#${words.join('')}`;
}

function buildHashtags(out: WriterOutput, policy: PageContentPolicy): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of [...policy.hashtags.always, ...out.hashtags]) {
    const tag = normaliseHashtag(raw);
    if (tag === null) continue;
    const key = tag.toLocaleLowerCase('vi');
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags.slice(0, policy.hashtags.max);
}

/**
 * Final caption: text, blank line, hashtags, `Nguồn: <sourceName>`, the source URL when the page
 * links to sources, and the AI-image label when the image is AI generated. URLs the writer put in
 * the text stay (the `links` guard rejects them).
 */
export function assembleCaption(
  out: WriterOutput,
  brief: BriefContent,
  policy: PageContentPolicy,
  image: { aiGenerated: boolean; aiLabel: string },
): string {
  const tail: string[] = [];
  const tags = buildHashtags(out, policy);
  if (tags.length > 0) tail.push(tags.join(' '));
  tail.push(`Nguồn: ${brief.sourceName.replace(/\s+/g, ' ').trim()}`);
  if (policy.links === 'source') tail.push(brief.sourceUrl);
  if (image.aiGenerated && image.aiLabel.trim() !== '') tail.push(image.aiLabel.trim());

  return `${out.text.trim()}\n\n${tail.join('\n')}`.normalize('NFC');
}
