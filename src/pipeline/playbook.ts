// A playbook derived from the page profile. Requirement 05 replaces the provider with the DB playbook.
import type { PageId } from '../core/ids.js';
import type { PageProfile } from '../core/config/page-schema.js';
import { IMAGE_TEMPLATES, type ImageTemplateId, type Playbook, type PlaybookProvider } from './types.js';

type PlaybookSource = Pick<PageProfile, 'imageTemplates' | 'content'>;

const KNOWN_TEMPLATES: readonly string[] = IMAGE_TEMPLATES;

export function profilePlaybook(profile: PlaybookSource): Playbook {
  const imageTemplates = [...new Set(profile.imageTemplates)].filter(
    (id): id is ImageTemplateId => KNOWN_TEMPLATES.includes(id),
  );
  return {
    version: null,
    timelyShare: profile.content.timelyShare,
    formats: [...profile.content.formats],
    hookStyles: [...profile.content.hookStyles],
    imageTemplates,
    experiments: [],
    notes: [],
  };
}

export const profilePlaybookProvider = (
  profiles: ReadonlyMap<PageId, PlaybookSource>,
): PlaybookProvider => ({
  latest(pageId: PageId): Promise<Playbook | null> {
    const profile = profiles.get(pageId);
    return Promise.resolve(profile === undefined ? null : profilePlaybook(profile));
  },
});
