import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { MagicLinkToken, SupplierSession, User, type UserRole } from '../models';
import type { AuthPrincipal } from '../types/express';
import { forbidden, notFound, unauthorized } from '../utils/AppError';
import { constantTimeHexEquals, sha256 } from '../utils/crypto';

export const SUPPLIER_SESSION_COOKIE = 'proofchain_supplier_session';
export const SUPPLIER_CSRF_COOKIE = 'proofchain_supplier_csrf';
export const SUPPLIER_SLIDING_TTL_MS = 30 * 60 * 1000;
export const SUPPLIER_MAX_TTL_MS = 8 * 60 * 60 * 1000;

export interface JwtUserPayload {
  sub: string;
  orgId: string;
  role: UserRole;
  email: string;
  name: string;
  supplierId?: string;
  tokenType: 'access';
}

export function signAccessToken(payload: Omit<JwtUserPayload, 'tokenType'>): string {
  return jwt.sign({ ...payload, tokenType: 'access' }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.proofchain_token;
  return cookieToken ?? null;
}

export function extractMagicToken(req: Request): string | null {
  // Never read magic tokens from GET query string (prevents Referer / server log leaks & prefetch consumption)
  if (typeof req.headers['x-magic-token'] === 'string') {
    return req.headers['x-magic-token'].trim();
  }
  return null;
}

/**
 * Resolves a live Supplier Portal session cookie and verifies that its backing
 * MagicLinkToken has NOT been revoked or expired.
 */
async function resolveSupplierCookiePrincipal(req: Request): Promise<AuthPrincipal | null> {
  const rawSession = (req.cookies as Record<string, string> | undefined)?.[SUPPLIER_SESSION_COOKIE];
  if (!rawSession) return null;

  const sessionHash = sha256(rawSession);
  const now = new Date();
  const session = await SupplierSession.findOne({ sessionHash }).lean();
  if (!session || session.expiresAt <= now || session.absoluteExpiresAt <= now) {
    return null;
  }

  const tokenRecord = await MagicLinkToken.findById(session.tokenId).lean();
  if (!tokenRecord || tokenRecord.revokedAt || tokenRecord.expiresAt <= now) {
    return null;
  }

  return {
    userId: `supplier:${session.supplierId.toString()}`,
    orgId: session.orgId.toString(),
    role: 'Supplier',
    email: session.supplierEmail,
    name: session.supplierName,
    supplierId: session.supplierId.toString(),
    magicLinkDisputeId: session.disputeId.toString(),
    magicLinkShipmentId: session.shipmentId?.toString(),
    magicLinkPoId: session.poId.toString(),
    magicLinkTokenId: session.tokenId.toString(),
    supplierSessionId: session._id.toString(),
    supplierCsrfToken: session.csrfToken,
    supplierStepUpVerified: Boolean(session.stepUpVerifiedAt),
  };
}

/**
 * Authenticates standard internal JWT users (Admin, Manager, Warehouse, Supplier JWT)
 * or detects a Supplier Portal cookie (which RBAC restricts on internal routes with 403).
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = extractBearerToken(req);

    if (token) {
      let decoded: JwtUserPayload;
      try {
        decoded = jwt.verify(token, env.JWT_SECRET) as JwtUserPayload;
      } catch {
        return next(unauthorized('Invalid or expired authentication token'));
      }

      if (decoded.tokenType !== 'access') {
        return next(unauthorized('Invalid token type'));
      }

      const user = await User.findById(decoded.sub).lean();
      if (!user || !user.isActive) {
        return next(unauthorized('Account is inactive or no longer exists'));
      }

      req.user = {
        userId: user._id.toString(),
        orgId: user.orgId.toString(),
        role: user.role,
        email: user.email,
        name: user.name,
        supplierId: user.supplierId?.toString(),
      };
      return next();
    }

    // If a Supplier Portal session cookie is passed to internal endpoints, bind Supplier role so RBAC returns 403
    const portalPrincipal = await resolveSupplierCookiePrincipal(req);
    if (portalPrincipal) {
      req.user = portalPrincipal;
      return next();
    }

    return next(unauthorized('Authentication token required'));
  } catch (err) {
    return next(err);
  }
}

/**
 * Authenticates ONLY live Supplier Portal httpOnly cookie sessions on /api/v1/supplier/*.
 * Ignores internal user JWTs (returns 401 if cookie missing/expired or link revoked).
 * Re-checks MagicLinkToken revocation & expiry on every request; GET requests stay side-effect-free.
 */
export async function authenticateSupplierSession(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  try {
    const rawSession = (req.cookies as Record<string, string> | undefined)?.[
      SUPPLIER_SESSION_COOKIE
    ];
    if (!rawSession) {
      return next(unauthorized('Supplier portal session required'));
    }

    const sessionHash = sha256(rawSession);
    const now = new Date();
    const session = await SupplierSession.findOne({ sessionHash });
    if (!session || session.expiresAt <= now || session.absoluteExpiresAt <= now) {
      return next(unauthorized('Supplier session expired or invalid'));
    }

    const tokenRecord = await MagicLinkToken.findById(session.tokenId).lean();
    if (!tokenRecord || tokenRecord.revokedAt || tokenRecord.expiresAt <= now) {
      return next(unauthorized('Invalid or expired supplier access link'));
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const headerCsrf = req.headers['x-supplier-csrf'];
      const requestedWith = req.headers['x-requested-with'];
      if (
        typeof headerCsrf !== 'string' ||
        !constantTimeHexEquals(sha256(headerCsrf), sha256(session.csrfToken)) ||
        requestedWith !== 'ProofChainPortal'
      ) {
        return next(forbidden('Invalid or missing supplier portal CSRF protection header'));
      }

      const nextSliding = new Date(
        Math.min(now.getTime() + SUPPLIER_SLIDING_TTL_MS, session.absoluteExpiresAt.getTime()),
      );
      await SupplierSession.updateOne(
        { _id: session._id },
        { $set: { lastActivityAt: now, expiresAt: nextSliding } },
      );
    }

    req.user = {
      userId: `supplier:${session.supplierId.toString()}`,
      orgId: session.orgId.toString(),
      role: 'Supplier',
      email: session.supplierEmail,
      name: session.supplierName,
      supplierId: session.supplierId.toString(),
      magicLinkDisputeId: session.disputeId.toString(),
      magicLinkShipmentId: session.shipmentId?.toString(),
      magicLinkPoId: session.poId.toString(),
      magicLinkTokenId: session.tokenId.toString(),
      supplierSessionId: session._id.toString(),
      supplierCsrfToken: session.csrfToken,
      supplierStepUpVerified: Boolean(session.stepUpVerifiedAt),
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Enforces Role-Based Access Control (RBAC).
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(unauthorized());
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(forbidden(`Role '${req.user.role}' is not authorized to perform this action`));
    }

    return next();
  };
}

/**
 * Enforces timing-safe X-Internal-Secret header on POST /api/v1/internal/tick
 * (never accepts user JWTs or legacy aliases such as X-Internal-Tick-Secret).
 * Returns 404 when INTERNAL_TICK_SECRET is unset.
 */
export function requireInternalSecret(req: Request, _res: Response, next: NextFunction) {
  const configured = process.env.INTERNAL_TICK_SECRET || env.INTERNAL_TICK_SECRET;
  if (!configured) {
    return next(notFound('Route'));
  }

  const incoming = req.headers['x-internal-secret'];
  if (typeof incoming !== 'string' || incoming.length === 0) {
    return next(forbidden('Internal secret header required'));
  }

  const a = Buffer.from(incoming, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(forbidden('Invalid internal secret'));
  }

  return next();
}
