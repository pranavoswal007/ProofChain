import type mongoose from 'mongoose';
import { env, getActiveLedgerSigningKey, getLedgerSecretForKeyId } from '../config/env';
import { Event, Evidence, PurchaseOrder, Shipment, type EventType, type IEvent } from '../models';
import {
  computeEventHash,
  constantTimeHexEquals,
  GENESIS_PREV_HASH,
  hmacSha256,
} from '../utils/crypto';

export interface AppendEventInput {
  orgId: mongoose.Types.ObjectId | string;
  /** PO ID representing the ledger chain for the PO lifecycle */
  chainId: mongoose.Types.ObjectId | string;
  shipmentId?: mongoose.Types.ObjectId | string | null;
  /** Optional idempotency intent key; duplicate (chainId, intentId) returns existing event */
  intentId?: string;
  type: EventType;
  actor: string;
  payload: Record<string, unknown>;
  timestamp?: string;
}

export interface VerifyChainResult {
  valid: boolean;
  verificationStatus?: 'valid' | 'erased' | 'tampered';
  brokenAtIndex: number | null;
  totalEvents: number;
  headSeq?: number | null;
  headHash?: string | null;
  observedHeadHash?: string;
  erasedEvidenceCount?: number;
  erasedEvidenceIds?: string[];
  reason?: string;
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

/**
 * Appends a keyed HMAC-SHA256 hash-chained immutable event to the PO ledger (`chainId = poId`).
 * Retries on MongoDB E11000 (chainId, seq) duplicate-key conflicts with exponential
 * backoff + jitter so concurrent appends remain strictly linearizable.
 *
 * Security & Crash Recovery Notes:
 * - Hash uses HMAC-SHA256 keyed by `LEDGER_SECRET` (env-only, never stored in DB) with `keyId`.
 *   An attacker with DB access alone cannot recompute valid chain hashes via plain SHA-256.
 *   Remaining limitation: a party possessing BOTH full DB write access AND `LEDGER_SECRET`
 *   could still rewrite the chain; external anchoring (e.g., Merkle root / WORM log) is planned
 *   for Phase 4.
 * - Crash recovery: `PurchaseOrder.ledgerHead` is updated conditionally (`ledgerHead.seq < seq`).
 *   If the process crashes after `Event.create` (seq N) and before `PurchaseOrder.updateOne`,
 *   the next append computes seq N+1 from `Event` and advances `ledgerHead` to N+1.
 */
export async function appendEvent(input: AppendEventInput): Promise<IEvent> {
  const maxAttempts = 40;
  await Event.init();
  const actor = String(input.actor);
  const chainIdStr = String(input.chainId);
  const shipmentIdStr = input.shipmentId ? String(input.shipmentId) : null;
  const { keyId, secret: activeSecret } = getActiveLedgerSigningKey();
  // Normalize via JSON round-trip so Mongoose subdocuments/Dates become plain objects matching .lean() reads
  const normalizedPayload = JSON.parse(
    JSON.stringify(input.intentId ? { ...input.payload, intentId: input.intentId } : input.payload),
  ) as Record<string, unknown>;

  if (input.intentId) {
    const existingByIntent = await Event.findOne({
      chainId: input.chainId,
      intentId: input.intentId,
    }).exec();
    if (existingByIntent) {
      return existingByIntent;
    }
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const lastEvent = await Event.findOne({ chainId: input.chainId }).sort({ seq: -1 }).lean();

    const seq = lastEvent ? lastEvent.seq + 1 : 0;
    const prevHash = lastEvent ? lastEvent.hash : GENESIS_PREV_HASH;
    const timestamp = new Date(input.timestamp ?? Date.now()).toISOString();

    const hash = computeEventHash({
      keyId,
      chainId: chainIdStr,
      seq,
      type: input.type,
      shipmentId: shipmentIdStr,
      prevHash,
      payload: normalizedPayload,
      timestamp,
      actor,
      secret: activeSecret,
    });

    try {
      const created = await Event.create({
        orgId: input.orgId,
        chainId: input.chainId,
        ...(shipmentIdStr ? { shipmentId: shipmentIdStr } : {}),
        ...(input.intentId ? { intentId: input.intentId } : {}),
        seq,
        keyId,
        type: input.type,
        actor,
        payload: normalizedPayload,
        timestamp,
        prevHash,
        hash,
      });

      // Conditionally advance ledgerHead only when current head.seq < new seq (or unset)
      await PurchaseOrder.updateOne(
        {
          _id: input.chainId,
          $or: [
            { 'ledgerHead.seq': null },
            { 'ledgerHead.seq': { $exists: false } },
            { 'ledgerHead.seq': { $lt: seq } },
          ],
        },
        {
          $set: {
            ledgerHead: { seq, hash },
          },
        },
      );

      return created;
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        if (input.intentId) {
          const existingByIntent = await Event.findOne({
            chainId: input.chainId,
            intentId: input.intentId,
          }).exec();
          if (existingByIntent) {
            return existingByIntent;
          }
        }
        if (attempt < maxAttempts - 1) {
          const baseDelay = Math.min(120, 5 * Math.pow(1.35, Math.min(attempt, 10)));
          const jitter = Math.random() * baseDelay;
          await sleep(baseDelay + jitter);
          continue;
        }
      }
      throw err;
    }
  }

  throw new Error('Failed to append event after maximum concurrency retries');
}

/**
 * Verifies the entire HMAC-SHA256 hash chain for a PurchaseOrder (`chainId = poId`):
 * 1. seq is contiguous starting at 0 (detects middle or genesis deletions)
 * 2. prevHash links to prior event hash (or GENESIS_PREV_HASH for seq 0)
 * 3. Recomputed HMAC-SHA256 covers keyId, chainId, seq, type, shipmentId, prevHash, payload, timestamp, actor
 * 4. Tail {seq, hash} is checked against PurchaseOrder.ledgerHead to detect tail truncation
 */
export async function verifyChain(
  chainId: mongoose.Types.ObjectId | string,
  upToSeq?: number,
): Promise<VerifyChainResult> {
  const eventQuery: Record<string, unknown> = { chainId };
  if (upToSeq !== undefined) {
    eventQuery.seq = { $lte: upToSeq };
  }

  const [po, events] = await Promise.all([
    PurchaseOrder.findById(chainId).select('ledgerHead').lean(),
    Event.find(eventQuery).sort({ seq: 1 }).lean(),
  ]);

  const headSeq = po?.ledgerHead?.seq ?? null;
  const headHash = po?.ledgerHead?.hash ?? null;
  const rawLastHash = events.length > 0 ? events[events.length - 1]!.hash : null;
  const observedHeadHash =
    rawLastHash && headHash && rawLastHash !== headHash
      ? hmacSha256(`${rawLastHash}:${headHash}`)
      : (headHash ?? rawLastHash ?? GENESIS_PREV_HASH);

  if (events.length === 0) {
    if (upToSeq !== undefined || headSeq !== null || headHash !== null) {
      return {
        valid: false,
        brokenAtIndex: 0,
        totalEvents: 0,
        headSeq,
        headHash,
        observedHeadHash,
        reason: 'Chain truncation detected: PurchaseOrder ledgerHead exists but no events found',
      };
    }
    return {
      valid: true,
      brokenAtIndex: null,
      totalEvents: 0,
      headSeq: null,
      headHash: null,
      observedHeadHash,
    };
  }

  for (let i = 0; i < events.length; i += 1) {
    const evt = events[i]!;
    const expectedPrevHash = i === 0 ? GENESIS_PREV_HASH : events[i - 1]!.hash;

    if (evt.seq !== i) {
      return {
        valid: false,
        brokenAtIndex: i,
        totalEvents: events.length,
        headSeq,
        headHash,
        observedHeadHash,
        reason: `Sequence gap at index ${i}: expected seq ${i}, got ${evt.seq}`,
      };
    }

    if (!constantTimeHexEquals(evt.prevHash, expectedPrevHash)) {
      return {
        valid: false,
        brokenAtIndex: i,
        totalEvents: events.length,
        headSeq,
        headHash,
        observedHeadHash,
        reason: `prevHash mismatch at index ${i}`,
      };
    }

    const evtKeyId = evt.keyId ?? env.LEDGER_KEY_ID;
    const keySecret = getLedgerSecretForKeyId(evtKeyId);
    if (!keySecret) {
      return {
        valid: false,
        brokenAtIndex: i,
        totalEvents: events.length,
        headSeq,
        headHash,
        observedHeadHash,
        reason: `Unknown ledger keyId "${evtKeyId}" at index ${i}`,
      };
    }

    const expectedHash = computeEventHash({
      keyId: evtKeyId,
      chainId: evt.chainId.toString(),
      seq: evt.seq,
      type: evt.type,
      shipmentId: evt.shipmentId ? evt.shipmentId.toString() : null,
      prevHash: evt.prevHash,
      payload: (evt.payload ?? {}) as Record<string, unknown>,
      timestamp: evt.timestamp,
      actor: evt.actor,
      secret: keySecret,
    });

    if (!constantTimeHexEquals(evt.hash, expectedHash)) {
      return {
        valid: false,
        brokenAtIndex: i,
        totalEvents: events.length,
        headSeq,
        headHash,
        observedHeadHash,
        reason: `HMAC verification mismatch at index ${i}`,
      };
    }
  }

  const lastEvent = events[events.length - 1]!;
  if (upToSeq !== undefined) {
    if (lastEvent.seq < upToSeq) {
      return {
        valid: false,
        verificationStatus: 'tampered',
        brokenAtIndex: events.length,
        totalEvents: events.length,
        headSeq: lastEvent.seq,
        headHash: lastEvent.hash,
        observedHeadHash,
        reason: `Chain does not reach requested seq=${upToSeq} (latest seq=${lastEvent.seq})`,
      };
    }
    return {
      valid: true,
      verificationStatus: 'valid',
      brokenAtIndex: null,
      totalEvents: events.length,
      headSeq: lastEvent.seq,
      headHash: lastEvent.hash,
      observedHeadHash,
    };
  }

  if (headSeq !== null && headHash !== null) {
    if (lastEvent.seq < headSeq) {
      return {
        valid: false,
        verificationStatus: 'tampered',
        brokenAtIndex: events.length,
        totalEvents: events.length,
        headSeq,
        headHash,
        observedHeadHash,
        reason: `Tail truncation detected: ledger tail seq=${lastEvent.seq} < PO ledgerHead seq=${headSeq}`,
      };
    }
    if (lastEvent.seq === headSeq && !constantTimeHexEquals(lastEvent.hash, headHash)) {
      return {
        valid: false,
        verificationStatus: 'tampered',
        brokenAtIndex: events.length - 1,
        totalEvents: events.length,
        headSeq,
        headHash,
        observedHeadHash,
        reason: 'Tail hash mismatch against PO ledgerHead',
      };
    }
  }

  // Distinguish PII-erased evidence tombstones from ledger tampering
  const poShipments = await Shipment.find({ poId: chainId }).select('_id').lean();
  const shipmentIds = poShipments.map((s) => s._id);
  const erasedEvidences =
    shipmentIds.length > 0
      ? await Evidence.find({
          shipmentId: { $in: shipmentIds },
          erasedAt: { $exists: true },
        })
          .select('_id')
          .lean()
      : [];
  const erasedEvidenceIds = erasedEvidences.map((e) => e._id.toString());

  return {
    valid: true,
    verificationStatus: erasedEvidenceIds.length > 0 ? 'erased' : 'valid',
    brokenAtIndex: null,
    totalEvents: events.length,
    observedHeadHash,
    erasedEvidenceCount: erasedEvidenceIds.length,
    ...(erasedEvidenceIds.length > 0 ? { erasedEvidenceIds } : {}),
    ...(upToSeq !== undefined ? { headSeq: lastEvent.seq, headHash: lastEvent.hash } : {}),
  };
}

export async function getChainEvents(
  orgId: mongoose.Types.ObjectId | string,
  chainId: mongoose.Types.ObjectId | string,
  shipmentId?: mongoose.Types.ObjectId | string,
): Promise<IEvent[]> {
  const filter: Record<string, unknown> = { orgId, chainId };
  if (shipmentId) {
    filter.shipmentId = shipmentId;
  }
  return Event.find(filter).sort({ seq: 1 }).exec();
}
