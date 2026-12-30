import { env } from '../config/env';
import {
  Dispute,
  Organization,
  PurchaseOrder,
  Shipment,
  Supplier,
  type DiscrepancyClassification,
  type IDispute,
  type IDisputeDiscrepancy,
  type IPOLineItem,
  type IPurchaseOrder,
  type IShipment,
  type IShipmentLineItem,
  type PurchaseOrderStatus,
  type ShipmentStatus,
} from '../models';
import { invalidateOrgAnalyticsCache } from './analyticsCache.service';
import { recomputePaymentHold } from './dispute.service';
import { appendEvent } from './ledger.service';
import { createStructuredNotification } from './notification.service';

export interface LineItemReconciliation {
  sku: string;
  name: string;
  orderedQty: number;
  receivedQty: number;
  damagedQty: number;
  /** Usable units received = receivedQty - damagedQty */
  goodQty: number;
  /** Signed discrepancy = orderedQty - goodQty (>0 means shortfall, <0 means overage) */
  discrepancy: number;
  /** Absolute discrepancy magnitude */
  discrepancyQty: number;
  classification: DiscrepancyClassification;
  unitPrice: number;
  financialImpact: number;
}

export interface ReconciliationSummary {
  items: LineItemReconciliation[];
  discrepancies: IDisputeDiscrepancy[];
  hasDiscrepancy: boolean;
  hasDamageOrOverage: boolean;
  totalFinancialImpact: number;
  overallStatus: 'matched' | 'partial' | 'discrepancy';
}

function toMinorUnits(value: number): number {
  return Math.round(value);
}

/**
 * Pure, deterministic reconciliation across a Purchase Order and all its non-draft Shipments.
 *
 * Rules:
 * - Shortage discrepancies only trigger when `isFinalDelivery === true`.
 * - Damage or overage discrepancies trigger immediately, even on partial deliveries (`isFinalDelivery === false`).
 * - Partial deliveries with zero damage/overage and `goodQty < orderedQty` classify overallStatus as `'partial'`.
 */
export function reconcileLineItems(
  poLineItems: ReadonlyArray<IPOLineItem>,
  shipments: ReadonlyArray<{ lineItems: ReadonlyArray<IShipmentLineItem> }>,
  options: { isFinalDelivery?: boolean } = {},
): ReconciliationSummary {
  const isFinalDelivery = options.isFinalDelivery ?? false;
  const cumulativeBySku = new Map<string, { receivedQty: number; damagedQty: number }>();

  for (const shipment of shipments) {
    for (const line of shipment.lineItems) {
      const sku = line.sku.toUpperCase();
      const prev = cumulativeBySku.get(sku) ?? { receivedQty: 0, damagedQty: 0 };
      cumulativeBySku.set(sku, {
        receivedQty: prev.receivedQty + line.receivedQty,
        damagedQty: prev.damagedQty + (line.damagedQty ?? 0),
      });
    }
  }

  const items: LineItemReconciliation[] = [];
  const discrepancies: IDisputeDiscrepancy[] = [];
  let totalFinancialImpact = 0;
  let hasDamageOrOverage = false;

  const knownSkus = new Set(poLineItems.map((i) => i.sku.toUpperCase()));

  for (const poItem of poLineItems) {
    const sku = poItem.sku.toUpperCase();
    const totals = cumulativeBySku.get(sku) ?? { receivedQty: 0, damagedQty: 0 };
    const goodQty = totals.receivedQty - totals.damagedQty;
    const discrepancy = poItem.orderedQty - goodQty;
    const discrepancyQty = Math.abs(discrepancy);

    let classification: DiscrepancyClassification = 'matched';

    if (discrepancy < 0) {
      classification = 'overage';
      hasDamageOrOverage = true;
    } else if (discrepancy > 0) {
      if (totals.damagedQty > 0 && totals.receivedQty >= poItem.orderedQty) {
        classification = 'damaged';
        hasDamageOrOverage = true;
      } else {
        classification = 'shortage';
        if (totals.damagedQty > 0) {
          hasDamageOrOverage = true;
        }
      }
    } else if (totals.damagedQty > 0) {
      classification = 'damaged';
      hasDamageOrOverage = true;
    }

    const impactQty =
      classification === 'damaged' && discrepancy === 0 ? totals.damagedQty : discrepancyQty;
    const financialImpact = toMinorUnits(impactQty * poItem.unitPrice);

    const record: LineItemReconciliation = {
      sku,
      name: poItem.name,
      orderedQty: poItem.orderedQty,
      receivedQty: totals.receivedQty,
      damagedQty: totals.damagedQty,
      goodQty,
      discrepancy,
      discrepancyQty: impactQty,
      classification,
      unitPrice: poItem.unitPrice,
      financialImpact,
    };

    items.push(record);

    if (classification !== 'matched') {
      // On a non-final partial delivery without damage/overage, unreceived balance is still pending.
      if (!isFinalDelivery && classification === 'shortage' && totals.damagedQty === 0) {
        continue;
      }

      // If non-final partial delivery has BOTH missing units and damaged units,
      // only immediately dispute the damaged portion until final delivery or Close Receiving.
      if (!isFinalDelivery && classification === 'shortage' && totals.damagedQty > 0) {
        const damagedImpact = toMinorUnits(totals.damagedQty * poItem.unitPrice);
        totalFinancialImpact = toMinorUnits(totalFinancialImpact + damagedImpact);
        discrepancies.push({
          sku,
          name: poItem.name,
          orderedQty: poItem.orderedQty,
          receivedQty: totals.receivedQty,
          damagedQty: totals.damagedQty,
          goodQty,
          discrepancyQty: totals.damagedQty,
          classification: 'damaged',
          unitPrice: poItem.unitPrice,
          financialImpact: damagedImpact,
          taxRateBps: 0,
          taxAmount: 0,
          totalInclTax: damagedImpact,
        });
        continue;
      }

      totalFinancialImpact = toMinorUnits(totalFinancialImpact + financialImpact);
      discrepancies.push({
        sku,
        name: poItem.name,
        orderedQty: poItem.orderedQty,
        receivedQty: totals.receivedQty,
        damagedQty: totals.damagedQty,
        goodQty,
        discrepancyQty: impactQty,
        classification,
        unitPrice: poItem.unitPrice,
        financialImpact,
        taxRateBps: 0,
        taxAmount: 0,
        totalInclTax: financialImpact,
      });
    }
  }

  for (const [sku, totals] of cumulativeBySku.entries()) {
    if (!knownSkus.has(sku) && totals.receivedQty > 0) {
      hasDamageOrOverage = true;
      const goodQty = totals.receivedQty - totals.damagedQty;
      const unexpectedItem: LineItemReconciliation = {
        sku,
        name: `Unordered SKU (${sku})`,
        orderedQty: 0,
        receivedQty: totals.receivedQty,
        damagedQty: totals.damagedQty,
        goodQty,
        discrepancy: -goodQty,
        discrepancyQty: totals.receivedQty,
        classification: 'overage',
        unitPrice: 0,
        financialImpact: 0,
      };
      items.push(unexpectedItem);
      discrepancies.push({
        sku,
        name: unexpectedItem.name,
        orderedQty: 0,
        receivedQty: totals.receivedQty,
        damagedQty: totals.damagedQty,
        goodQty,
        discrepancyQty: totals.receivedQty,
        classification: 'overage',
        unitPrice: 0,
        financialImpact: 0,
        taxRateBps: 0,
        taxAmount: 0,
        totalInclTax: 0,
      });
    }
  }

  const hasDiscrepancy = discrepancies.length > 0;
  let overallStatus: 'matched' | 'partial' | 'discrepancy' = 'matched';
  if (hasDiscrepancy) {
    overallStatus = 'discrepancy';
  } else if (!isFinalDelivery && items.some((item) => item.goodQty < item.orderedQty)) {
    overallStatus = 'partial';
  }

  return {
    items,
    discrepancies,
    hasDiscrepancy,
    hasDamageOrOverage,
    totalFinancialImpact,
    overallStatus,
  };
}

async function upsertDisputeForPO(params: {
  po: IPurchaseOrder;
  shipmentId?: IShipment['_id'];
  actorId: string;
  summary: ReconciliationSummary;
}): Promise<{ dispute: IDispute; action: 'opened' | 'updated' }> {
  const reasonsSummary = params.summary.discrepancies
    .map(
      (d) =>
        `${d.sku} (${d.classification}: ordered ${d.orderedQty}, good ${d.goodQty}, damaged ${d.damagedQty})`,
    )
    .join('; ');

  // Idempotency: update an existing unresolved dispute on the same PO; if previous is Resolved, open a new one.
  const existingOpen = await Dispute.findOne({
    orgId: params.po.orgId,
    poId: params.po._id,
    status: { $ne: 'Resolved' },
  });

  if (existingOpen) {
    if (params.shipmentId) {
      existingOpen.shipmentId = params.shipmentId;
    }
    existingOpen.discrepancies = params.summary.discrepancies;
    existingOpen.financialImpact = params.summary.totalFinancialImpact;
    existingOpen.taxTotal = 0;
    existingOpen.financialImpactInclTax = params.summary.totalFinancialImpact;
    existingOpen.reason = `Automated reconciliation discrepancy on ${params.po.poNumber}: ${reasonsSummary}`;
    await existingOpen.save();

    await appendEvent({
      orgId: params.po.orgId,
      chainId: params.po._id,
      shipmentId: params.shipmentId ?? null,
      type: 'DISPUTE_UPDATED',
      actor: params.actorId,
      payload: {
        disputeId: existingOpen._id.toString(),
        poNumber: params.po.poNumber,
        financialImpact: existingOpen.financialImpact,
        discrepancies: params.summary.discrepancies,
      },
    });

    await recomputePaymentHold(params.po._id, params.actorId);
    return { dispute: existingOpen, action: 'updated' };
  }

  const org = await Organization.findById(params.po.orgId).lean();
  const slaDays = org?.settings?.defaultSlaDays ?? env.DEFAULT_DISPUTE_SLA_DAYS;
  const slaDeadline = new Date(Date.now() + slaDays * 24 * 60 * 60 * 1000);

  const created = await Dispute.create({
    orgId: params.po.orgId,
    ...(params.shipmentId ? { shipmentId: params.shipmentId } : {}),
    poId: params.po._id,
    supplierId: params.po.supplierId,
    status: 'Open',
    version: 0,
    reason: `Automated reconciliation discrepancy on ${params.po.poNumber}: ${reasonsSummary}`,
    discrepancies: params.summary.discrepancies,
    financialImpact: params.summary.totalFinancialImpact,
    taxTotal: 0,
    financialImpactInclTax: params.summary.totalFinancialImpact,
    slaDeadline,
    createdBy: params.actorId,
  });

  await appendEvent({
    orgId: params.po.orgId,
    chainId: params.po._id,
    shipmentId: params.shipmentId ?? null,
    type: 'DISPUTE_OPENED',
    actor: params.actorId,
    payload: {
      disputeId: created._id.toString(),
      poNumber: params.po.poNumber,
      financialImpact: created.financialImpact,
      slaDeadline: created.slaDeadline.toISOString(),
      discrepancies: params.summary.discrepancies,
    },
  });

  await createStructuredNotification({
    orgId: params.po.orgId,
    type: 'DISPUTE_OPENED',
    targetRoles: ['Admin', 'Manager'],
    poId: params.po._id,
    disputeId: created._id,
    ...(params.shipmentId ? { shipmentId: params.shipmentId } : {}),
  });

  await recomputePaymentHold(params.po._id, params.actorId);
  return { dispute: created, action: 'opened' };
}

export interface ProcessShipmentReconciliationResult {
  summary: ReconciliationSummary;
  shipment: IShipment;
  dispute: IDispute | null;
}

/**
 * Reconciles a newly finalized shipment against its Purchase Order (including prior non-draft shipments).
 * Shortage disputes open only when `isFinalDelivery === true` (or `Close receiving` is invoked on the PO).
 * Damage/overage discrepancies open or update a dispute immediately, even on partial deliveries.
 */
export async function processShipmentReconciliation(params: {
  shipmentId: string;
  actorId: string;
}): Promise<ProcessShipmentReconciliationResult> {
  const shipment = await Shipment.findById(params.shipmentId);
  if (!shipment) {
    throw new Error(`Shipment ${params.shipmentId} not found`);
  }

  const po = await PurchaseOrder.findById(shipment.poId);
  if (!po) {
    throw new Error(`PurchaseOrder ${shipment.poId} not found`);
  }

  const allShipments = await Shipment.find({
    poId: po._id,
    status: { $ne: 'Draft' },
  }).sort({ receivedAt: 1, createdAt: 1 });

  const isFinalDelivery =
    shipment.isFinalDelivery || (shipment.isPartial !== undefined ? !shipment.isPartial : false);

  const summary = reconcileLineItems(po.lineItems, allShipments, {
    isFinalDelivery,
  });

  let nextShipmentStatus: ShipmentStatus = 'Matched';
  let nextPoStatus: PurchaseOrderStatus = 'Received';

  if (summary.overallStatus === 'discrepancy') {
    nextShipmentStatus = 'Discrepancy';
    // Keep PO in Partially Received while open disputes may receive replacement/extra units;
    // explicit Close receiving transitions PO to Closed.
    nextPoStatus = 'Partially Received';
  } else if (summary.overallStatus === 'partial') {
    nextShipmentStatus = 'Partial';
    nextPoStatus = 'Partially Received';
  } else {
    nextShipmentStatus = 'Matched';
    nextPoStatus = 'Received';
  }

  shipment.status = nextShipmentStatus;
  await shipment.save();

  po.status = nextPoStatus;
  await po.save();

  await appendEvent({
    orgId: po.orgId,
    chainId: po._id,
    shipmentId: shipment._id,
    type: 'RECONCILIATION_COMPLETED',
    actor: params.actorId,
    payload: {
      poId: po._id.toString(),
      poNumber: po.poNumber,
      shipmentId: shipment._id.toString(),
      isFinalDelivery,
      overallStatus: summary.overallStatus,
      totalFinancialImpact: summary.totalFinancialImpact,
      discrepancyCount: summary.discrepancies.length,
      items: summary.items,
    },
  });

  let dispute: IDispute | null = null;
  let disputeOpenedNew = false;

  if (summary.hasDiscrepancy) {
    const upserted = await upsertDisputeForPO({
      po,
      shipmentId: shipment._id,
      actorId: params.actorId,
      summary,
    });
    dispute = upserted.dispute;
    disputeOpenedNew = upserted.action === 'opened';
  } else {
    // If an open dispute already exists and subsequent units brought totals to matched,
    // update its figures for human review WITHOUT auto-resolving it.
    const existingOpen = await Dispute.findOne({
      orgId: po.orgId,
      poId: po._id,
      status: { $ne: 'Resolved' },
    });
    if (existingOpen) {
      existingOpen.shipmentId = shipment._id;
      existingOpen.discrepancies = [];
      existingOpen.financialImpact = 0;
      existingOpen.taxTotal = 0;
      existingOpen.financialImpactInclTax = 0;
      existingOpen.reason = `Cumulative quantities on ${po.poNumber} now match ordered totals; awaiting human resolution`;
      await existingOpen.save();

      await appendEvent({
        orgId: po.orgId,
        chainId: po._id,
        shipmentId: shipment._id,
        type: 'DISPUTE_UPDATED',
        actor: params.actorId,
        payload: {
          disputeId: existingOpen._id.toString(),
          poNumber: po.poNumber,
          financialImpact: 0,
          discrepancies: [],
          reasonCode: 'CUMULATIVE_MATCHED_PENDING_REVIEW',
        },
      });
      await recomputePaymentHold(po._id, params.actorId);
      dispute = existingOpen;
    }
  }

  // Update supplier performance metrics
  const supplier = await Supplier.findById(po.supplierId);
  if (supplier) {
    const totalShipments = supplier.ratingMetrics.totalShipments + 1;
    const disputeCount = supplier.ratingMetrics.disputeCount + (disputeOpenedNew ? 1 : 0);
    const accurateShipments = Math.max(0, totalShipments - disputeCount);
    const accuracyRate = Math.max(
      0,
      Math.min(100, Math.round((accurateShipments / totalShipments) * 1000) / 10),
    );
    const isOnTime = shipment.receivedAt <= po.expectedDeliveryDate;
    const prevOnTimeCount = Math.round(
      (supplier.ratingMetrics.onTimeRate / 100) * supplier.ratingMetrics.totalShipments,
    );
    const onTimeRate = Math.max(
      0,
      Math.min(
        100,
        Math.round(((prevOnTimeCount + (isOnTime ? 1 : 0)) / totalShipments) * 1000) / 10,
      ),
    );
    const score = Math.round(((accuracyRate * 0.6 + onTimeRate * 0.4) / 20) * 100) / 100;

    supplier.ratingMetrics.totalShipments = totalShipments;
    supplier.ratingMetrics.disputeCount = disputeCount;
    supplier.ratingMetrics.accuracyRate = accuracyRate;
    supplier.ratingMetrics.onTimeRate = onTimeRate;
    supplier.ratingMetrics.score = Math.max(1, Math.min(5, score));
    await supplier.save();
  }

  await invalidateOrgAnalyticsCache(po.orgId);

  return { summary, shipment, dispute };
}

/**
 * Closes receiving on a Purchase Order: forces final cumulative reconciliation across
 * all non-draft shipments so any remaining shortage opens or updates a Dispute.
 * Idempotent: calling when already Closed returns current state without duplicating events.
 */
export async function reconcileCloseReceiving(params: {
  po: IPurchaseOrder;
  actorId: string;
  notes?: string;
}): Promise<{
  po: IPurchaseOrder;
  summary: ReconciliationSummary;
  dispute: IDispute | null;
  alreadyClosed: boolean;
}> {
  const shipments = await Shipment.find({
    poId: params.po._id,
    status: { $ne: 'Draft' },
  }).sort({ receivedAt: 1, createdAt: 1 });

  const summary = reconcileLineItems(params.po.lineItems, shipments, {
    isFinalDelivery: true,
  });

  if (params.po.status === 'Closed') {
    const existingDispute = await Dispute.findOne({
      orgId: params.po.orgId,
      poId: params.po._id,
    }).sort({ createdAt: -1 });
    return {
      po: params.po,
      summary,
      dispute: existingDispute,
      alreadyClosed: true,
    };
  }

  params.po.status = 'Closed';
  if (params.notes !== undefined) {
    params.po.notes = params.notes;
  }
  await params.po.save();

  await appendEvent({
    orgId: params.po.orgId,
    chainId: params.po._id,
    type: 'PO_RECEIVING_CLOSED',
    actor: params.actorId,
    payload: {
      poId: params.po._id.toString(),
      poNumber: params.po.poNumber,
      overallStatus: summary.overallStatus,
      totalFinancialImpact: summary.totalFinancialImpact,
    },
  });

  let dispute: IDispute | null = null;
  if (summary.hasDiscrepancy) {
    const latestShipmentId = shipments[shipments.length - 1]?._id;
    const upserted = await upsertDisputeForPO({
      po: params.po,
      shipmentId: latestShipmentId,
      actorId: params.actorId,
      summary,
    });
    dispute = upserted.dispute;
  }

  await invalidateOrgAnalyticsCache(params.po.orgId);

  return { po: params.po, summary, dispute, alreadyClosed: false };
}
