import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { normalizeUrl, urlHash } from '../../src/ingest/url.js';

describe('normalizeUrl', () => {
  it('lower-cases scheme and host, drops port, fragment, tracking and trailing slash', () => {
    expect(normalizeUrl('HTTPS://Example.VN:443/a/b/?utm_source=x&b=2&a=1#top')).toBe(
      'https://example.vn/a/b?a=1&b=2',
    );
    expect(normalizeUrl('http://example.vn:80/A/b')).toBe('http://example.vn/A/b');
    expect(normalizeUrl('http://example.vn:8080/a')).toBe('http://example.vn:8080/a');
  });

  it('removes every tracking parameter', () => {
    expect(
      normalizeUrl(
        'https://example.vn/a?fbclid=1&gclid=2&zarsrc=3&zalo_source=4&_ga=5&utm_medium=6&utm_id=7&id=8',
      ),
    ).toBe('https://example.vn/a?id=8');
    expect(normalizeUrl('https://example.vn/a?fbclid=1')).toBe('https://example.vn/a');
  });

  it('keeps the values as sent and the order of repeated parameters', () => {
    expect(normalizeUrl('https://example.vn/s?q=a%20b&flag&t=2&t=1')).toBe(
      'https://example.vn/s?flag&q=a%20b&t=2&t=1',
    );
  });

  it('keeps the root slash', () => {
    expect(normalizeUrl('https://example.vn')).toBe('https://example.vn/');
    expect(normalizeUrl('https://example.vn/?utm_source=x')).toBe('https://example.vn/');
  });

  it('resolves against a base', () => {
    expect(normalizeUrl('../c.html', 'https://example.vn/a/b.html')).toBe(
      'https://example.vn/c.html',
    );
  });

  it('throws TypeError for anything but http(s)', () => {
    for (const url of ['javascript:alert(1)', 'mailto:a@example.vn', 'ftp://example.vn/a', '/a']) {
      expect(() => normalizeUrl(url)).toThrow(TypeError);
    }
  });
});

describe('urlHash', () => {
  it('is the sha256 hex of the normalised URL, equal for variants of one article', () => {
    const hash = urlHash('HTTPS://Example.VN:443/a/b/?utm_source=x&b=2&a=1#top');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(createHash('sha256').update('https://example.vn/a/b?a=1&b=2').digest('hex'));
    expect(urlHash('https://example.vn/a/b?a=1&b=2&fbclid=zz')).toBe(hash);
    expect(urlHash('https://example.vn/a/b?a=1&b=3')).not.toBe(hash);
  });
});
