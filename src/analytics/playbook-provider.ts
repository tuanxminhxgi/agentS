// The DB playbook merged over the page profile. A playbook can narrow what the profile allows,
// never widen it.
import type { AppConfig } from '../core/config/app-schema.js';
import type { LoadedConfig } from '../core/config/loader.js';
import type { PageProfile } from '../core/config/page-schema.js';
import type { PageId } from '../core/ids.js';
import { withContext, type Logger } from '../core/logger.js';
import type { Db } from '../db/connection.js';
import { latestPlaybook } from '../db/repositories/playbooks.js';
import { profilePlaybook } from '../pipeline/playbook.js';
import {
  HOOK_STYLES,
  IMAGE_TEMPLATES,
  POST_FORMATS,
  type Playbook,
  type PlaybookProvider,
} from '../pipeline/types.js';
import { PlaybookDocumentSchema } from './playbook-schema.js';
import { EXPERIMENT_ATTRIBUTES, type ExperimentAttribute } from './types.js';

type PlaybookSource = Pick<PageProfile, 'imageTemplates' | 'content'>;

export function playbookFromDocument(
  profile: PlaybookSource,
  row: { version: number; content: unknown },
  opts: { maxExperiments: number; logger?: Logger },
): Playbook {
  const base = profilePlaybook(profile);
  const parsed = PlaybookDocumentSchema.safeParse(row.content);
  if (!parsed.success) {
    opts.logger?.warn(
      { version: row.version, paths: parsed.error.issues.map((issue) => issue.path.join('.')) },
      'stored playbook is invalid; using the profile',
    );
    return base;
  }
  const doc = parsed.data;

  // The picker treats an empty profile list as "every value", so that is what the profile allows.
  const orAll = <T>(list: T[], all: readonly T[]): readonly T[] => (list.length > 0 ? list : all);
  const allowed = {
    format: orAll(base.formats, POST_FORMATS),
    hookStyle: orAll(base.hookStyles, HOOK_STYLES),
    imageTemplate: orAll(base.imageTemplates, IMAGE_TEMPLATES),
  } satisfies Record<ExperimentAttribute, readonly string[]>;

  const dropped: string[] = [];
  const narrow = <T extends string>(
    field: string,
    wanted: T[] | null,
    permitted: readonly T[],
    fallback: T[],
  ): T[] => {
    if (wanted === null) return fallback;
    if (wanted.every((value) => permitted.includes(value))) return wanted;
    dropped.push(field);
    return fallback;
  };

  const formats = narrow('formats', doc.formats, allowed.format, base.formats);
  const hookStyles = narrow('hookStyles', doc.hookStyles, allowed.hookStyle, base.hookStyles);
  const imageTemplates = narrow(
    'imageTemplates',
    doc.imageTemplates,
    allowed.imageTemplate,
    base.imageTemplates,
  );

  const experiments = doc.experiments
    .filter(({ name, attribute, arms }) => {
      const permitted: readonly string[] = allowed[attribute];
      const ok = arms.every((arm) => permitted.includes(arm));
      if (!ok) dropped.push(`experiments.${name}`);
      return ok;
    })
    .map(({ name, arms, attribute }) => ({ name, arms, attribute }));
  for (const { name } of experiments.slice(opts.maxExperiments)) dropped.push(`experiments.${name}`);

  if (dropped.length > 0) {
    opts.logger?.warn(
      { version: row.version, dropped },
      'playbook values outside what is allowed were dropped',
    );
  }

  return {
    version: String(row.version),
    timelyShare: doc.timelyShare ?? base.timelyShare,
    formats,
    hookStyles,
    imageTemplates,
    experiments: experiments.slice(0, opts.maxExperiments),
    notes: [
      ...doc.doMore.map((line) => `Làm nhiều hơn: ${line}`),
      ...doc.doLess.map((line) => `Làm ít hơn: ${line}`),
    ],
  };
}

/** The attribute an experiment of a DB playbook varies; null for any other playbook or name. */
export function experimentAttribute(playbook: Playbook, name: string): ExperimentAttribute | null {
  const experiment = playbook.experiments.find((item) => item.name === name);
  if (experiment === undefined || !('attribute' in experiment)) return null;
  return EXPERIMENT_ATTRIBUTES.find((attribute) => attribute === experiment.attribute) ?? null;
}

/** Reads the newest stored version on every call; without one, the profile playbook. */
export function dbPlaybookProvider(
  db: Db,
  profiles: LoadedConfig['pages'],
  app: AppConfig,
  opts: { logger?: Logger } = {},
): PlaybookProvider {
  return {
    async latest(pageId: PageId): Promise<Playbook | null> {
      const profile = profiles.get(pageId);
      if (profile === undefined) return null;
      const row = await latestPlaybook(db, pageId);
      if (row === undefined) return profilePlaybook(profile);
      return playbookFromDocument(profile, row, {
        maxExperiments: app.analytics.analyst.maxExperiments,
        ...(opts.logger && {
          logger: withContext(opts.logger, { pageId, stage: 'analytics.playbook' }),
        }),
      });
    },
  };
}
