import { z } from 'zod';
import { HOOK_STYLES, IMAGE_TEMPLATES, POST_FORMATS } from '../pipeline/types.js';
import { EXPERIMENT_ATTRIBUTES } from './types.js';

const advice = z.array(z.string().min(1).max(200)).max(5);

const nonEmptyOrNull = <T extends z.ZodType>(item: T) => z.array(item).min(1).nullable();

/**
 * What the analyst returns and what `playbooks.content` holds. It deliberately has no field for
 * banned topics, grounding, dating, guards, the review threshold, autoPublish or posting windows,
 * and every object is strict: a playbook can never change a safety rule. `null` = keep the
 * profile's value.
 */
export const PlaybookDocumentSchema = z.strictObject({
  summary: z.string().min(1).max(500),
  doMore: advice,
  doLess: advice,
  timelyShare: z.number().min(0).max(1).nullable(),
  formats: nonEmptyOrNull(z.enum(POST_FORMATS)),
  hookStyles: nonEmptyOrNull(z.enum(HOOK_STYLES)),
  imageTemplates: nonEmptyOrNull(z.enum(IMAGE_TEMPLATES)),
  experiments: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z0-9-]{1,40}$/, 'expected 1-40 of a-z, 0-9 or "-"'),
        attribute: z.enum(EXPERIMENT_ATTRIBUTES),
        arms: z
          .array(z.string().min(1))
          .min(2)
          .max(3)
          .refine((arms) => new Set(arms).size === arms.length, 'arms must be distinct'),
        hypothesis: z.string().min(1).max(200),
      }),
    )
    .max(5),
});

export type PlaybookDocument = z.infer<typeof PlaybookDocumentSchema>;
