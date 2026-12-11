// Public API of news ingestion (requirement 03).
export * from './types.js';
export { ingestPage, type IngestDeps, type IngestMode, type IngestReport } from './run.js';
export { triagePending } from './triage-pending.js';
export { createPoliteFetcher, type PoliteFetcher } from './fetch/polite-fetcher.js';
export { collectCandidates } from './sources/collect.js';
export { extractArticle } from './extract.js';
export { normalizeUrl, urlHash } from './url.js';
export { simhash64 } from './dedupe.js';
export { triageArticle } from './triage.js';
export { TRIAGE_PROMPT_VERSION } from './triage-prompt.js';
