import type { Request, Response } from 'express';
import { PurchaseOrder } from '../models';
import { getOrgReceivingFlags } from '../services/po.service';
import * as shipmentService from '../services/shipment.service';
import { asyncHandler } from '../utils/asyncHandler';

async function redactSubmissionForWarehouse(
  req: Request,
  result: Awaited<ReturnType<typeof shipmentService.submitDraftShipment>>,
) {
  if (req.user!.role !== 'Warehouse') return result;
  const [po, flags] = await Promise.all([
    PurchaseOrder.findById(result.shipment.poId).select('blindReceiving').lean(),
    getOrgReceivingFlags(req.user!.orgId),
  ]);
  const blind = typeof po?.blindReceiving === 'boolean' ? po.blindReceiving : flags.blindReceiving;

  if (blind) {
    // Strip all ordered quantities, discrepancy details, and dispute figures for Warehouse in blind mode
    return {
      shipment: {
        ...result.shipment.toObject(),
        status: 'Pending Verification',
      },
      ledgerReceipt: result.ledgerReceipt,
      blindSubmitted: true,
      idempotentReplay: result.idempotentReplay,
      message: 'Delivery recorded. Reconciliation details are restricted to Managers/Admins.',
    };
  }

  if (!flags.warehouseCanSeePrices) {
    return {
      ...result,
      summary: {
        ...result.summary,
        totalFinancialImpact: undefined,
        items: result.summary.items.map((item) => ({
          ...item,
          unitPrice: undefined,
          financialImpact: undefined,
        })),
      },
      dispute: result.dispute
        ? {
            ...result.dispute.toObject(),
            financialImpact: undefined,
            discrepancies: result.dispute.discrepancies.map((d) => ({
              ...d,
              unitPrice: undefined,
              financialImpact: undefined,
            })),
          }
        : null,
    };
  }

  return result;
}

export const createDraft = asyncHandler(async (req: Request, res: Response) => {
  const result = await shipmentService.createOrReuseDraftShipment(
    req.user!.orgId,
    req.user!.userId,
    req.body,
  );
  res.status(result.reused ? 200 : 201).json({ success: true, data: result });
});

export const submitDraft = asyncHandler(async (req: Request, res: Response) => {
  const result = await shipmentService.submitDraftShipment(
    req.user!.orgId,
    req.user!.userId,
    String(req.params.id),
    req.body,
  );
  const safeResult = await redactSubmissionForWarehouse(req, result);
  res.status(result.idempotentReplay ? 200 : 201).json({ success: true, data: safeResult });
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const result = await shipmentService.createAndReconcileShipment(
    req.user!.orgId,
    req.user!.userId,
    req.body,
  );
  const safeResult = await redactSubmissionForWarehouse(req, result);
  res.status(result.idempotentReplay ? 200 : 201).json({ success: true, data: safeResult });
});

export const checkDeliveryNo = asyncHandler(async (req: Request, res: Response) => {
  const status = await shipmentService.checkDeliveryNoOnPO(
    req.user!.orgId,
    String(req.query.poId),
    String(req.query.deliveryNo),
    req.query.excludeShipmentId ? String(req.query.excludeShipmentId) : undefined,
  );
  res.json({ success: true, data: status });
});

export const list = asyncHandler(async (req: Request, res: Response) => {
  const result = await shipmentService.listShipments(req.user!.orgId, req.query, req.user!.role);
  res.json({ success: true, data: result });
});

export const getById = asyncHandler(async (req: Request, res: Response) => {
  const shipment = await shipmentService.getShipmentById(
    req.user!.orgId,
    String(req.params.id),
    req.user!.role,
  );
  res.json({ success: true, data: shipment });
});
