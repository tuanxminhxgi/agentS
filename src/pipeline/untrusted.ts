const TAG_PATTERN = /^[a-z_]+$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Wraps untrusted text (article titles, bodies, passages) in one `<tag>` block for a prompt's user
 * message. Inside every value, `<tag` and `</tag` (any case) become `[tag` and `[/tag`, so a value
 * can neither close the block early nor open a second one.
 */
export function dataBlock(
  tag: string,
  fields: ReadonlyArray<readonly [name: string, value: string]>,
): string {
  if (!TAG_PATTERN.test(tag)) {
    throw new TypeError(`dataBlock tag must match ${TAG_PATTERN}, got ${JSON.stringify(tag)}`);
  }
  const opening = new RegExp(`<(/?)${escapeRegExp(tag)}`, 'gi');
  const lines = fields.map(
    ([name, value]) => `${name}: ${value.replace(opening, (_match, slash: string) => `[${slash}${tag}`)}`,
  );
  return [`<${tag}>`, ...lines, `</${tag}>`].join('\n');
}
