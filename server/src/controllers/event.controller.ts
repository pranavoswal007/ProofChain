import type { Request, Response } from 'express';
import { PurchaseOrder, Shipment, WAREHOUSE_ALLOWED_EVENT_TYPES } from '../models';
import * as ledgerService from '../services/ledger.service';
import { isBlindReceivingForPO } from '../services/po.service';
import {
  getIntegrityStatusForPO,
  recordIntegrityFailureDetected,
} from '../services/security.service';
import { forbidden, notFound } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';

const PRICE_KEYS = new Set([
  'unitPrice',
  'totalValue',
  'financialImpact',
  'taxAmount',
  'totalInclTax',
  'taxTotal',
  'financialImpactInclTax',
  'heldAmount',
  'amount',
  'amountExTax',
]);

function filterAndRedactEventsForWarehouse(
  events: Awaited<ReturnType<typeof ledgerService.getChainEvents>>,
) {
  const scrub = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(scrub);
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) {
        if (PRICE_KEYS.has(k)) continue;
        out[k] = scrub(v);
      }
      return out;
    }
    return val;
  };

  return events
    .filter((ev) => WAREHOUSE_ALLOWED_EVENT_TYPES.has(ev.type))
    .map((ev) => ({
      ...ev.toObject(),
      payload: scrub(ev.payload) as Record<string, unknown>,
    }));
}

export const listByShipment = asyncHandler(async (req: Request, res: Response) => {
  const shipmentId = String(req.params.shipmentId);
  const shipment = await Shipment.findOne({
    _id: shipmentId,
    orgId: req.user!.orgId,
  }).lean();
  if (!shipment) throw notFound('Shipment');

  if (req.user!.role === 'Warehouse' && shipment.receivedBy?.toString() !== req.user!.userId) {
    throw forbidden('Warehouse users can only inspect events for shipments they received');
  }

  const po = await PurchaseOrder.findById(shipment.poId).select('blindReceiving').lean();
  if (
    req.user!.role === 'Warehouse' &&
    (await isBlindReceivingForPO(req.user!.orgId, po?.blindReceiving))
  ) {
    throw forbidden('Ledger event payloads are restricted in blind receiving mode');
  }

  const rawEvents = await ledgerService.getChainEvents(
    req.user!.orgId,
    shipment.poId,
    shipment._id,
  );
  const events =
    req.user!.role === 'Warehouse' ? filterAndRedactEventsForWarehouse(rawEvents) : rawEvents;
  res.json({ success: true, data: events });
});

export const verifyShipmentChain = asyncHandler(async (req: Request, res: Response) => {
  const shipmentId = String(req.params.shipmentId);
  const shipment = await Shipment.findOne({
    _id: shipmentId,
    orgId: req.user!.orgId,
  }).lean();
  if (!shipment) throw notFound('Shipment');

  const verification = await ledgerService.verifyChain(shipment.poId);
  res.json({ success: true, data: verification });
});

export const listByPO = asyncHandler(async (req: Request, res: Response) => {
  const poId = String(req.params.id);
  const po = await PurchaseOrder.findOne({
    _id: poId,
    orgId: req.user!.orgId,
  }).lean();
  if (!po) throw notFound('PurchaseOrder');

  if (
    req.user!.role === 'Warehouse' &&
    (await isBlindReceivingForPO(req.user!.orgId, po.blindReceiving))
  ) {
    throw forbidden('Ledger event payloads are restricted in blind receiving mode');
  }

  const rawEvents = await ledgerService.getChainEvents(req.user!.orgId, po._id);
  const events =
    req.user!.role === 'Warehouse' ? filterAndRedactEventsForWarehouse(rawEvents) : rawEvents;
  res.json({ success: true, data: events });
});

export const verifyPOChain = asyncHandler(async (req: Request, res: Response) => {
  const poId = String(req.params.id);
  const po = await PurchaseOrder.findOne({
    _id: poId,
    orgId: req.user!.orgId,
  }).lean();
  if (!po) throw notFound('PurchaseOrder');

  const verification = await ledgerService.verifyChain(po._id);
  if (!verification.valid) {
    await recordIntegrityFailureDetected({
      orgId: req.user!.orgId,
      poId: po._id,
      brokenAtIndex: verification.brokenAtIndex,
      observedHeadHash: verification.observedHeadHash,
      reason: verification.reason ?? 'Chain verification mismatch',
    });
  }
  const integrityStatus = await getIntegrityStatusForPO(po._id, req.user!.orgId, verification);
  res.json({
    success: true,
    data: {
      ...verification,
      acknowledged: integrityStatus.acknowledged,
      acknowledgementReason: integrityStatus.acknowledgementReason ?? null,
      acknowledgedAt: integrityStatus.acknowledgedAt ?? null,
    },
  });
});
