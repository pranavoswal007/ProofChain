import type { Request, Response } from 'express';
import * as disputeService from '../services/dispute.service';
import * as emailOutboxService from '../services/emailOutbox.service';
import { asyncHandler } from '../utils/asyncHandler';

export const list = asyncHandler(async (req: Request, res: Response) => {
  const result = await disputeService.listDisputes(
    req.user!.orgId,
    req.query as Record<string, never>,
  );
  res.json({ success: true, data: result });
});

export const getById = asyncHandler(async (req: Request, res: Response) => {
  const dispute = await disputeService.getDisputeById(req.user!.orgId, String(req.params.id));
  res.json({ success: true, data: dispute });
});

export const transition = asyncHandler(async (req: Request, res: Response) => {
  const dispute = await disputeService.transitionDispute({
    orgId: req.user!.orgId,
    disputeId: String(req.params.id),
    actorId: req.user!.userId,
    actorRole: req.user!.role,
    to: req.body.to,
    expectedVersion: req.body.expectedVersion,
    reasonCode: req.body.reasonCode,
    notes: req.body.notes,
  });
  res.json({ success: true, data: dispute });
});

export const updateStatus = asyncHandler(async (req: Request, res: Response) => {
  const dispute = await disputeService.updateDisputeStatus(
    req.user!.orgId,
    String(req.params.id),
    req.user!.userId,
    req.body.status,
    req.body.notes,
    req.user!.role,
    req.body.expectedVersion,
  );
  res.json({ success: true, data: dispute });
});

export const proposeResolution = asyncHandler(async (req: Request, res: Response) => {
  const dispute = await disputeService.proposeDisputeResolution({
    orgId: req.user!.orgId,
    disputeId: String(req.params.id),
    actorId: req.user!.userId,
    actorRole: req.user!.role,
    expectedVersion: req.body.expectedVersion,
    input: req.body,
  });
  res.json({ success: true, data: dispute });
});

export const resolve = asyncHandler(async (req: Request, res: Response) => {
  const dispute = await disputeService.resolveDispute(
    req.user!.orgId,
    String(req.params.id),
    req.user!.userId,
    req.user!.role,
    req.body,
  );
  res.json({ success: true, data: dispute });
});

export const reopen = asyncHandler(async (req: Request, res: Response) => {
  const dispute = await disputeService.reopenDispute({
    orgId: req.user!.orgId,
    disputeId: String(req.params.id),
    actorId: req.user!.userId,
    actorRole: req.user!.role,
    reason: req.body.reason,
    expectedVersion: req.body.expectedVersion,
  });
  res.json({ success: true, data: dispute });
});

export const addComment = asyncHandler(async (req: Request, res: Response) => {
  const comment = await disputeService.addDisputeComment({
    orgId: req.user!.orgId,
    disputeId: String(req.params.id),
    actorId: req.user!.userId,
    actorName: req.user!.name,
    actorRole: req.user!.role,
    body: req.body.body,
    visibility: req.body.visibility,
  });
  res.status(201).json({ success: true, data: comment });
});

export const shareComment = asyncHandler(async (req: Request, res: Response) => {
  const result = await disputeService.shareDisputeComment({
    orgId: req.user!.orgId,
    disputeId: String(req.params.id),
    noteId: String(req.params.noteId),
    actorId: req.user!.userId,
    actorName: req.user!.name,
  });
  res.json({ success: true, data: result });
});

export const listOutbox = asyncHandler(async (req: Request, res: Response) => {
  const rows = await emailOutboxService.listDisputeOutboxRows(
    req.user!.orgId,
    String(req.params.id),
  );
  res.json({ success: true, data: rows });
});

export const resendOutbox = asyncHandler(async (req: Request, res: Response) => {
  const result = await disputeService.resendDisputeOutboxEmail({
    orgId: req.user!.orgId,
    disputeId: String(req.params.id),
    actorId: req.user!.userId,
    actorRole: req.user!.role,
  });
  res.json({ success: true, data: result });
});

export const issueMagicLink = asyncHandler(async (req: Request, res: Response) => {
  const ttlHoursRaw = req.body?.ttlHours;
  const ttlHours = typeof ttlHoursRaw === 'number' && ttlHoursRaw > 0 ? ttlHoursRaw : undefined;
  const result = await disputeService.issueSupplierMagicLink(
    req.user!.orgId,
    String(req.params.id),
    req.user!.userId,
    ttlHours,
    req.user!.role,
  );
  res.json({ success: true, data: result });
});

export const revokeMagicLink = asyncHandler(async (req: Request, res: Response) => {
  const result = await disputeService.revokeSupplierMagicLink(
    req.user!.orgId,
    String(req.params.id),
    req.user!.userId,
    req.params.tokenId ? String(req.params.tokenId) : undefined,
  );
  res.json({ success: true, data: result });
});
