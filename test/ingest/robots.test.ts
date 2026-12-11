import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RobotsCache } from '../../src/ingest/fetch/robots.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/ingest/robots/${name}`, import.meta.url), 'utf8');

type Loaded = { status: number; text: string } | { status: 'unreachable' };

function cacheOf(byUrl: Record<string, Loaded>) {
  const loads: string[] = [];
  const cache = new RobotsCache({
    agent: 'NewsReader',
    load: (url) => {
      loads.push(url);
      return Promise.resolve(byUrl[url] ?? { status: 404, text: '' });
    },
  });
  return { cache, loads };
}

const ok = (name: string): Loaded => ({ status: 200, text: fixture(name) });
const open = { allowed: true, crawlDelayMs: null };

describe('RobotsCache', () => {
  it('applies the rules for every agent', async () => {
    const { cache } = cacheOf({ 'https://a.test/robots.txt': ok('private.txt') });

    expect(await cache.check('https://a.test/private/x')).toEqual({
      allowed: false,
      reason: 'robots',
    });
    expect(await cache.check('https://a.test/news/x')).toEqual(open);
  });

  it('prefers the group of its own agent over `*`', async () => {
    const { cache } = cacheOf({ 'https://a.test/robots.txt': ok('own-group.txt') });

    expect(await cache.check('https://a.test/news/x')).toEqual(open);
    expect(await cache.check('https://a.test/drafts/x')).toEqual({
      allowed: false,
      reason: 'robots',
    });
  });

  it('allows everything when there is no robots.txt', async () => {
    const { cache } = cacheOf({ 'https://a.test/robots.txt': { status: 404, text: 'Disallow: /' } });

    expect(await cache.check('https://a.test/private/x')).toEqual(open);
  });

  it.each<[string, Loaded]>([
    ['a 503', { status: 503, text: '' }],
    ['a network error', { status: 'unreachable' }],
  ])('closes only that origin after %s', async (_name, loaded) => {
    const { cache } = cacheOf({ 'https://a.test/robots.txt': loaded });

    expect(await cache.check('https://a.test/news/x')).toEqual({
      allowed: false,
      reason: 'robots-unreachable',
    });
    expect(await cache.check('https://b.test/news/x')).toEqual(open);
  });

  it('treats a load that rejects as unreachable', async () => {
    const cache = new RobotsCache({
      agent: 'NewsReader',
      load: () => Promise.reject(new TypeError('boom')),
    });

    expect(await cache.check('https://a.test/')).toEqual({
      allowed: false,
      reason: 'robots-unreachable',
    });
  });

  it('reads Crawl-delay in milliseconds', async () => {
    const { cache } = cacheOf({ 'https://a.test/robots.txt': ok('crawl-delay.txt') });

    expect(await cache.check('https://a.test/news')).toEqual({
      allowed: true,
      crawlDelayMs: 10_000,
    });
  });

  it('loads once per origin, also for concurrent checks', async () => {
    const { cache, loads } = cacheOf({});

    await Promise.all([cache.check('https://a.test/1'), cache.check('https://a.test/2')]);
    await cache.check('https://a.test/3');
    await cache.check('http://a.test:8080/1');

    expect(loads).toEqual(['https://a.test/robots.txt', 'http://a.test:8080/robots.txt']);
  });
});
