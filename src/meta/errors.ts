// Typed Graph API errors, so callers can tell an expired token from a throttle from a policy block.

export type MetaErrorKind =
  | 'auth'
  | 'permission'
  | 'restricted'
  | 'rate-limit'
  | 'transient'
  | 'not-found'
  | 'invalid-request'
  | 'schedule-window'
  | 'publish-in-progress';

interface MetaErrorDetails {
  code?: number | null;
  subcode?: number | null;
  httpStatus?: number | null;
  fbtraceId?: string | null;
}

export class MetaError extends Error {
  override name = 'MetaError';
  readonly kind: MetaErrorKind;
  readonly code: number | null;
  readonly subcode: number | null;
  readonly httpStatus: number | null;
  readonly fbtraceId: string | null;
  readonly retryable: boolean;

  constructor(kind: MetaErrorKind, message: string, details: MetaErrorDetails = {}) {
    super(message);
    this.kind = kind;
    this.code = details.code ?? null;
    this.subcode = details.subcode ?? null;
    this.httpStatus = details.httpStatus ?? null;
    this.fbtraceId = details.fbtraceId ?? null;
    this.retryable = kind === 'rate-limit' || kind === 'transient';
  }
}

export class MetaAuthError extends MetaError {
  override name = 'MetaAuthError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('auth', message, details);
  }
}

export class MetaPermissionError extends MetaError {
  override name = 'MetaPermissionError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('permission', message, details);
  }
}

export class MetaRestrictedError extends MetaError {
  override name = 'MetaRestrictedError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('restricted', message, details);
  }
}

export class MetaRateLimitError extends MetaError {
  override name = 'MetaRateLimitError';
  readonly retryAfterMs: number | null;

  constructor(message: string, details: MetaErrorDetails & { retryAfterMs?: number | null } = {}) {
    super('rate-limit', message, details);
    this.retryAfterMs = details.retryAfterMs ?? null;
  }
}

export class MetaTransientError extends MetaError {
  override name = 'MetaTransientError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('transient', message, details);
  }
}

export class MetaNotFoundError extends MetaError {
  override name = 'MetaNotFoundError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('not-found', message, details);
  }
}

export class MetaInvalidRequestError extends MetaError {
  override name = 'MetaInvalidRequestError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('invalid-request', message, details);
  }
}

export class MetaScheduleWindowError extends MetaError {
  override name = 'MetaScheduleWindowError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('schedule-window', message, details);
  }
}

export class MetaPublishInProgressError extends MetaError {
  override name = 'MetaPublishInProgressError';
  constructor(message: string, details?: MetaErrorDetails) {
    super('publish-in-progress', message, details);
  }
}

type GraphErrorKind = Exclude<MetaErrorKind, 'schedule-window' | 'publish-in-progress'>;

const ERROR_CLASSES = {
  auth: MetaAuthError,
  permission: MetaPermissionError,
  restricted: MetaRestrictedError,
  'rate-limit': MetaRateLimitError,
  transient: MetaTransientError,
  'not-found': MetaNotFoundError,
  'invalid-request': MetaInvalidRequestError,
} satisfies Record<GraphErrorKind, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The `error` object of a response body (parsed or raw JSON text), or null when there is none. */
function errorObject(body: unknown): Record<string, unknown> | null {
  let parsed = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
  }
  return isRecord(parsed) && isRecord(parsed.error) ? parsed.error : null;
}

const numberOrNull = (value: unknown) => (typeof value === 'number' ? value : null);
const stringOrNull = (value: unknown) => (typeof value === 'string' ? value : null);

// The order of the checks matters: the first match wins.
function classify(
  httpStatus: number,
  code: number | null,
  subcode: number | null,
  isTransient: boolean,
): GraphErrorKind {
  if (code !== null) {
    if (code === 190 || code === 102) return 'auth';
    if (code === 368) return 'restricted';
    if ([4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014)) return 'rate-limit';
    if (code === 10 || (code >= 200 && code <= 299)) return 'permission';
    if ((code === 100 && subcode === 33) || code === 803) return 'not-found';
  }
  if (httpStatus >= 500 || code === 1 || code === 2 || isTransient) return 'transient';
  return 'invalid-request';
}

export function mapGraphError(input: {
  httpStatus: number;
  body: unknown;
  usage?: { regainAccessMinutes: number | null };
}): MetaError {
  const { httpStatus } = input;
  const error = errorObject(input.body);
  const code = numberOrNull(error?.code);
  const subcode = numberOrNull(error?.error_subcode);
  const fbtraceId = stringOrNull(error?.fbtrace_id);
  const kind = classify(httpStatus, code, subcode, error?.is_transient === true);

  let message = `Graph API ${kind} error`;
  if (error === null) {
    message += `: HTTP ${httpStatus}`;
  } else {
    if (code !== null) message += ` ${code}${subcode === null ? '' : `/${subcode}`}`;
    message += `: ${stringOrNull(error.message) ?? `HTTP ${httpStatus}`}`;
    if (fbtraceId !== null) message += ` (fbtrace ${fbtraceId})`;
  }

  const minutes = input.usage?.regainAccessMinutes ?? 0;
  // Only MetaRateLimitError reads retryAfterMs.
  return new ERROR_CLASSES[kind](message, {
    code,
    subcode,
    httpStatus,
    fbtraceId,
    retryAfterMs: minutes > 0 ? minutes * 60_000 : null,
  });
}

/** For a request that got no response: `fetch` threw or timed out. */
export function transientFromNetwork(cause: unknown): MetaTransientError {
  // Only the name: the cause's message and properties may carry the request URL.
  const name = cause instanceof Error ? cause.name : 'unknown';
  return new MetaTransientError(`Graph API transient error: network: ${name}`);
}

export function isRetryable(e: unknown): boolean {
  return e instanceof MetaRateLimitError || e instanceof MetaTransientError;
}
