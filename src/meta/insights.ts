// Post and page numbers. Metric names change between Graph API versions, so a name Meta rejects is
// reported in `unsupported` and the others are still collected.
import { MetaInvalidRequestError } from './errors.js';
import { type MetaReadDeps, pageIdOfPost } from './status.js';
import type { AccessToken } from './token.js';

export type MetricValue = number | Record<string, number>;

export interface PostInsights {
  fbPostId: string;
  metrics: Record<string, MetricValue>;
  unsupported: string[];
  fetchedAt: Date;
}

export interface PageInsights {
  fbPageId: string;
  series: Record<string, { endTime: Date; value: MetricValue }[]>;
  unsupported: string[];
}

interface MetricRow {
  name: string;
  values?: { value: MetricValue; end_time?: string }[];
}

/** Code 100 is how Meta refuses a metric name. A missing object (100/33) is another error class. */
const isRejection = (error: unknown) =>
  error instanceof MetaInvalidRequestError && error.code === 100;

/** One call for all metrics; when Meta rejects it, one call each to find the bad names. */
async function fetchMetrics(
  deps: MetaReadDeps,
  request: { path: string; token: AccessToken; query?: Record<string, string | number> },
  metrics: string[],
): Promise<{ rows: MetricRow[]; unsupported: string[] }> {
  const fetchRows = async (metric: string) => {
    const response = await deps.graph.request<{ data?: MetricRow[] }>({
      method: 'GET',
      path: request.path,
      token: request.token,
      query: { ...request.query, metric },
    });
    return response.data ?? [];
  };

  try {
    return { rows: await fetchRows(metrics.join(',')), unsupported: [] };
  } catch (error) {
    if (!isRejection(error)) throw error;
  }

  const rows: MetricRow[] = [];
  const unsupported: string[] = [];
  for (const metric of metrics) {
    try {
      rows.push(...(await fetchRows(metric)));
    } catch (error) {
      if (!isRejection(error)) throw error;
      unsupported.push(metric);
    }
  }
  return { rows, unsupported };
}

export async function getPostInsights(
  deps: MetaReadDeps,
  fbPostId: string,
  metrics: string[] = deps.config.insights.postMetrics,
): Promise<PostInsights> {
  const token = await deps.tokens.tokenFor(pageIdOfPost(fbPostId));
  const { rows, unsupported } = await fetchMetrics(
    deps,
    { path: `/${fbPostId}/insights`, token },
    metrics,
  );

  const values: Record<string, MetricValue> = {};
  for (const row of rows) {
    const value = row.values?.[0]?.value;
    if (value !== undefined) values[row.name] = value;
  }
  return { fbPostId, metrics: values, unsupported, fetchedAt: deps.now?.() ?? new Date() };
}

export async function getPageInsights(
  deps: MetaReadDeps,
  fbPageId: string,
  range: { since: Date; until: Date },
  metrics: string[] = deps.config.insights.pageMetrics,
): Promise<PageInsights> {
  const since = Math.floor(range.since.getTime() / 1000);
  const until = Math.floor(range.until.getTime() / 1000);
  // Meta would refuse NaN with code 100, which would read as "every metric is unsupported".
  if (Number.isNaN(since) || Number.isNaN(until)) {
    throw new MetaInvalidRequestError('insights range has an invalid date');
  }
  const token = await deps.tokens.tokenFor(fbPageId);
  const { rows, unsupported } = await fetchMetrics(
    deps,
    { path: `/${fbPageId}/insights`, token, query: { period: 'day', since, until } },
    metrics,
  );

  const series: PageInsights['series'] = {};
  for (const { name, values = [] } of rows) {
    series[name] = values.flatMap(({ value, end_time: end }) =>
      end === undefined ? [] : [{ endTime: new Date(end), value }],
    );
  }
  return { fbPageId, series, unsupported };
}
