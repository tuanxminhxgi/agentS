// Post attribute labels, computed one way so that posts can be compared. Pure.
import { z } from 'zod';

import type { AppConfig } from '../core/config/app-schema.js';
import type { Timeliness } from '../ingest/types.js';
import {
  HOOK_STYLES,
  IMAGE_TEMPLATES,
  POST_FORMATS,
  type HookStyle,
  type ImageTemplateId,
  type Playbook,
  type PostFormat,
} from '../pipeline/types.js';
import { HOUR_BUCKETS, type HourBucket, type LengthBucket, type Objective, type PostAttributes } from './types.js';

/** First local hour of each bucket after `night`, latest first. */
const BUCKET_STARTS: readonly (readonly [number, HourBucket])[] = [
  [22, 'late'],
  [18, 'evening'],
  [14, 'afternoon'],
  [11, 'midday'],
  [6, 'morning'],
];

export function hourBucket(at: Date, timezone: string): HourBucket {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  return BUCKET_STARTS.find(([start]) => hour >= start)?.[1] ?? 'night';
}

export function lengthBucket(chars: number | null): LengthBucket | null {
  if (chars === null) return null;
  if (chars < 500) return 'short';
  return chars < 1000 ? 'medium' : 'long';
}

/** Code points of the NFC form, so composed and decomposed Vietnamese count the same. */
export function captionChars(caption: string): number {
  return [...caption.normalize('NFC')].length;
}

export function objectiveFor(
  app: AppConfig,
  profile: { analytics?: { objective?: Objective | undefined } | undefined },
): Objective {
  return profile.analytics?.objective ?? app.analytics.objective;
}

/** The DB version as a number; null for the profile playbook. */
function versionNumber(version: string | null): number | null {
  return version !== null && /^[1-9]\d*$/.test(version) ? Number(version) : null;
}

export function planningAttributes(
  pick: {
    slot: { at: Date };
    format: PostFormat;
    hookStyle: HookStyle;
    imageTemplate: ImageTemplateId;
    experimentArm: string | null;
    article: { timeliness: Timeliness };
  },
  playbook: Playbook,
  timezone: string,
): PostAttributes {
  const arm = pick.experimentArm;
  const experiment =
    arm === null ? undefined : playbook.experiments.find((item) => item.arms.includes(arm));
  return {
    v: 1,
    format: pick.format,
    hookStyle: pick.hookStyle,
    hourBucket: hourBucket(pick.slot.at, timezone),
    imageTemplate: pick.imageTemplate,
    timeliness: pick.article.timeliness,
    experiment: experiment?.name ?? null,
    // An arm that belongs to no experiment cannot be compared, so it is not recorded.
    experimentArm: experiment === undefined ? null : arm,
    playbookVersion: versionNumber(playbook.version),
  };
}

const PostAttributesSchema = z.strictObject({
  v: z.literal(1),
  format: z.enum(POST_FORMATS),
  hookStyle: z.enum(HOOK_STYLES),
  hourBucket: z.enum(HOUR_BUCKETS),
  imageTemplate: z.enum(IMAGE_TEMPLATES),
  timeliness: z.enum(['timely', 'evergreen']),
  experiment: z.string().nullable(),
  experimentArm: z.string().nullable(),
  playbookVersion: z.int().min(1).nullable(),
});

/** `briefs.attributes` as stored; null for anything else (older briefs hold `{}`). */
export function parsePostAttributes(value: unknown): PostAttributes | null {
  const result = PostAttributesSchema.safeParse(value);
  return result.success ? result.data : null;
}
