import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { RateLimitBucket } from '../models';
import { AppError } from '../utils/AppError';
import { sha256 } from '../utils/crypto';

interface RateEntry {
  timestamps: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
  /** Optional predicate; if provided and returns false, rate limit is skipped */
  when?: (req: Request) => boolean;
  /** Derive a non-secret bucket suffix (e.g. IP + hash(linkId)); never pass raw secrets */
  keyBuilder?: (req: Request) => string;
  /**
   * Controls behaviour when MongoDB is disconnected or rate-limit upsert throws:
   * - `fail_closed`: reject with 503 SERVICE_UNAVAILABLE (supplier exchange & step-up)
   * - `fail_open`: allow through with a structured warning log (public /verify)
   * - `memory_fallback`: fallback to in-memory limiter (default for internal unit helpers)
   */
  onMongoDown?: 'fail_closed' | 'fail_open' | 'memory_fallback';
}

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/**
 * Computes a deterministic, non-reversible link bucket identifier from request context.
 * Never includes the raw magic-link token in bucket keys.
 */
export function buildSupplierBucketIdentity(req: Request): string {
  const ip = getClientIp(req);
  const linkId = req.user?.magicLinkTokenId;
  if (linkId) {
    return `${ip}:${sha256(linkId).slice(0, 24)}`;
  }

  const bodyToken = (req.body as Record<string, unknown> | undefined)?.token;
  if (typeof bodyToken === 'string' && bodyToken.trim().length > 0) {
    // Double hash (linkIdHash = sha256(sha256(rawToken))) so neither rawToken nor tokenHash appears in key
    const tokenHash = sha256(bodyToken.trim());
    return `${ip}:${sha256(tokenHash).slice(0, 24)}`;
  }

  const paramId = req.params?.id;
  if (typeof paramId === 'string' && paramId.length > 0) {
    return `${ip}:${sha256(paramId).slice(0, 24)}`;
  }

  return `${ip}:anon`;
}

/**
 * Lightweight in-memory sliding-window rate limiter (used for isolated Express tests / AI / non-critical fallbacks).
 */
export function createRateLimiter(options: RateLimitOptions) {
  const store = new Map<string, RateEntry>();

  return (req: Request, res: Response, next: NextFunction) => {
    if (options.when && !options.when(req)) {
      return next();
    }

    const now = Date.now();
    const identity = options.keyBuilder ? options.keyBuilder(req) : getClientIp(req);
    const key = `${options.keyPrefix ?? 'rl'}:${identity}`;
    const cutoff = now - options.windowMs;

    const entry = store.get(key) ?? { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

    if (entry.timestamps.length >= options.maxRequests) {
      const oldest = entry.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return next(
        new AppError('Too many requests. Please retry shortly.', 429, 'RATE_LIMIT_EXCEEDED', {
          retryAfterSeconds: retryAfterSec,
        }),
      );
    }

    entry.timestamps.push(now);
    store.set(key, entry);
    return next();
  };
}

/**
 * MongoDB-backed multi-instance fixed-window rate limiter with atomic `$inc` upsert & TTL expiry.
 * Supports explicit `onMongoDown` semantics (`fail_closed` vs `fail_open`).
 */
export function createMongoRateLimiter(options: RateLimitOptions) {
  const memoryFallback = createRateLimiter(options);
  const mode = options.onMongoDown ?? 'memory_fallback';

  function handleMongoUnavailable(req: Request, res: Response, next: NextFunction, reason: string) {
    if (mode === 'fail_closed') {
      return next(
        new AppError(
          'Rate limiting verification store temporarily unavailable. Please retry shortly.',
          503,
          'RATE_LIMIT_STORE_UNAVAILABLE',
        ),
      );
    }
    if (mode === 'fail_open') {
      console.warn(
        `[RateLimit] MongoDB unavailable for '${options.keyPrefix ?? 'mrl'}' (${reason}); failing open`,
      );
      return next();
    }
    return memoryFallback(req, res, next);
  }

  return async (req: Request, res: Response, next: NextFunction) => {
    if (options.when && !options.when(req)) {
      return next();
    }

    if (mongoose.connection.readyState !== 1) {
      return handleMongoUnavailable(req, res, next, 'mongoose disconnected');
    }

    try {
      const nowMs = Date.now();
      const windowBucket = Math.floor(nowMs / options.windowMs);
      const resetAt = new Date((windowBucket + 1) * options.windowMs);
      const identity = options.keyBuilder ? options.keyBuilder(req) : getClientIp(req);
      const bucketKey = `${options.keyPrefix ?? 'mrl'}:${identity}:${windowBucket}`;

      const doc = await RateLimitBucket.findOneAndUpdate(
        { key: bucketKey },
        {
          $inc: { count: 1 },
          $setOnInsert: { resetAt },
        },
        { upsert: true, new: true },
      ).lean();

      if (doc && doc.count > options.maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((resetAt.getTime() - nowMs) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        return next(
          new AppError('Too many requests. Please retry shortly.', 429, 'RATE_LIMIT_EXCEEDED', {
            retryAfterSeconds: retryAfterSec,
          }),
        );
      }

      return next();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'db error';
      return handleMongoUnavailable(req, res, next, message);
    }
  };
}

export const magicLinkRateLimiter = createMongoRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'magic-link',
  keyBuilder: buildSupplierBucketIdentity,
  onMongoDown: 'fail_closed',
});

export const supplierSessionRateLimiter = createMongoRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 25,
  keyPrefix: 'supplier-session',
  keyBuilder: buildSupplierBucketIdentity,
  onMongoDown: 'fail_closed',
});

export const supplierStepUpRateLimiter = createMongoRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 15,
  keyPrefix: 'supplier-step-up',
  keyBuilder: buildSupplierBucketIdentity,
  onMongoDown: 'fail_closed',
});

export const publicVerifyRateLimiter = createMongoRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'public-verify',
  onMongoDown: 'fail_open',
});

export const internalTickRateLimiter = createMongoRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyPrefix: 'internal-tick',
  onMongoDown: 'memory_fallback',
});
