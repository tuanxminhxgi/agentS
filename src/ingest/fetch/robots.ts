// robots.txt, read once per origin, with the RFC 9309 rules for a file that cannot be read.
import robotsParser from 'robots-parser';

type RobotsLoad = { status: number; text: string } | { status: 'unreachable' };

type RobotsVerdict =
  | { allowed: true; crawlDelayMs: number | null }
  | { allowed: false; reason: 'robots' | 'robots-unreachable' };

type Rules = (url: string) => RobotsVerdict;

export class RobotsCache {
  private readonly origins = new Map<string, Promise<Rules>>();

  constructor(
    private readonly opts: { agent: string; load: (robotsUrl: string) => Promise<RobotsLoad> },
  ) {}

  async check(url: string): Promise<RobotsVerdict> {
    const { origin } = new URL(url);
    let rules = this.origins.get(origin);
    if (!rules) {
      rules = this.read(`${origin}/robots.txt`);
      this.origins.set(origin, rules);
    }
    return (await rules)(url);
  }

  private async read(robotsUrl: string): Promise<Rules> {
    const loaded = await this.opts
      .load(robotsUrl)
      .catch((): RobotsLoad => ({ status: 'unreachable' }));
    if (loaded.status === 'unreachable' || loaded.status >= 500) {
      return () => ({ allowed: false, reason: 'robots-unreachable' });
    }

    // Any other non-2xx means there is no robots.txt: a 4xx, or redirects that lead nowhere.
    const found = loaded.status >= 200 && loaded.status < 300;
    const robots = robotsParser(robotsUrl, found ? loaded.text : '');
    const delay = robots.getCrawlDelay(this.opts.agent);
    const crawlDelayMs = delay !== undefined && delay > 0 ? delay * 1000 : null;

    return (url) =>
      robots.isAllowed(url, this.opts.agent)
        ? { allowed: true, crawlDelayMs }
        : { allowed: false, reason: 'robots' };
  }
}
