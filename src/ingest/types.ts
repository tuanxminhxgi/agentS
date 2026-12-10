export const SENSITIVITY_FLAGS = [
  'politics',
  'crime_victims',
  'health_claims',
  'finance_advice',
  'minors',
] as const;
export type SensitivityFlag = (typeof SENSITIVITY_FLAGS)[number];
export type Timeliness = 'timely' | 'evergreen';
export type IngestOrigin = 'run' | 'backfill';

export interface CandidateLink {
  url: string;
  title: string | null;
  publishedAt: Date | null;
}

export type FetchOutcome =
  | {
      status: 'ok';
      url: string;
      finalUrl: string;
      httpStatus: number;
      contentType: string | null;
      text: string;
      etag: string | null;
      lastModified: string | null;
    }
  | { status: 'not-modified'; url: string }
  | {
      status: 'blocked';
      url: string;
      reason: 'robots' | 'robots-unreachable' | 'crawl-delay-too-long' | 'host-backoff';
    }
  | {
      status: 'error';
      url: string;
      reason:
        | 'http'
        | 'timeout'
        | 'network'
        | 'too-large'
        | 'unsupported-content-type'
        | 'too-many-redirects';
      httpStatus: number | null;
    };

export interface PageFetcher {
  fetchText(
    url: string,
    opts?: { etag?: string | null; lastModified?: string | null; accept?: 'html' | 'xml' },
  ): Promise<FetchOutcome>;
}

export interface ExtractedArticle {
  url: string;
  canonicalUrl: string;
  title: string;
  author: string | null;
  publishedAt: Date | null;
  dateUnknown: boolean;
  language: string | null;
  text: string;
}
export type ExtractResult =
  | { ok: true; article: ExtractedArticle }
  | { ok: false; reason: 'paywalled' | 'too-short' | 'not-article' };

export interface ArticleTriage {
  relevance: number;
  timeliness: Timeliness;
  sensitivity: SensitivityFlag[];
  summary: string;
  reason: string;
  model: string;
  promptVersion: string;
}
