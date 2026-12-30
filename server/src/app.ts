import cookieParser from 'cookie-parser';
import cors from 'cors';
import crypto from 'crypto';
import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import type { DestinationStream } from 'pino';
import { env } from './config/env';
import { createHttpLogger } from './config/logger';
import { openApiSpec } from './config/openapi';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { rejectNoSqlOperators } from './middleware/validate';
import { DistributedLock } from './models';
import apiRoutes from './routes';
import { getPublicAnchorKeys } from './services/anchor.service';

export interface CreateAppOptions {
  httpLoggerDestination?: DestinationStream;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();

  // Behind reverse proxy (Vite/Nginx/Vercel/Render), respect X-Forwarded-For for req.ip & rate limiting
  app.set('trust proxy', 1);

  app.use(
    helmet({
      frameguard: { action: 'deny' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          imgSrc: ["'self'", 'blob:', 'data:'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );

  // Strict privacy & framing headers on all supplier portal API endpoints
  app.use('/api/v1/supplier', (_req, res, next) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  const allowedOrigins = new Set<string>([env.CLIENT_URL]);
  if (process.env.VERCEL_URL) {
    allowedOrigins.add(`https://${process.env.VERCEL_URL}`);
  }
  if (process.env.VERCEL_BRANCH_URL) {
    allowedOrigins.add(`https://${process.env.VERCEL_BRANCH_URL}`);
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    allowedOrigins.add(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
  }

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());
  app.use(rejectNoSqlOperators);

  if (options.httpLoggerDestination || env.NODE_ENV !== 'test') {
    app.use(createHttpLogger(options.httpLoggerDestination));
  } else {
    app.use((req, res, next) => {
      const headerId = req.headers['x-request-id'];
      const reqId =
        typeof headerId === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(headerId)
          ? headerId
          : crypto.randomUUID();
      (req as unknown as { id?: string }).id = reqId;
      res.setHeader('X-Request-Id', reqId);
      next();
    });
  }

  // Note: Local uploads are NOT served statically; all evidence files stream through
  // authenticated/scoped GET /api/v1/evidence/:id/file.

  // Liveness probe (no external dependencies, no version/secret/hostname leakage)
  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'proofchain-api' });
  });

  // Readiness probe (Mongo ping, scheduler lease state, anchor provider state — zero secrets/versions/hostnames)
  app.get('/readyz', async (_req, res) => {
    let mongoOk = false;
    let leaseActive = false;
    if (mongoose.connection.readyState === 1 && mongoose.connection.db) {
      try {
        await mongoose.connection.db.admin().ping();
        mongoOk = true;
        const lock = await DistributedLock.findOne({ name: 'sla-scheduler' })
          .select('expiresAt')
          .lean();
        leaseActive = Boolean(lock && lock.expiresAt && lock.expiresAt.getTime() > Date.now());
      } catch {
        mongoOk = false;
      }
    }

    const anchorProvider =
      env.ANCHOR_PROVIDER ?? (env.NODE_ENV === 'production' ? 'rfc3161' : 'local_file');
    const ready = mongoOk;
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      checks: {
        mongodb: mongoOk ? 'ok' : 'unavailable',
        schedulerLease: { active: leaseActive },
        anchorProvider: {
          provider: anchorProvider,
          signingKeyConfigured: Boolean(env.ANCHOR_SIGNING_KEY.trim()),
        },
      },
    });
  });

  // OpenAPI JSON specification endpoint
  app.get('/api/v1/openapi.json', (_req, res) => {
    res.json(openApiSpec);
  });

  // Public Ed25519 anchor public key registry (includes historical & compromised keys)
  app.get('/.well-known/proofchain-anchor-key', (_req, res, next) => {
    getPublicAnchorKeys()
      .then((payload) => res.json(payload))
      .catch(next);
  });

  app.use('/api/v1', apiRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
