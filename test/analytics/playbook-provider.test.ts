import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  dbPlaybookProvider,
  experimentAttribute,
  playbookFromDocument,
} from '../../src/analytics/playbook-provider.js';
import { AppConfigSchema } from '../../src/core/config/app-schema.js';
import { PageProfileSchema } from '../../src/core/config/page-schema.js';
import { asPageId, type PageId } from '../../src/core/ids.js';
import { createLogger } from '../../src/core/logger.js';
import { upsertPage } from '../../src/db/repositories/pages.js';
import { insertPlaybookVersion } from '../../src/db/repositories/playbooks.js';
import { profilePlaybook } from '../../src/pipeline/playbook.js';
import { hasTestDb, withTestDb } from '../helpers/db.js';

const alpha = asPageId('alpha-news');
const beta = asPageId('beta-tech');

const profileOf = (id: PageId, content: Record<string, unknown> = {}) => ({
  ...PageProfileSchema.parse({
    facebookPageId: '1',
    name: id,
    niche: 'news',
    persona: 'p',
    voiceRules: ['v'],
    sources: [{ kind: 'rss', url: 'https://example.com/rss' }],
    postingWindows: [{ start: '08:00', end: '10:00' }],
    postsPerDay: 1,
    imageTemplates: ['headline-card'],
    content,
  }),
  key: id,
});

const profile = profileOf(alpha, {
  timelyShare: 0.7,
  formats: ['news-brief', 'explainer', 'quote'],
  hookStyles: ['question', 'number', 'direct'],
});

const document = (over: Record<string, unknown> = {}) => ({
  summary: 's',
  doMore: [],
  doLess: [],
  timelyShare: null,
  formats: null,
  hookStyles: null,
  imageTemplates: null,
  experiments: [],
  ...over,
});

const experiment = (name: string, arms: string[], attribute = 'hookStyle') => ({
  name,
  attribute,
  arms,
  hypothesis: 'h',
});

function capture() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({
    level: 'info',
    env: {},
    destination: {
      write: (line: string) => {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  });
  const warnings = () => lines.filter((line) => line.level === 40);
  return { logger, warnings };
}

const merge = (content: unknown, source = profile, maxExperiments = 2) => {
  const { logger, warnings } = capture();
  const playbook = playbookFromDocument(
    source,
    { version: 4, content },
    { maxExperiments, logger },
  );
  return { playbook, warnings: warnings() };
};

describe('playbookFromDocument', () => {
  it('keeps the profile values where the document says null', () => {
    const { playbook, warnings } = merge(document());

    expect(playbook).toEqual({ ...profilePlaybook(profile), version: '4' });
    expect(warnings).toHaveLength(0);
  });

  it('uses lists and a timely share inside the profile', () => {
    const { playbook, warnings } = merge(
      document({ formats: ['quote'], hookStyles: ['number'], timelyShare: 0 }),
    );

    expect(playbook).toMatchObject({ formats: ['quote'], hookStyles: ['number'], timelyShare: 0 });
    expect(warnings).toHaveLength(0);
  });

  it('keeps the profile list when a value is outside it, warning once', () => {
    const { playbook, warnings } = merge(
      document({ formats: ['quote', 'listicle'], imageTemplates: ['quote-card'] }),
    );

    expect(playbook.formats).toEqual(['news-brief', 'explainer', 'quote']);
    expect(playbook.imageTemplates).toEqual(['headline-card']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ version: 4, dropped: ['formats', 'imageTemplates'] });
  });

  it('narrows from every value when the profile list is empty', () => {
    const open = profileOf(alpha, { formats: [] });

    expect(merge(document({ formats: ['listicle'] }), open).playbook.formats).toEqual(['listicle']);
  });

  it('keeps allowed experiments with their attribute and drops the others', () => {
    const { playbook, warnings } = merge(
      document({
        experiments: [
          experiment('not-allowed', ['question', 'quote']),
          experiment('wrong-attribute', ['question', 'number'], 'format'),
          experiment('hook-test', ['question', 'number']),
        ],
      }),
    );

    expect(playbook.experiments).toEqual([
      { name: 'hook-test', arms: ['question', 'number'], attribute: 'hookStyle' },
    ]);
    expect(experimentAttribute(playbook, 'hook-test')).toBe('hookStyle');
    expect(experimentAttribute(playbook, 'not-allowed')).toBeNull();
    expect(experimentAttribute(profilePlaybook(profile), 'hook-test')).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it('drops experiments beyond maxExperiments', () => {
    const content = document({
      experiments: ['one', 'two', 'three'].map((name) => experiment(name, ['question', 'number'])),
    });

    expect(merge(content).playbook.experiments.map((item) => item.name)).toEqual(['one', 'two']);
    expect(merge(content, profile, 0).playbook.experiments).toEqual([]);
  });

  it.each([
    ['an empty object', {}],
    ['an extra key', document({ bannedTopics: [] })],
    ['not an object', 'x'],
  ])('falls back to the profile with a warning for %s', (_name, content) => {
    const { playbook, warnings } = merge(content);

    expect(playbook).toEqual(profilePlaybook(profile));
    expect(warnings).toHaveLength(1);
  });
});

describe.skipIf(!hasTestDb())('dbPlaybookProvider', () => {
  let testDb: Awaited<ReturnType<typeof withTestDb>>;

  const app = AppConfigSchema.parse({});
  const profiles = new Map([
    [alpha, profile],
    [beta, profileOf(beta)],
  ]);
  const provider = () => dbPlaybookProvider(testDb.db, profiles, app);
  const store = (pageId: PageId, content: Record<string, unknown>) =>
    insertPlaybookVersion(testDb.db, pageId, {
      content,
      model: 'm',
      promptVersion: 'analyst-v1',
      runId: null,
      basedOn: {},
    });

  beforeAll(async () => {
    testDb = await withTestDb();
  });
  afterAll(async () => {
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.db.deleteFrom('playbooks').execute();
    for (const id of [alpha, beta]) {
      await upsertPage(testDb.db, { id, fbPageId: null, name: id, niche: 'news' });
    }
  });

  it('returns the profile playbook without a stored version', async () => {
    expect(await provider().latest(alpha)).toEqual(profilePlaybook(profile));
  });

  it('returns the latest version with its notes, reading the DB on every call', async () => {
    const latest = provider();
    await store(alpha, document({ doMore: ['cũ'] }));
    await store(alpha, document({ doMore: ['a', 'b'], doLess: ['c'] }));

    expect(await latest.latest(alpha)).toMatchObject({
      version: '2',
      notes: ['Làm nhiều hơn: a', 'Làm nhiều hơn: b', 'Làm ít hơn: c'],
    });

    await store(alpha, document());

    expect(await latest.latest(alpha)).toMatchObject({ version: '3', notes: [] });
  });

  it('applies the configured experiment limit', async () => {
    const config = AppConfigSchema.parse({ analytics: { analyst: { maxExperiments: 0 } } });
    await store(alpha, document({ experiments: [experiment('t', ['question', 'number'])] }));

    const playbook = await dbPlaybookProvider(testDb.db, profiles, config).latest(alpha);

    expect(playbook?.experiments).toEqual([]);
  });

  it('never returns another page playbook, and null for an unknown page', async () => {
    await store(alpha, document({ doMore: ['alpha only'] }));

    expect(await provider().latest(beta)).toEqual(profilePlaybook(profileOf(beta)));
    expect(await provider().latest(asPageId('gamma-none'))).toBeNull();
  });

  it('logs a warning with the page for an invalid stored row, without throwing', async () => {
    const { logger, warnings } = capture();
    await store(alpha, { nonsense: true });

    const playbook = await dbPlaybookProvider(testDb.db, profiles, app, { logger }).latest(alpha);

    expect(playbook).toEqual(profilePlaybook(profile));
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatchObject({ page_id: 'alpha-news', version: 1 });
  });
});
