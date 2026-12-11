// A fake `fetch` and a fake clock for ingestion tests: no network, no real timers.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FixtureRoute {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  file?: string;
  delayMs?: number;
  hang?: boolean;
  throws?: Error;
}

export interface FixtureCall {
  url: string;
  /** Header names are lower case. */
  headers: Record<string, string>;
  startedAt: number;
}

// Function properties, not methods: tests hand `sleep` and `now` on by themselves.
export interface FakeClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  advance: (ms: number) => Promise<void>;
}

const NULL_BODY_STATUS = new Set([204, 205, 304]);

export function createFakeClock(): FakeClock {
  let time = 0;
  const sleepers: { at: number; wake: () => void }[] = [];
  // Lets every pending promise run before the clock moves on.
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  return {
    now: () => time,
    sleep: (ms) => new Promise<void>((wake) => sleepers.push({ at: time + ms, wake })),
    async advance(ms) {
      const target = time + ms;
      for (;;) {
        await settle();
        sleepers.sort((a, b) => a.at - b.at);
        const next = sleepers[0];
        if (!next || next.at > target) break;
        sleepers.shift();
        time = next.at;
        next.wake();
      }
      time = target;
    },
  };
}

/** `wait`, unless the request is aborted first. */
function abortable(wait: Promise<void>, signal: AbortSignal | null | undefined): Promise<void> {
  if (!signal) return wait;
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    void wait.then(resolve);
  });
}

/**
 * Routes are matched by the exact URL; an unknown one answers 404. `delayMs` and `startedAt` use
 * `opts.clock`, which should be the clock whose `sleep` and `now` the code under test gets.
 */
export function createFixtureFetch(
  routes: Record<string, FixtureRoute>,
  opts: { root?: string; clock?: FakeClock } = {},
): typeof fetch & { calls: FixtureCall[] } {
  const calls: FixtureCall[] = [];

  const fake = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers)),
      startedAt: opts.clock?.now() ?? 0,
    });

    const route = routes[url] ?? { status: 404 };
    if (route.hang) await abortable(new Promise<void>(() => {}), init?.signal);
    if (route.delayMs !== undefined) {
      if (!opts.clock) throw new Error('a route with delayMs needs opts.clock');
      await abortable(opts.clock.sleep(route.delayMs), init?.signal);
    }
    if (route.throws) throw route.throws;

    const status = route.status ?? 200;
    const content =
      route.file === undefined
        ? (route.body ?? '')
        : readFileSync(join(opts.root ?? '.', route.file));
    // Bytes, not a string: `Response` would add a content type of its own to a string.
    const bytes =
      typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
    return new Response(NULL_BODY_STATUS.has(status) ? null : bytes, {
      status,
      headers: route.headers ?? {},
    });
  };

  return Object.assign(fake, { calls });
}
