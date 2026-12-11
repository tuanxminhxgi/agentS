// A `fetch` that replays recorded Graph responses, so the Meta tests never touch the network.
import { readFileSync } from 'node:fs';

export const FAKE_SYSTEM_TOKEN = 'EAAB-FAKE-SYSTEM-TOKEN-000000';
export const FAKE_APP_SECRET = 'fake-app-secret-000000';

const FIXTURES = new URL('../fixtures/meta/', import.meta.url);

export interface FakeRoute {
  method: string;
  /** Matched against the pathname after the version. */
  path: string | RegExp;
  status?: number;
  /** A string is sent as it is, anything else as JSON. */
  body?: unknown;
  /** Path under test/fixtures/meta of the response body. */
  fixture?: string;
  headers?: Record<string, string>;
  times?: number;
}

interface FakeCall {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  form: FormData | URLSearchParams | null;
}

export function loadMetaFixture<T = unknown>(relPath: string): T {
  return JSON.parse(readFileSync(new URL(relPath, FIXTURES), 'utf8')) as T;
}

export function graphFake(routes: FakeRoute[]): {
  fetch: typeof fetch;
  calls: FakeCall[];
  assertAllUsed(): void;
} {
  const pending = routes.map((route) => ({ route, left: route.times ?? 1 }));
  const calls: FakeCall[] = [];

  const matches = (route: FakeRoute, method: string, path: string) =>
    route.method === method &&
    (typeof route.path === 'string' ? route.path === path : path.search(route.path) !== -1);

  const respond = (input: string | URL | Request, init: RequestInit = {}): Response => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init.method ?? 'GET';
    const path = url.pathname.replace(/^\/v\d+\.\d+/, '');
    const { body } = init;
    calls.push({
      method,
      path,
      query: url.searchParams,
      headers: new Headers(init.headers),
      form: body instanceof FormData || body instanceof URLSearchParams ? body : null,
    });

    const next = pending.find((item) => item.left > 0 && matches(item.route, method, path));
    if (!next) throw new Error(`graphFake: no route for ${method} ${path}`);
    next.left -= 1;

    const { route } = next;
    const payload = route.fixture === undefined ? route.body : loadMetaFixture(route.fixture);
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {});
    return new Response(text, { status: route.status ?? 200, headers: route.headers });
  };

  return {
    // The executor turns a throw into a rejection, as the real `fetch` does.
    fetch: (input, init) => new Promise((resolve) => resolve(respond(input, init))),
    calls,
    assertAllUsed() {
      const unused = pending
        .filter((item) => item.left > 0)
        .map((item) => `${item.route.method} ${String(item.route.path)} x${item.left}`);
      if (unused.length > 0) throw new Error(`graphFake: unused routes: ${unused.join(', ')}`);
    },
  };
}
