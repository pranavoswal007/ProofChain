import type { IncomingMessage, ServerResponse } from 'http';
import mongoose from 'mongoose';
import { createApp } from './app';
import { connectDB } from './config/db';
import { validateProductionBootGuards } from './config/prodGuards';
import { sweepPendingDisputeIntents } from './services/dispute.service';

let cachedApp: ReturnType<typeof createApp> | null = null;
let dbConnectPromise: Promise<typeof mongoose> | null = null;
let startupSweepDone = false;

function hasValidRemoteMongoUri(): boolean {
  const uri = (process.env.MONGODB_URI ?? '').trim();
  return Boolean(uri && !/127\.0\.0\.1|localhost/.test(uri));
}

async function ensureDbConnected(): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    return;
  }
  if (!dbConnectPromise) {
    dbConnectPromise = connectDB().catch((err) => {
      dbConnectPromise = null;
      throw err;
    });
  }
  await dbConnectPromise;
  if (!startupSweepDone) {
    startupSweepDone = true;
    await sweepPendingDisputeIntents().catch((err) => {
      console.warn('[ProofChain] Cold-start intent sweep warning:', err);
    });
  }
}

function normalizeRewrittenApiUrl(rawUrl: string | undefined): string {
  const urlStr = rawUrl ?? '/';
  if (!urlStr.startsWith('/api/index')) {
    return urlStr;
  }
  const parsed = new URL(urlStr, 'http://localhost');
  const rewrittenPath = parsed.searchParams.get('__pc_path');
  parsed.searchParams.delete('__pc_path');
  if (!rewrittenPath) {
    const rest = parsed.searchParams.toString();
    return rest ? `/api/v1/health?${rest}` : '/api/v1/health';
  }
  const cleanSubpath = rewrittenPath.replace(/^\/+/, '');
  const rest = parsed.searchParams.toString();
  return rest ? `/api/${cleanSubpath}?${rest}` : `/api/${cleanSubpath}`;
}

export default async function vercelHandler(
  req: IncomingMessage & { url?: string },
  res: ServerResponse,
): Promise<void> {
  validateProductionBootGuards();
  req.url = normalizeRewrittenApiUrl(req.url);
  const pathname = new URL(req.url, 'http://localhost').pathname;

  const isDatabaseOptionalRoute =
    pathname === '/api/v1/health' || pathname === '/api/v1/openapi.json';

  if (process.env.VERCEL && !hasValidRemoteMongoUri()) {
    if (!isDatabaseOptionalRoute) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          success: false,
          message:
            'Database is not configured yet. Add MONGODB_URI (MongoDB Atlas connection string) in Vercel Project Settings -> Environment Variables.',
        }),
      );
      return;
    }
  } else {
    try {
      await ensureDbConnected();
    } catch (err) {
      if (!isDatabaseOptionalRoute) {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            success: false,
            message:
              err instanceof Error
                ? `Database connection error: ${err.message}`
                : 'Unable to connect to MongoDB',
          }),
        );
        return;
      }
    }
  }

  if (!cachedApp) {
    cachedApp = createApp();
  }

  cachedApp(req as never, res as never);
}
