import {
  Organization,
  PurchaseOrder,
  Shipment,
  Supplier,
  type IPOLineItem,
  type PurchaseOrderStatus,
} from '../models';
import { badRequest, conflict, notFound } from '../utils/AppError';
import { buildPagination, formatPaginatedResponse } from '../utils/pagination';
import { invalidateOrgAnalyticsCache } from './analyticsCache.service';
import { appendEvent } from './ledger.service';
import { reconcileCloseReceiving } from './reconciliation.service';
import { getIntegrityStatusForPO } from './security.service';

export async function getOrgReceivingFlags(orgId: string): Promise<{
  blindReceiving: boolean;
  warehouseCanSeePrices: boolean;
}> {
  const org = await Organization.findById(orgId)
    .select('settings.blindReceiving settings.warehouseCanSeePrices')
    .lean();
  return {
    blindReceiving: Boolean(org?.settings?.blindReceiving),
    warehouseCanSeePrices: Boolean(org?.settings?.warehouseCanSeePrices),
  };
}

export async function isBlindReceivingForPO(
  orgId: string,
  poBlindReceiving?: boolean | null,
): Promise<boolean> {
  if (typeof poBlindReceiving === 'boolean') return poBlindReceiving;
  const org = await Organization.findById(orgId).select('settings.blindReceiving').lean();
  return Boolean(org?.settings?.blindReceiving);
}

const NEUTRAL_BLIND_PO_STATUSES = new Set<string>(['Open', 'Partially Received', 'Received']);

export function sanitizePOForRole<
  T extends {
    status?: string;
    blindReceiving?: boolean;
    totalValue?: number;
    lineItems?: Array<{ sku: string; name: string; orderedQty?: number; unitPrice?: number }>;
  },
>(po: T, role: string, orgBlindDefault: boolean, warehouseCanSeePrices = false) {
  const effectiveBlind =
    typeof po.blindReceiving === 'boolean' ? po.blindReceiving : orgBlindDefault;

  if (role !== 'Warehouse') {
    return { ...po, effectiveBlindReceiving: effectiveBlind };
  }

  const hidePrices = !warehouseCanSeePrices || effectiveBlind;

  if (effectiveBlind) {
    // Mask Received vs Partially Received under a neutral status so Warehouse cannot infer match outcome
    const neutralStatus =
      po.status && NEUTRAL_BLIND_PO_STATUSES.has(po.status) ? 'In Receiving' : po.status;
    return {
      ...po,
      status: neutralStatus,
      effectiveBlindReceiving: true,
      totalValue: undefined,
      lineItems: (po.lineItems ?? []).map((li) => ({
        sku: li.sku,
        name: li.name,
      })),
    };
  }

  if (hidePrices) {
    return {
      ...po,
      effectiveBlindReceiving: false,
      totalValue: undefined,
      lineItems: (po.lineItems ?? []).map((li) => ({
        sku: li.sku,
        name: li.name,
        ...(li.orderedQty !== undefined ? { orderedQty: li.orderedQty } : {}),
      })),
    };
  }

  return { ...po, effectiveBlindReceiving: false };
}

export async function createPurchaseOrder(
  orgId: string,
  userId: string,
  input: {
    poNumber: string;
    supplierId: string;
    lineItems: IPOLineItem[];
    expectedDeliveryDate: Date;
    status?: 'Draft' | 'Open';
    blindReceiving?: boolean;
    notes?: string;
  },
) {
  const supplier = await Supplier.findOne({ _id: input.supplierId, orgId });
  if (!supplier) {
    throw notFound('Supplier');
  }

  const existing = await PurchaseOrder.findOne({
    orgId,
    poNumber: input.poNumber.toUpperCase(),
  });
  if (existing) {
    throw conflict(`Purchase order ${input.poNumber} already exists`);
  }

  // Exact integer minor currency units
  const totalValue = Math.round(
    input.lineItems.reduce((sum, item) => sum + item.orderedQty * Math.round(item.unitPrice), 0),
  );

  const po = await PurchaseOrder.create({
    orgId,
    poNumber: input.poNumber.toUpperCase(),
    supplierId: supplier._id,
    lineItems: input.lineItems,
    expectedDeliveryDate: input.expectedDeliveryDate,
    status: input.status ?? 'Open',
    totalValue,
    ...(input.blindReceiving !== undefined ? { blindReceiving: input.blindReceiving } : {}),
    notes: input.notes,
    createdBy: userId,
  });

  supplier.ratingMetrics.totalOrders += 1;
  await supplier.save();

  await appendEvent({
    orgId,
    chainId: po._id,
    type: 'PO_CREATED',
    actor: userId,
    payload: {
      poId: po._id.toString(),
      poNumber: po.poNumber,
      supplierId: supplier._id.toString(),
      totalValue: po.totalValue,
      expectedDeliveryDate: po.expectedDeliveryDate.toISOString(),
      lineItems: input.lineItems,
    },
  });

  return (await PurchaseOrder.findById(po._id)) ?? po;
}

export async function listPurchaseOrders(
  orgId: string,
  query: {
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    search?: string;
    status?: PurchaseOrderStatus;
    supplierId?: string;
    fromDate?: Date;
    toDate?: Date;
  },
  role = 'Admin',
) {
  const pagination = buildPagination(
    query,
    ['createdAt', 'expectedDeliveryDate', 'totalValue', 'poNumber', 'status'],
    'createdAt',
  );

  const filter: Record<string, unknown> = { orgId };
  if (query.status) filter.status = query.status;
  if (query.supplierId) filter.supplierId = query.supplierId;
  if (query.search) {
    filter.$or = [
      { poNumber: { $regex: query.search, $options: 'i' } },
      { 'lineItems.sku': { $regex: query.search, $options: 'i' } },
      { 'lineItems.name': { $regex: query.search, $options: 'i' } },
    ];
  }
  if (query.fromDate || query.toDate) {
    const dateRange: Record<string, Date> = {};
    if (query.fromDate) dateRange.$gte = query.fromDate;
    if (query.toDate) dateRange.$lte = query.toDate;
    filter.expectedDeliveryDate = dateRange;
  }

  const [orgFlags, rawItems, total] = await Promise.all([
    getOrgReceivingFlags(orgId),
    PurchaseOrder.find(filter)
      .populate('supplierId', 'name email ratingMetrics')
      .sort({ [pagination.sortBy]: pagination.sortOrder })
      .skip(pagination.skip)
      .limit(pagination.limit)
      .lean(),
    PurchaseOrder.countDocuments(filter),
  ]);

  const items = rawItems.map((po) =>
    sanitizePOForRole(po, role, orgFlags.blindReceiving, orgFlags.warehouseCanSeePrices),
  );

  return formatPaginatedResponse(items, total, pagination);
}

export async function getPurchaseOrderById(orgId: string, poId: string, role = 'Admin') {
  const [orgFlags, po] = await Promise.all([
    getOrgReceivingFlags(orgId),
    PurchaseOrder.findOne({ _id: poId, orgId })
      .populate('supplierId', 'name email contact ratingMetrics')
      .lean(),
  ]);
  if (!po) throw notFound('PurchaseOrder');
  const sanitized = sanitizePOForRole(
    po,
    role,
    orgFlags.blindReceiving,
    orgFlags.warehouseCanSeePrices,
  );

  // Only roles permitted to see BOTH ordered quantities and non-hidden pricing receive fulfillmentSummary/fillRatio
  const canExposeFillRatio =
    role === 'Admin' ||
    role === 'Manager' ||
    (role === 'Warehouse' && !sanitized.effectiveBlindReceiving && orgFlags.warehouseCanSeePrices);

  let fulfillmentSummary:
    { orderedUnits: number; receivedGoodUnits: number; fillRatio: number } | undefined;

  if (canExposeFillRatio) {
    const shipments = await Shipment.find({
      poId: po._id,
      orgId,
      status: { $ne: 'Draft' },
    })
      .select('lineItems')
      .lean();

    const orderedUnits = (po.lineItems ?? []).reduce((sum, li) => sum + (li.orderedQty ?? 0), 0);
    let receivedGoodUnits = 0;
    for (const s of shipments) {
      for (const li of s.lineItems ?? []) {
        receivedGoodUnits += Math.max(0, (li.receivedQty ?? 0) - (li.damagedQty ?? 0));
      }
    }
    const fillRatio =
      orderedUnits > 0
        ? Math.min(2, Math.round((receivedGoodUnits / orderedUnits) * 1000) / 1000)
        : 0;
    fulfillmentSummary = { orderedUnits, receivedGoodUnits, fillRatio };
  }

  if (role === 'Admin' || role === 'Manager') {
    const integrityStatus = await getIntegrityStatusForPO(po._id, orgId);
    return { ...sanitized, fulfillmentSummary, integrityStatus };
  }
  return fulfillmentSummary ? { ...sanitized, fulfillmentSummary } : sanitized;
}

export async function updatePurchaseOrderStatus(
  orgId: string,
  poId: string,
  status: PurchaseOrderStatus,
  notes?: string,
) {
  const po = await PurchaseOrder.findOne({ _id: poId, orgId });
  if (!po) throw notFound('PurchaseOrder');

  po.status = status;
  if (notes !== undefined) po.notes = notes;
  await po.save();
  await invalidateOrgAnalyticsCache(orgId);
  return po;
}

export async function closePurchaseOrderReceiving(
  orgId: string,
  poId: string,
  actorId: string,
  notes?: string,
) {
  const po = await PurchaseOrder.findOne({ _id: poId, orgId });
  if (!po) throw notFound('PurchaseOrder');

  if (po.status === 'Cancelled') {
    throw badRequest(`Cannot close receiving on a purchase order with status '${po.status}'`);
  }

  const closed = await reconcileCloseReceiving({ po, actorId, notes });
  await invalidateOrgAnalyticsCache(orgId);
  return closed;
}
