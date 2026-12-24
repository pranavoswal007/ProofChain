import type { Request, Response } from 'express';
import * as poService from '../services/po.service';
import { asyncHandler } from '../utils/asyncHandler';

export const create = asyncHandler(async (req: Request, res: Response) => {
  const po = await poService.createPurchaseOrder(req.user!.orgId, req.user!.userId, req.body);
  res.status(201).json({ success: true, data: po });
});

export const list = asyncHandler(async (req: Request, res: Response) => {
  const result = await poService.listPurchaseOrders(req.user!.orgId, req.query, req.user!.role);
  res.json({ success: true, data: result });
});

export const getById = asyncHandler(async (req: Request, res: Response) => {
  const po = await poService.getPurchaseOrderById(
    req.user!.orgId,
    String(req.params.id),
    req.user!.role,
  );
  res.json({ success: true, data: po });
});

export const updateStatus = asyncHandler(async (req: Request, res: Response) => {
  const po = await poService.updatePurchaseOrderStatus(
    req.user!.orgId,
    String(req.params.id),
    req.body.status,
    req.body.notes,
  );
  res.json({ success: true, data: po });
});

export const closeReceiving = asyncHandler(async (req: Request, res: Response) => {
  const result = await poService.closePurchaseOrderReceiving(
    req.user!.orgId,
    String(req.params.id),
    req.user!.userId,
    req.body?.notes,
  );
  res.json({ success: true, data: result });
});
