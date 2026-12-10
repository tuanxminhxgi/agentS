import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

import { parse } from 'yaml';
import type { z } from 'zod';

import { asPageId, type PageId } from '../ids.js';
import { AppConfigSchema, type AppConfig } from './app-schema.js';
import { PageProfileSchema, type PageProfile } from './page-schema.js';

interface ConfigIssue {
  file: string;
  path: string;
  message: string;
}

export class ConfigError extends Error {
  readonly issues: ConfigIssue[];

  constructor(issues: ConfigIssue[]) {
    super(issues.map((i) => `${i.file}: ${i.path} - ${i.message}`).join('\n'));
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export interface LoadedConfig {
  app: AppConfig;
  pages: Map<PageId, PageProfile & { key: PageId }>;
}

function toIssue(file: string, message: string, path: PropertyKey[] = []): ConfigIssue {
  return { file, path: path.length > 0 ? path.map(String).join('.') : '(root)', message };
}

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function parseDocument<S extends z.ZodType>(schema: S, text: string, file: string): z.output<S> {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    // The first line says what and where; the rest is a source excerpt.
    const [summary = ''] = (error as Error).message.split('\n');
    throw new ConfigError([toIssue(file, summary.replace(/:$/, ''))]);
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ConfigError(result.error.issues.map((i) => toIssue(file, i.message, i.path)));
  }
  return result.data;
}

export function parsePageProfile(
  key: string,
  text: string,
  file: string,
): PageProfile & { key: PageId } {
  const issues: ConfigIssue[] = [];
  let pageId: PageId | undefined;
  let profile: PageProfile | undefined;

  try {
    pageId = asPageId(key);
  } catch (error) {
    issues.push(toIssue(file, (error as Error).message));
  }
  try {
    profile = parseDocument(PageProfileSchema, text, file);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    issues.push(...error.issues);
  }

  if (pageId === undefined || profile === undefined) throw new ConfigError(issues);
  return { ...profile, key: pageId };
}

export async function loadConfig(dir: string): Promise<LoadedConfig> {
  const root = resolve(dir);
  const label = (path: string) => relative(dirname(root), path);
  const issues: ConfigIssue[] = [];

  async function load<T>(path: string, read: (text: string, file: string) => T) {
    const file = label(path);
    try {
      return read(await readFile(path, 'utf8'), file);
    } catch (error) {
      if (error instanceof ConfigError) {
        issues.push(...error.issues);
      } else {
        const message = isNotFound(error) ? 'file not found' : (error as Error).message;
        issues.push(toIssue(file, message));
      }
      return undefined;
    }
  }

  const app = await load(join(root, 'app.yaml'), (text, file) =>
    parseDocument(AppConfigSchema, text, file),
  );

  const pagesDir = join(root, 'pages');
  let names: string[] = [];
  try {
    names = await readdir(pagesDir);
  } catch (error) {
    // No pages directory means no pages yet, which is valid.
    if (!isNotFound(error)) issues.push(toIssue(label(pagesDir), (error as Error).message));
  }

  const pages: LoadedConfig['pages'] = new Map();
  for (const name of names.sort()) {
    if (!name.endsWith('.yaml') || name.startsWith('_')) continue;
    const page = await load(join(pagesDir, name), (text, file) =>
      parsePageProfile(name.slice(0, -'.yaml'.length), text, file),
    );
    if (page) pages.set(page.key, page);
  }

  if (app === undefined || issues.length > 0) throw new ConfigError(issues);
  return { app, pages };
}
