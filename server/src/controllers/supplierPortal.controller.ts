import fs from 'fs';
import type { Request, Response } from 'express';
import { env } from '../config/env';
import {
  SUPPLIER_CSRF_COOKIE,
  SUPPLIER_MAX_TTL_MS,
  SUPPLIER_SESSION_COOKIE,
} from '../middleware/auth';
import * as evidenceService from '../services/evidence.service';
import * as supplierPortalService from '../services/supplierPortal.service';
import { forbidden } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';

export function applySupplierPortalSecurityHeaders(res: Response) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self' blob:; connect-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  );
}

export const createSession = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);

  const result = await supplierPortalService.exchangeMagicTokenForSession({
    rawToken: String(req.body.token),
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  const isProd = env.NODE_ENV === 'production';
  res.cookie(SUPPLIER_SESSION_COOKIE, result.rawSessionSecret, {
    httpOnly: true,
    sameSite: 'strict',
    secure: isProd,
    path: '/api/v1/supplier',
    maxAge: SUPPLIER_MAX_TTL_MS,
  });
  res.cookie(SUPPLIER_CSRF_COOKIE, result.csrfToken, {
    httpOnly: false,
    sameSite: 'strict',
    secure: isProd,
    path: '/api/v1/supplier',
    maxAge: SUPPLIER_MAX_TTL_MS,
  });

  res.json({
    success: true,
    data: {
      disputeId: result.disputeId,
      supplierName: result.supplierName,
      expiresAt: result.expiresAt,
      csrfToken: result.csrfToken,
    },
  });
});

export const getDispute = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  if (req.user?.supplierCsrfToken) {
    res.setHeader('X-Supplier-CSRF', req.user.supplierCsrfToken);
  }
  const dto = await supplierPortalService.getSupplierPortalDispute(req.user!);
  res.json({ success: true, data: dto });
});

export const getTimeline = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  const timeline = await supplierPortalService.getSupplierPortalTimeline(req.user!);
  res.json({ success: true, data: timeline });
});

export const verifyChain = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  const result = await supplierPortalService.verifySupplierPortalChain(req.user!);
  res.json({ success: true, data: result });
});

export const requestStepUp = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  const result = await supplierPortalService.requestSupplierStepUpCode({
    principal: req.user!,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });
  res.json({ success: true, data: result });
});

export const verifyStepUp = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  const result = await supplierPortalService.verifySupplierStepUpCode({
    principal: req.user!,
    code: String(req.body.code),
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });
  res.json({ success: true, data: result });
});

export const performAction = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  const updated = await supplierPortalService.submitSupplierPortalAction({
    principal: req.user!,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    input: req.body,
  });
  res.json({ success: true, data: updated });
});

export const uploadCounterEvidence = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  const created = await supplierPortalService.uploadSupplierCounterEvidence({
    principal: req.user!,
    type: req.body.type,
    sku: req.body.sku,
    externalUrl: req.body.externalUrl,
    file: req.file,
  });
  res.status(201).json({ success: true, data: created });
});

export const voidCounterEvidence = asyncHandler(async (_req: Request, _res: Response) => {
  throw forbidden('Suppliers cannot void submitted counter-evidence');
});

export const getEvidenceFile = asyncHandler(async (req: Request, res: Response) => {
  applySupplierPortalSecurityHeaders(res);
  const variant = req.query.variant === 'preview' ? 'preview' : 'original';
  const access = await evidenceService.getEvidenceFileAccess({
    evidenceId: String(req.params.id),
    principal: {
      orgId: req.user!.orgId,
      userId: req.user!.userId,
      role: 'Supplier',
      supplierId: req.user!.supplierId,
      magicLinkDisputeId: req.user!.magicLinkDisputeId,
      magicLinkShipmentId: req.user!.magicLinkShipmentId,
      magicLinkPoId: req.user!.magicLinkPoId,
    },
    variant,
  });

  if (access.kind === 'redirect') {
    return res.redirect(302, access.url);
  }

  res.setHeader('Content-Type', access.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${access.filename}"`);
  fs.createReadStream(access.filePath).pipe(res);
  return undefined;
});
