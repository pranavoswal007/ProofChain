import mongoose from 'mongoose';
import { AnalyticsCache } from '../models';
import { canonicalJson, sha256 } from '../utils/crypto';

const CACHE_TTL_MS = 60_000;

export function normalizeCacheQueryParams(query: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(query).sort()) {
    const raw = query[key];
    if (raw === undefined || raw === null || raw === '') continue;
    if (raw instanceof Date) {
      normalized[key] = raw.toISOString();
    } else if ((key === 'from' || key === 'to') && typeof raw === 'string') {
      const parsed = new Date(raw);
      normalized[key] = Number.isNaN(parsed.getTime()) ? raw.trim() : parsed.toISOString();
    } else if (typeof raw === 'string') {
      normalized[key] = raw.trim();
    } else {
      normalized[key] = raw;
    }
  }
  return normalized;
}

export function buildAnalyticsCacheKey(params: {
  orgId: string;
  role: string;
  endpoint: string;
  query: Record<string, unknown>;
}): string {
  return sha256(
    canonicalJson({
      orgId: params.orgId,
      role: params.role,
      endpoint: params.endpoint,
      query: normalizeCacheQueryParams(params.query),
    }),
  );
}

export async function getOrComputeAnalyticsCache<T>(params: {
  orgId: string;
  role: string;
  endpoint: string;
  query: Record<string, unknown>;
  compute: () => Promise<T>;
}): Promise<{ data: T; cacheHit: boolean }> {
  const cacheKey = buildAnalyticsCacheKey(params);
  const now = new Date();
  const cached = await AnalyticsCache.findOne({
    cacheKey,
    orgId: params.orgId,
    role: params.role,
    expiresAt: { $gt: now },
  }).lean();

  if (cached) {
    return { data: cached.payload as T, cacheHit: true };
  }

  const fresh = await params.compute();
  await AnalyticsCache.findOneAndUpdate(
    { cacheKey },
    {
      $set: {
        cacheKey,
        orgId: new mongoose.Types.ObjectId(params.orgId),
        role: params.role,
        payload: fresh,
        expiresAt: new Date(Date.now() + CACHE_TTL_MS),
      },
    },
    { upsert: true },
  ).catch(() => undefined);

  return { data: fresh, cacheHit: false };
}

export async function invalidateOrgAnalyticsCache(
  orgId: mongoose.Types.ObjectId | string,
): Promise<void> {
  await AnalyticsCache.deleteMany({ orgId }).catch(() => undefined);
}
