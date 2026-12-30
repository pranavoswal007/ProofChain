import fs from 'fs';
import type { Request, Response } from 'express';
import * as evidenceService from '../services/evidence.service';
import { forbidden } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';

async function assertSupplierShipmentAccess(req: Request, shipmentId: string) {
  if (req.user!.role !== 'Supplier') return;

  if (!req.user!.magicLinkDisputeId) {
    throw forbidden('Supplier accounts must access dispute evidence via the magic-link portal');
  }

  if (req.user!.magicLinkShipmentId && shipmentId !== req.user!.magicLinkShipmentId) {
    throw forbidden('Magic link is scoped to a single dispute and shipment');
  }
}

export const upload = asyncHandler(async (req: Request, res: Response) => {
  await assertSupplierShipmentAccess(req, String(req.body.shipmentId));
  const evidence = await evidenceService.attachEvidence(req.user!.orgId, req.user!.userId, {
    ...req.body,
    uploadedByRole: req.user!.role,
    file: req.file,
  });
  res.status(201).json({ success: true, data: evidence });
});

export const uploadSignature = asyncHandler(async (req: Request, res: Response) => {
  await assertSupplierShipmentAccess(req, String(req.body.shipmentId));
  const evidence = await evidenceService.attachSignature(
    req.user!.orgId,
    req.user!.userId,
    req.body,
  );
  res.status(201).json({ success: true, data: evidence });
});

export const refuseDriverSignature = asyncHandler(async (req: Request, res: Response) => {
  const evidence = await evidenceService.refuseDriverSignature(
    req.user!.orgId,
    req.user!.userId,
    req.body,
  );
  res.status(201).json({ success: true, data: evidence });
});

export const voidDraftEvidence = asyncHandler(async (req: Request, res: Response) => {
  const evidence = await evidenceService.voidDraftEvidence(
    req.user!.orgId,
    req.user!.userId,
    String(req.params.id),
    req.body.reason,
  );
  res.json({ success: true, data: evidence });
});

export const eraseEvidence = asyncHandler(async (req: Request, res: Response) => {
  const result = await evidenceService.eraseEvidenceFile({
    orgId: req.user!.orgId,
    evidenceId: String(req.params.id),
    actorId: req.user!.userId,
    reason: req.body.reason,
  });
  res.json({ success: true, data: result });
});

export const listByShipment = asyncHandler(async (req: Request, res: Response) => {
  const shipmentId = String(req.params.shipmentId);
  await assertSupplierShipmentAccess(req, shipmentId);
  const includeVoided = req.query.includeVoided === 'true';
  const items = await evidenceService.listShipmentEvidence(req.user!.orgId, shipmentId, {
    includeVoided,
    principal: {
      userId: req.user!.userId,
      role: req.user!.role,
      magicLinkDisputeId: req.user!.magicLinkDisputeId,
      magicLinkShipmentId: req.user!.magicLinkShipmentId,
    },
  });
  res.json({ success: true, data: items });
});

export const getFile = asyncHandler(async (req: Request, res: Response) => {
  const variant = req.query.variant === 'preview' ? 'preview' : 'original';
  const access = await evidenceService.getEvidenceFileAccess({
    evidenceId: String(req.params.id),
    principal: {
      orgId: req.user!.orgId,
      userId: req.user!.userId,
      role: req.user!.role,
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
  res.setHeader('Cache-Control', 'private, max-age=60');
  fs.createReadStream(access.filePath).pipe(res);
  return undefined;
});
