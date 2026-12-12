import type { ImageTemplateId } from '../types.js';
import type { Branding, Node, ResolvedBackground } from './backgrounds.js';
import { FONT_FAMILY } from './fonts.js';

export interface TemplateInput {
  size: { width: number; height: number };
  headline: string;
  /** One short supporting line (quote card only); null when there is none. */
  support: string | null;
  branding: Branding;
  pageName: string;
  background: ResolvedBackground;
}

const LINE_HEIGHT = 1.25;
// Average advance of Be Vietnam Pro Bold per em; deliberately on the wide side so a guess errs towards a smaller font.
const BOLD_ADVANCE = 0.62;

/** Number of lines `text` takes in a box `width` wide at `fontSize`, wrapping at spaces. */
export function estimateLines(text: string, fontSize: number, width: number): number {
  const perLine = Math.max(1, Math.floor(width / (fontSize * BOLD_ADVANCE)));
  let lines = 1;
  let used = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let length = word.length;
    if (used > 0 && used + 1 + length <= perLine) {
      used += 1 + length;
      continue;
    }
    if (used > 0) lines += 1;
    while (length > perLine) {
      lines += 1;
      length -= perLine;
    }
    used = length;
  }
  return lines;
}

/** Largest font size (stepping down by 8%) whose wrapped text fits the box, never below `min`. */
export function fitFontSize(
  text: string,
  box: { width: number; height: number },
  limits: { max: number; min: number },
): number {
  let size = limits.max;
  while (size > limits.min) {
    if (estimateLines(text, size, box.width) * size * LINE_HEIGHT <= box.height) break;
    size = Math.max(limits.min, Math.floor(size * 0.92));
  }
  return size;
}

function footer(input: TemplateInput, fontSize: number): Node {
  const { branding, pageName } = input;
  const children: Node[] = [
    { type: 'div', props: { style: { fontSize, fontWeight: 700, color: branding.text }, children: pageName } },
  ];
  if (branding.handle) {
    children.push({
      type: 'div',
      props: { style: { fontSize: Math.round(fontSize * 0.85), fontWeight: 400, color: branding.text }, children: branding.handle },
    });
  }
  return {
    type: 'div',
    props: {
      style: {
        display: 'flex',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        width: '100%',
        borderTop: `4px solid ${branding.secondary}`,
        paddingTop: Math.round(fontSize * 0.6),
      },
      children,
    },
  };
}

function root(input: TemplateInput, pad: number, children: Node[]): Node {
  const { size, background } = input;
  // Positioned elements paint above the others, so without this the stock photo and its overlay would cover the text.
  const content = children.map((child) => ({
    ...child,
    props: { ...child.props, style: { ...child.props.style, position: 'relative' } },
  }));
  return {
    type: 'div',
    props: {
      style: {
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        position: 'relative',
        width: size.width,
        height: size.height,
        boxSizing: 'border-box', // the padding is inside the canvas, not added to it
        padding: pad,
        fontFamily: FONT_FAMILY,
        ...background.style,
      },
      children: [...background.layers, ...content],
    },
  };
}

function textBox(text: string, fontSize: number, input: TemplateInput, weight: 400 | 700, height: number): Node {
  // Stacked accents on capitals (Ẵ, Ổ) rise above the first line box: move the clip edge up, not the text.
  const headroom = Math.round(fontSize * 0.25);
  return {
    type: 'div',
    props: {
      style: {
        display: 'flex',
        width: '100%',
        boxSizing: 'border-box',
        paddingTop: headroom,
        marginTop: -headroom,
        maxHeight: height + headroom,
        overflow: 'hidden',
        fontSize,
        fontWeight: weight,
        lineHeight: LINE_HEIGHT,
        color: input.branding.text,
        wordBreak: 'break-word',
      },
      children: text,
    },
  };
}

function metrics(input: TemplateInput): { pad: number; innerWidth: number; footerSize: number; footerHeight: number; unit: number } {
  const unit = Math.min(input.size.width, input.size.height);
  const pad = Math.round(unit * 0.07);
  const footerSize = Math.max(14, Math.round(unit * 0.034));
  return {
    pad,
    innerWidth: input.size.width - 2 * pad,
    footerSize,
    footerHeight: Math.round(footerSize * 1.25 + footerSize * 0.6 + 4),
    unit,
  };
}

function headlineCard(input: TemplateInput): Node {
  const { pad, innerWidth, footerSize, footerHeight, unit } = metrics(input);
  const accentHeight = Math.round(unit * 0.012);
  const boxHeight = input.size.height - 2 * pad - footerHeight - accentHeight - Math.round(unit * 0.08);
  const fontSize = fitFontSize(input.headline, { width: innerWidth, height: boxHeight }, { max: Math.round(unit * 0.1), min: Math.round(unit * 0.035) });
  return root(input, pad, [
    {
      type: 'div',
      props: { style: { width: Math.round(unit * 0.16), height: accentHeight, backgroundColor: input.branding.secondary } },
    },
    {
      type: 'div',
      props: {
        style: { display: 'flex', flex: 1, alignItems: 'center', width: '100%', minHeight: 0 },
        children: textBox(input.headline, fontSize, input, 700, boxHeight),
      },
    },
    footer(input, footerSize),
  ]);
}

function quoteCard(input: TemplateInput): Node {
  const { pad, innerWidth, footerSize, footerHeight, unit } = metrics(input);
  const markSize = Math.round(unit * 0.2);
  const markHeight = Math.round(markSize * 0.55);
  const supportSize = Math.round(unit * 0.034);
  const supportHeight = input.support ? Math.round(supportSize * LINE_HEIGHT * 3 + unit * 0.03) : 0;
  const boxHeight = input.size.height - 2 * pad - footerHeight - markHeight - supportHeight - Math.round(unit * 0.08);
  const fontSize = fitFontSize(input.headline, { width: innerWidth, height: boxHeight }, { max: Math.round(unit * 0.085), min: Math.round(unit * 0.035) });
  const body: Node[] = [
    {
      type: 'div',
      props: {
        style: { display: 'flex', height: markHeight, overflow: 'hidden', fontSize: markSize, lineHeight: 1, fontWeight: 700, color: input.branding.secondary },
        children: '“',
      },
    },
    textBox(input.headline, fontSize, input, 700, boxHeight),
  ];
  if (input.support) {
    body.push({
      type: 'div',
      props: { style: { display: 'flex', width: '100%', marginTop: Math.round(unit * 0.03) }, children: textBox(input.support, supportSize, input, 400, supportHeight) },
    });
  }
  return root(input, pad, [
    { type: 'div', props: { style: { display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center', width: '100%', minHeight: 0 }, children: body } },
    footer(input, footerSize),
  ]);
}

const TEMPLATES: Record<ImageTemplateId, (input: TemplateInput) => Node> = {
  'headline-card': headlineCard,
  'quote-card': quoteCard,
};

export function isTemplateId(value: string): value is ImageTemplateId {
  return Object.hasOwn(TEMPLATES, value);
}

export function buildTemplate(id: ImageTemplateId, input: TemplateInput): Node {
  return TEMPLATES[id](input);
}
