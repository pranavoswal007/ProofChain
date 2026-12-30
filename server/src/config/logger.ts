import crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import pino, { type DestinationStream, type Logger } from 'pino';
import pinoHttp from 'pino-http';
import { env } from './env';

export const REDACT_PATHS = [
  'authorization',
  'cookie',
  'set-cookie',
  'token',
  'accessToken',
  'refreshToken',
  'password',
  'passwordHash',
  'email',
  'magicLink',
  'magicToken',
  'stepUpCode',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.headers["x-internal-tick-secret"]',
  'res.headers["set-cookie"]',
  '*.authorization',
  '*.cookie',
  '*.set-cookie',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.password',
  '*.passwordHash',
  '*.email',
  '*.magicLink',
  '*.magicToken',
  '*.stepUpCode',
  '*.*.token',
  '*.*.password',
  '*.*.email',
  '*.*.magicLink',
];

const SENSITIVE_KEY_REGEX =
  /^(authorization|cookie|set-cookie|token|accessToken|refreshToken|password|passwordHash|email|magicLink|magicToken|stepUpCode|secret|x-csrf-token|x-internal-tick-secret)$/i;

export function sanitizeUrlForLog(rawUrl: string | undefined): string {
  if (!rawUrl) return '/';
  const withoutHash = rawUrl.split('#')[0] ?? rawUrl;
  const [pathname, query] = withoutHash.split('?');
  if (!query) return pathname || '/';
  const params = new URLSearchParams(query);
  for (const key of Array.from(params.keys())) {
    if (/(token|secret|password|email|code|auth|key)/i.test(key)) {
      params.set(key, '[REDACTED]');
    }
  }
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname || '/';
}

export function scrubSensitiveValue(val: unknown): unknown {
  if (typeof val === 'string') {
    return val
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
      .replace(/#token=[^\s&]+/gi, '#token=[REDACTED]')
      .replace(/(token|code|secret)=[^&\s]+/gi, '$1=[REDACTED]');
  }
  if (Array.isArray(val)) {
    return val.map(scrubSensitiveValue);
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_KEY_REGEX.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubSensitiveValue(v);
      }
    }
    return out;
  }
  return val;
}

export function createAppLogger(destination?: DestinationStream): Logger {
  const level =
    env.LOG_LEVEL ?? (destination ? 'info' : env.NODE_ENV === 'test' ? 'silent' : 'info');
  const options = {
    level,
    base: { service: 'proofchain-api' },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
  };
  return destination ? pino(options, destination) : pino(options);
}

export const logger = createAppLogger();

export function createHttpLogger(destination?: DestinationStream) {
  const appLogger = destination ? createAppLogger(destination) : logger;
  return pinoHttp({
    logger: appLogger,
    genReqId(req: IncomingMessage, res: ServerResponse) {
      const headerId = req.headers['x-request-id'];
      const candidate =
        typeof headerId === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(headerId)
          ? headerId
          : crypto.randomUUID();
      res.setHeader('X-Request-Id', candidate);
      return candidate;
    },
    serializers: {
      req(req: IncomingMessage & { id?: string; method?: string; url?: string }) {
        return {
          id: req.id,
          method: req.method,
          url: sanitizeUrlForLog(req.url),
          headers: {
            authorization: req.headers.authorization ? '[REDACTED]' : undefined,
            cookie: req.headers.cookie ? '[REDACTED]' : undefined,
            'user-agent': req.headers['user-agent'],
          },
        };
      },
      res(res: ServerResponse & { getHeader?: (name: string) => unknown }) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
    customLogLevel(_req, res, err) {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
  });
}

let errorTrackerHook: ((payload: Record<string, unknown>) => void) | null = null;

export function setTestErrorTrackerHook(
  hook: ((payload: Record<string, unknown>) => void) | null,
): void {
  errorTrackerHook = hook;
}

/**
 * Optional error tracking reporter gated behind `ERROR_TRACKING_ENABLED`.
 * Always scrubs PII, cookies, tokens, and secrets identically to Pino logs.
 */
export function reportTrackedError(err: unknown, context: Record<string, unknown> = {}): void {
  if (!env.ERROR_TRACKING_ENABLED && !errorTrackerHook) return;

  const message =
    err instanceof Error ? scrubSensitiveValue(err.message) : scrubSensitiveValue(String(err));
  const payload = {
    event: 'error_tracked',
    name: err instanceof Error ? err.name : 'UnknownError',
    message,
    context: scrubSensitiveValue(context),
    timestamp: new Date().toISOString(),
  };

  if (errorTrackerHook) {
    errorTrackerHook(payload);
    return;
  }

  logger.error(payload, 'Tracked server error');
}
