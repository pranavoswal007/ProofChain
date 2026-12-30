import crypto from 'crypto';
import {
  Dispute,
  Evidence,
  Organization,
  PurchaseOrder,
  Shipment,
  type IShipmentLineItem,
  type ShipmentStatus,
} from '../models';
import { emitDisputeEvent, emitShipmentReconciled } from '../sockets';
import { AppError, badRequest, conflict, notFound } from '../utils/AppError';
import { canonicalJson, sha256 } from '../utils/crypto';
import { buildPagination, formatPaginatedResponse } from '../utils/pagination';
import { invalidateOrgAnalyticsCache } from './analyticsCache.service';
import {
  buildCountAttestation,
  deleteStoredEvidenceFiles,
  revalidateShipmentEvidence,
} from './evidence.service';
import { appendEvent } from './ledger.service';
import { createMutableNote, ensureUserParty } from './party.service';
import { getOrgReceivingFlags, sanitizePOForRole } from './po.service';
import { processShipmentReconciliation, reconcileLineItems } from './reconciliation.service';

const DRAFT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function computeShipmentRequestHash(params: {
  poId: string;
  deliveryNo: string;
  lineItems: IShipmentLineItem[];
  isFinalDelivery: boolean;
  carrier?: string;
  trackingNumber?: string;
  notes?: string;
}): string {
  return sha256(
    canonicalJson({
      poId: params.poId,
      deliveryNo: params.deliveryNo.toUpperCase(),
      lineItems: params.lineItems.map((l) => ({
        sku: l.sku.toUpperCase(),
        receivedQty: l.receivedQty,
        damagedQty: l.damagedQty ?? 0,
        damageReason: l.damageReason ?? '',
        notes: l.notes ?? '',
      })),
      isFinalDelivery: params.isFinalDelivery,
      carrier: params.carrier ?? '',
      trackingNumber: params.trackingNumber ?? '',
      notes: params.notes ?? '',
    }),
  );
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function cleanupStaleDrafts(orgId?: string): Promise<number> {
  const cutoff = new Date(Date.now() - DRAFT_RETENTION_MS);
  const filter: Record<string, unknown> = {
    status: 'Draft',
    updatedAt: { $lt: cutoff },
  };
  if (orgId) filter.orgId = orgId;

  const staleDrafts = await Shipment.find(filter).select('_id').lean();
  if (staleDrafts.length === 0) return 0;

  const staleIds = staleDrafts.map((d) => d._id);
  const staleEvidences = await Evidence.find({ shipmentId: { $in: staleIds } })
    .select('storageKey previewStorageKey cloudinaryPublicId previewCloudinaryPublicId')
    .lean();

  // Delete stored local/Cloudinary files of stale drafts, never touching Event ledger
  await deleteStoredEvidenceFiles(staleEvidences);
  await Evidence.deleteMany({ shipmentId: { $in: staleIds } });
  const result = await Shipment.deleteMany({ _id: { $in: staleIds } });
  return result.deletedCount ?? 0;
}

async function waitForFinalizedShipment(orgId: string, filter: Record<string, unknown>) {
  for (let i = 0; i < 30; i += 1) {
    const doc = await Shipment.findOne({ orgId, ...filter });
    if (doc && doc.status !== 'Draft' && doc.status !== 'Pending Verification') {
      return doc;
    }
    await sleep(50);
  }
  return Shipment.findOne({ orgId, ...filter });
}

function formatLedgerReceipt(ledgerHead?: { seq?: number | null; hash?: string | null }) {
  if (ledgerHead && typeof ledgerHead.seq === 'number' && typeof ledgerHead.hash === 'string') {
    return {
      seq: ledgerHead.seq,
      hash: ledgerHead.hash,
      shortHash: ledgerHead.hash.slice(0, 12),
    };
  }
  return null;
}

export async function checkDeliveryNoOnPO(
  orgId: string,
  poId: string,
  deliveryNo: string,
  excludeShipmentId?: string,
) {
  const normalized = deliveryNo.trim().toUpperCase();
  const baseFilter: Record<string, unknown> = {
    orgId,
    deliveryNo: normalized,
    status: { $ne: 'Draft' },
  };
  if (excludeShipmentId) {
    baseFilter._id = { $ne: excludeShipmentId };
  }
  const existingOrg = await Shipment.findOne(baseFilter).select('poId').lean();
  return {
    duplicateOnPo: Boolean(existingOrg && existingOrg.poId.toString() === poId),
    duplicateInOrg: Boolean(existingOrg),
  };
}

async function buildIdempotentReplayResult(orgId: string, shipmentId: string) {
  const shipment = await Shipment.findOne({ _id: shipmentId, orgId });
  if (!shipment) throw notFound('Shipment');

  const po = await PurchaseOrder.findOne({ _id: shipment.poId, orgId });
  if (!po) throw notFound('PurchaseOrder');

  const allShipments = await Shipment.find({
    poId: po._id,
    status: { $ne: 'Draft' },
  }).sort({ receivedAt: 1, createdAt: 1 });

  const summary = reconcileLineItems(po.lineItems, allShipments, {
    isFinalDelivery: shipment.isFinalDelivery,
  });

  const dispute = await Dispute.findOne({
    orgId,
    poId: po._id,
    status: { $ne: 'Resolved' },
  });

  return {
    summary,
    shipment,
    dispute,
    ledgerReceipt: formatLedgerReceipt(po.ledgerHead),
    idempotentReplay: true,
  };
}

export async function createOrReuseDraftShipment(
  orgId: string,
  userId: string,
  input: {
    poId: string;
    deliveryNo?: string;
    idempotencyKey?: string;
  },
) {
  const po = await PurchaseOrder.findOne({ _id: input.poId, orgId });
  if (!po) throw notFound('PurchaseOrder');
  if (po.status === 'Closed') {
    throw conflict('Cannot start receiving on a closed purchase order');
  }
  if (po.status === 'Cancelled') {
    throw badRequest('Cannot start receiving on a cancelled purchase order');
  }

  void cleanupStaleDrafts(orgId).catch(() => undefined);

  if (input.idempotencyKey) {
    const existing = await Shipment.findOne({ orgId, idempotencyKey: input.idempotencyKey });
    if (existing) {
      return { shipment: existing, reused: true };
    }
  }

  const deliveryNo =
    input.deliveryNo?.toUpperCase() ??
    `DRAFT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const draft = await Shipment.create({
    orgId,
    poId: po._id,
    deliveryNo,
    receivedBy: userId,
    receivedAt: new Date(),
    lineItems: [],
    status: 'Draft',
    isFinalDelivery: false,
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
  });

  return { shipment: draft, reused: false };
}

export async function submitDraftShipment(
  orgId: string,
  userId: string,
  shipmentId: string,
  input: {
    deliveryNo: string;
    receivedAt?: Date;
    lineItems: IShipmentLineItem[];
    isFinalDelivery?: boolean;
    isPartial?: boolean;
    idempotencyKey?: string;
    lowPhotoReason?: string;
    carrier?: string;
    trackingNumber?: string;
    notes?: string;
  },
) {
  const existingTarget = await Shipment.findOne({ _id: shipmentId, orgId }).lean();
  if (!existingTarget && !input.idempotencyKey) {
    throw notFound('Shipment');
  }

  const isFinalDelivery =
    input.isFinalDelivery !== undefined
      ? input.isFinalDelivery
      : input.isPartial !== undefined
        ? !input.isPartial
        : false;

  const poIdForHash = existingTarget?.poId?.toString() ?? '';
  const requestHash = computeShipmentRequestHash({
    poId: poIdForHash,
    deliveryNo: input.deliveryNo,
    lineItems: input.lineItems,
    isFinalDelivery,
    carrier: input.carrier,
    trackingNumber: input.trackingNumber,
    notes: input.notes,
  });

  if (input.idempotencyKey) {
    const alreadyByKey = await waitForFinalizedShipment(orgId, {
      idempotencyKey: input.idempotencyKey,
      status: { $ne: 'Draft' },
    });
    if (alreadyByKey) {
      const winnerHash = computeShipmentRequestHash({
        poId: alreadyByKey.poId.toString(),
        deliveryNo: alreadyByKey.deliveryNo,
        lineItems: alreadyByKey.lineItems,
        isFinalDelivery: alreadyByKey.isFinalDelivery,
        carrier: alreadyByKey.carrier,
        trackingNumber: alreadyByKey.trackingNumber,
        notes: alreadyByKey.notes,
      });
      if ((alreadyByKey.idempotencyRequestHash ?? winnerHash) !== requestHash) {
        throw new AppError(
          'Idempotency key was already used with a different payload',
          422,
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
        );
      }
      return buildIdempotentReplayResult(orgId, alreadyByKey._id.toString());
    }
  }

  if (!existingTarget) {
    throw notFound('Shipment');
  }

  const po = await PurchaseOrder.findOne({ _id: existingTarget.poId, orgId });
  if (!po) throw notFound('PurchaseOrder');
  if (po.status === 'Closed') {
    throw conflict('Cannot record shipment after purchase order receiving is closed');
  }
  if (po.status === 'Cancelled') {
    throw badRequest('Cannot record shipment against a cancelled purchase order');
  }

  const normalizedDeliveryNo = input.deliveryNo.toUpperCase();
  const duplicateDelivery = await Shipment.findOne({
    orgId,
    deliveryNo: normalizedDeliveryNo,
    _id: { $ne: existingTarget._id },
  });
  if (duplicateDelivery) {
    throw conflict(`Shipment with delivery number ${input.deliveryNo} already exists`);
  }

  // Verify required signatures, photo policy & count attestation consistency before claiming the draft
  const [orgDoc, activeSignatures, activePhotoCount] = await Promise.all([
    Organization.findById(orgId)
      .select('settings.requireDriverSignatureOrReason settings.minDeliveryPhotos')
      .lean(),
    Evidence.find({
      orgId,
      shipmentId: existingTarget._id,
      type: 'signature',
      voidedAt: { $exists: false },
    }).lean(),
    Evidence.countDocuments({
      orgId,
      shipmentId: existingTarget._id,
      type: 'photo',
      voidedAt: { $exists: false },
    }),
  ]);

  const { countAttestationHash: submittedCountHash } = buildCountAttestation({
    poId: po._id.toString(),
    lineItems: input.lineItems.map((l) => ({
      sku: l.sku,
      receivedQty: l.receivedQty,
      damagedQty: l.damagedQty ?? 0,
    })),
  });

  // 0.5: If any active signature/refusal carried a countAttestationHash that mismatches submitted counts, reject with 422
  for (const sig of activeSignatures) {
    if (sig.countAttestationHash && sig.countAttestationHash !== submittedCountHash) {
      throw new AppError(
        'Counts or damaged quantities changed after signing. Please re-sign before submitting.',
        422,
        'COUNT_ATTESTATION_MISMATCH',
      );
    }
  }

  // 0.6: Require receiver signature; require driver signed/refused/absent when org setting enabled (default true)
  const hasReceiverSig = activeSignatures.some(
    (sig) => sig.signatureRole === 'receiver' && !sig.signatureRefused,
  );
  if (!hasReceiverSig) {
    throw new AppError(
      'Receiver signature is required before submitting this delivery.',
      422,
      'RECEIVER_SIGNATURE_REQUIRED',
    );
  }

  const requireDriverStatus = orgDoc?.settings?.requireDriverSignatureOrReason ?? true;
  if (requireDriverStatus) {
    const hasDriverStatus = activeSignatures.some(
      (sig) =>
        sig.signatureRole === 'driver' &&
        (!sig.signatureRefused || Boolean(sig.refusalReason?.trim())),
    );
    if (!hasDriverStatus) {
      throw new AppError(
        'Driver status is required (signature, refusal with reason, or absent with reason).',
        422,
        'DRIVER_STATUS_REQUIRED',
      );
    }
  }

  const minDeliveryPhotos = orgDoc?.settings?.minDeliveryPhotos ?? 1;
  const lowPhotoReasonTrimmed = input.lowPhotoReason?.trim();
  if (activePhotoCount < minDeliveryPhotos) {
    if (!lowPhotoReasonTrimmed || lowPhotoReasonTrimmed.length < 5) {
      throw new AppError(
        `At least ${minDeliveryPhotos} delivery photo(s) are required (or provide a typed reason of at least 5 characters).`,
        422,
        'MIN_DELIVERY_PHOTOS_REASON_REQUIRED',
        { minDeliveryPhotos, activePhotoCount },
      );
    }
  }

  // Atomic Draft -> Pending Verification transition prevents parallel double-submits
  const claimed = await Shipment.findOneAndUpdate(
    { _id: shipmentId, orgId, status: 'Draft' },
    {
      $set: {
        deliveryNo: normalizedDeliveryNo,
        receivedAt: input.receivedAt ?? new Date(),
        lineItems: input.lineItems,
        status: 'Pending Verification',
        isFinalDelivery,
        ...(input.isPartial !== undefined ? { isPartial: input.isPartial } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        idempotencyRequestHash: requestHash,
        ...(input.carrier !== undefined ? { carrier: input.carrier } : {}),
        ...(input.trackingNumber !== undefined ? { trackingNumber: input.trackingNumber } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    },
    { new: true },
  );

  if (!claimed) {
    // Lost a parallel race or shipment was already submitted
    const winner = await waitForFinalizedShipment(orgId, { _id: shipmentId });
    if (winner && input.idempotencyKey && winner.idempotencyKey === input.idempotencyKey) {
      if (winner.idempotencyRequestHash && winner.idempotencyRequestHash !== requestHash) {
        throw new AppError(
          'Idempotency key was already used with a different payload',
          422,
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
        );
      }
      return buildIdempotentReplayResult(orgId, winner._id.toString());
    }
    throw conflict('Shipment has already been submitted');
  }

  await appendEvent({
    orgId,
    chainId: po._id,
    shipmentId: claimed._id,
    type: 'SHIPMENT_RECORDED',
    actor: userId,
    payload: {
      deliveryNo: claimed.deliveryNo,
      poId: po._id.toString(),
      poNumber: po.poNumber,
      isFinalDelivery: claimed.isFinalDelivery,
      lineItems: input.lineItems.map((li) => ({
        sku: li.sku,
        receivedQty: li.receivedQty,
        damagedQty: li.damagedQty ?? 0,
        ...(li.damageReason ? { damageReason: li.damageReason } : {}),
      })),
      receivedAt: claimed.receivedAt.toISOString(),
    },
  });

  if (activePhotoCount < minDeliveryPhotos && lowPhotoReasonTrimmed) {
    const actorParty = await ensureUserParty({ orgId, userId, name: 'Warehouse Staff' });
    const noteDoc = await createMutableNote({
      orgId,
      poId: po._id,
      shipmentId: claimed._id,
      partyId: actorParty._id,
      kind: 'low_photo_reason',
      visibility: 'internal',
      body: lowPhotoReasonTrimmed,
    });
    await appendEvent({
      orgId,
      chainId: po._id,
      shipmentId: claimed._id,
      type: 'LOW_PHOTO_COUNT_EXPLAINED',
      actor: userId,
      payload: {
        poId: po._id.toString(),
        shipmentId: claimed._id.toString(),
        requiredPhotos: minDeliveryPhotos,
        actualPhotos: activePhotoCount,
        reasonCode: 'FEWER_PHOTOS_THAN_POLICY',
        noteId: noteDoc._id.toString(),
        contentSha256: noteDoc.contentSha256,
        actorPartyId: actorParty._id.toString(),
      },
    });
  }

  // Re-evaluate time-based evidence integrity flags using the final submitted receivedAt
  await revalidateShipmentEvidence({
    orgId,
    shipmentId: claimed._id,
    receivedAt: claimed.receivedAt,
    poCreatedAt: po.createdAt,
    poExpectedDeliveryDate: po.expectedDeliveryDate,
    actorId: userId,
  });

  const reconciliation = await processShipmentReconciliation({
    shipmentId: claimed._id.toString(),
    actorId: userId,
  });

  const orgFlags = await getOrgReceivingFlags(orgId);
  const latestPo = await PurchaseOrder.findById(po._id).select('ledgerHead blindReceiving').lean();
  const effectiveBlind =
    typeof latestPo?.blindReceiving === 'boolean'
      ? latestPo.blindReceiving
      : orgFlags.blindReceiving;

  emitShipmentReconciled({
    orgId,
    shipmentId: claimed._id.toString(),
    poId: po._id.toString(),
    status: reconciliation.shipment.status,
    disputeId: reconciliation.dispute?._id.toString() ?? null,
    blindReceiving: effectiveBlind,
  });

  if (reconciliation.dispute) {
    emitDisputeEvent(orgId, 'dispute:created', {
      disputeId: reconciliation.dispute._id.toString(),
      poId: po._id.toString(),
      shipmentId: claimed._id.toString(),
      status: reconciliation.dispute.status,
      financialImpact: reconciliation.dispute.financialImpact,
    });
  }

  await invalidateOrgAnalyticsCache(orgId);

  return {
    ...reconciliation,
    ledgerReceipt: formatLedgerReceipt(latestPo?.ledgerHead),
    idempotentReplay: false,
  };
}

export async function createAndReconcileShipment(
  orgId: string,
  userId: string,
  input: {
    poId: string;
    deliveryNo: string;
    receivedAt?: Date;
    lineItems: IShipmentLineItem[];
    isFinalDelivery?: boolean;
    /** @deprecated Use isFinalDelivery instead */
    isPartial?: boolean;
    idempotencyKey?: string;
    carrier?: string;
    trackingNumber?: string;
    notes?: string;
  },
) {
  const isFinalDelivery =
    input.isFinalDelivery !== undefined
      ? input.isFinalDelivery
      : input.isPartial !== undefined
        ? !input.isPartial
        : false;

  const requestHash = computeShipmentRequestHash({
    poId: input.poId,
    deliveryNo: input.deliveryNo,
    lineItems: input.lineItems,
    isFinalDelivery,
    carrier: input.carrier,
    trackingNumber: input.trackingNumber,
    notes: input.notes,
  });

  if (input.idempotencyKey) {
    const existing = await waitForFinalizedShipment(orgId, {
      idempotencyKey: input.idempotencyKey,
      status: { $ne: 'Draft' },
    });
    if (existing) {
      if (existing.idempotencyRequestHash && existing.idempotencyRequestHash !== requestHash) {
        throw new AppError(
          'Idempotency key was already used with a different payload',
          422,
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
        );
      }
      return buildIdempotentReplayResult(orgId, existing._id.toString());
    }
  }

  const po = await PurchaseOrder.findOne({ _id: input.poId, orgId });
  if (!po) {
    throw notFound('PurchaseOrder');
  }

  if (po.status === 'Closed') {
    throw conflict('Cannot record shipment after purchase order receiving is closed');
  }
  if (po.status === 'Cancelled') {
    throw badRequest('Cannot record shipment against a cancelled purchase order');
  }

  const existingDelivery = await Shipment.findOne({
    orgId,
    deliveryNo: input.deliveryNo.toUpperCase(),
  });
  if (existingDelivery) {
    if (
      input.idempotencyKey &&
      existingDelivery.idempotencyKey === input.idempotencyKey &&
      existingDelivery.idempotencyRequestHash === requestHash
    ) {
      return buildIdempotentReplayResult(orgId, existingDelivery._id.toString());
    }
    throw conflict(`Shipment with delivery number ${input.deliveryNo} already exists`);
  }

  let shipment;
  try {
    shipment = await Shipment.create({
      orgId,
      poId: po._id,
      deliveryNo: input.deliveryNo.toUpperCase(),
      receivedBy: userId,
      receivedAt: input.receivedAt ?? new Date(),
      lineItems: input.lineItems,
      status: 'Pending Verification',
      isFinalDelivery,
      ...(input.isPartial !== undefined ? { isPartial: input.isPartial } : {}),
      ...(input.idempotencyKey
        ? { idempotencyKey: input.idempotencyKey, idempotencyRequestHash: requestHash }
        : {}),
      carrier: input.carrier,
      trackingNumber: input.trackingNumber,
      notes: input.notes,
    });
  } catch (err) {
    if (isDuplicateKeyError(err) && input.idempotencyKey) {
      const winner = await waitForFinalizedShipment(orgId, {
        idempotencyKey: input.idempotencyKey,
      });
      if (winner) {
        if (winner.idempotencyRequestHash && winner.idempotencyRequestHash !== requestHash) {
          throw new AppError(
            'Idempotency key was already used with a different payload',
            422,
            'IDEMPOTENCY_PAYLOAD_MISMATCH',
          );
        }
        return buildIdempotentReplayResult(orgId, winner._id.toString());
      }
    }
    throw err;
  }

  await appendEvent({
    orgId,
    chainId: po._id,
    shipmentId: shipment._id,
    type: 'SHIPMENT_RECORDED',
    actor: userId,
    payload: {
      deliveryNo: shipment.deliveryNo,
      poId: po._id.toString(),
      poNumber: po.poNumber,
      isFinalDelivery: shipment.isFinalDelivery,
      lineItems: input.lineItems.map((li) => ({
        sku: li.sku,
        receivedQty: li.receivedQty,
        damagedQty: li.damagedQty ?? 0,
        ...(li.damageReason ? { damageReason: li.damageReason } : {}),
      })),
      receivedAt: shipment.receivedAt.toISOString(),
    },
  });

  const reconciliation = await processShipmentReconciliation({
    shipmentId: shipment._id.toString(),
    actorId: userId,
  });

  const orgFlags = await getOrgReceivingFlags(orgId);
  const latestPo = await PurchaseOrder.findById(po._id).select('ledgerHead blindReceiving').lean();
  const effectiveBlind =
    typeof latestPo?.blindReceiving === 'boolean'
      ? latestPo.blindReceiving
      : orgFlags.blindReceiving;

  emitShipmentReconciled({
    orgId,
    shipmentId: shipment._id.toString(),
    poId: po._id.toString(),
    status: reconciliation.shipment.status,
    disputeId: reconciliation.dispute?._id.toString() ?? null,
    blindReceiving: effectiveBlind,
  });

  if (reconciliation.dispute) {
    emitDisputeEvent(orgId, 'dispute:created', {
      disputeId: reconciliation.dispute._id.toString(),
      poId: po._id.toString(),
      shipmentId: shipment._id.toString(),
      status: reconciliation.dispute.status,
      financialImpact: reconciliation.dispute.financialImpact,
    });
  }

  await invalidateOrgAnalyticsCache(orgId);

  return {
    ...reconciliation,
    ledgerReceipt: formatLedgerReceipt(latestPo?.ledgerHead),
    idempotentReplay: false,
  };
}

export async function listShipments(
  orgId: string,
  query: {
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    search?: string;
    poId?: string;
    status?: ShipmentStatus;
    includeDrafts?: boolean;
    fromDate?: Date;
    toDate?: Date;
  },
  role = 'Admin',
) {
  const pagination = buildPagination(
    query,
    ['receivedAt', 'createdAt', 'deliveryNo', 'status'],
    'receivedAt',
  );

  const filter: Record<string, unknown> = { orgId };
  if (query.poId) filter.poId = query.poId;
  if (query.status) {
    filter.status = query.status;
  } else if (!query.includeDrafts) {
    filter.status = { $ne: 'Draft' };
  }
  if (query.search) {
    filter.$or = [
      { deliveryNo: { $regex: query.search, $options: 'i' } },
      { carrier: { $regex: query.search, $options: 'i' } },
      { trackingNumber: { $regex: query.search, $options: 'i' } },
      { 'lineItems.sku': { $regex: query.search, $options: 'i' } },
    ];
  }
  if (query.fromDate || query.toDate) {
    const dateRange: Record<string, Date> = {};
    if (query.fromDate) dateRange.$gte = query.fromDate;
    if (query.toDate) dateRange.$lte = query.toDate;
    filter.receivedAt = dateRange;
  }

  const [orgFlags, rawItems, total] = await Promise.all([
    getOrgReceivingFlags(orgId),
    Shipment.find(filter)
      .populate('poId', 'poNumber supplierId status totalValue blindReceiving')
      .populate('receivedBy', 'name email role')
      .sort({ [pagination.sortBy]: pagination.sortOrder })
      .skip(pagination.skip)
      .limit(pagination.limit)
      .lean(),
    Shipment.countDocuments(filter),
  ]);

  const items = rawItems.map((s) => {
    if (role !== 'Warehouse' || !s.poId || typeof s.poId !== 'object') return s;
    const poObj = s.poId as { status?: string; blindReceiving?: boolean; totalValue?: number };
    const sanitizedPo = sanitizePOForRole(
      poObj,
      role,
      orgFlags.blindReceiving,
      orgFlags.warehouseCanSeePrices,
    );
    if (sanitizedPo.effectiveBlindReceiving) {
      return {
        ...s,
        status: s.status === 'Draft' ? 'Draft' : ('Pending Verification' as ShipmentStatus),
        poId: sanitizedPo,
      };
    }
    return { ...s, poId: sanitizedPo };
  });

  return formatPaginatedResponse(items, total, pagination);
}

export async function getShipmentById(orgId: string, shipmentId: string, role = 'Admin') {
  const [orgFlags, shipment] = await Promise.all([
    getOrgReceivingFlags(orgId),
    Shipment.findOne({ _id: shipmentId, orgId })
      .populate(
        'poId',
        'poNumber supplierId lineItems expectedDeliveryDate status totalValue blindReceiving',
      )
      .populate('receivedBy', 'name email role')
      .lean(),
  ]);
  if (!shipment) throw notFound('Shipment');

  if (role === 'Warehouse' && shipment.poId && typeof shipment.poId === 'object') {
    const sanitizedPo = sanitizePOForRole(
      shipment.poId as Parameters<typeof sanitizePOForRole>[0],
      role,
      orgFlags.blindReceiving,
      orgFlags.warehouseCanSeePrices,
    );
    if (sanitizedPo.effectiveBlindReceiving) {
      return {
        ...shipment,
        status: shipment.status === 'Draft' ? 'Draft' : ('Pending Verification' as ShipmentStatus),
        poId: sanitizedPo,
      };
    }
    return { ...shipment, poId: sanitizedPo };
  }

  return shipment;
}
