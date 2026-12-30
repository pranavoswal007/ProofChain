import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Event, PurchaseOrder } from '../models';
import { appendEvent, verifyChain } from '../services/ledger.service';
import { GENESIS_PREV_HASH } from '../utils/crypto';

describe('Ledger Service — PO-keyed Chain, Tamper Detection & Concurrency', () => {
  let mongoServer: MongoMemoryServer;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Event.init();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(async () => {
    await Event.collection.deleteMany({});
    await PurchaseOrder.deleteMany({});
  });

  async function createDummyPO(orgId: mongoose.Types.ObjectId) {
    return PurchaseOrder.create({
      orgId,
      poNumber: `PO-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      supplierId: new mongoose.Types.ObjectId(),
      lineItems: [{ sku: 'SKU-1', name: 'Test Item', orderedQty: 500, unitPrice: 10 }],
      expectedDeliveryDate: new Date(),
      status: 'Open',
      totalValue: 5000,
      createdBy: new mongoose.Types.ObjectId(),
    });
  }

  it('creates a valid hash-chained sequence covering chainId, seq, type, shipmentId and updates PO ledgerHead', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);
    const shipmentId = new mongoose.Types.ObjectId();
    const actor = new mongoose.Types.ObjectId().toString();

    const e0 = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor,
      payload: { poNumber: po.poNumber },
      timestamp: '2026-12-01T10:00:00.123Z',
    });

    const e1 = await appendEvent({
      orgId,
      chainId: po._id,
      shipmentId,
      type: 'SHIPMENT_RECORDED',
      actor,
      payload: { deliveryNo: 'DEL-100', receivedQty: 460 },
      timestamp: '2026-12-01T10:00:01.456Z',
    });

    const e2 = await appendEvent({
      orgId,
      chainId: po._id,
      shipmentId,
      type: 'DISPUTE_OPENED',
      actor,
      payload: { financialImpact: 400 },
      timestamp: '2026-12-01T10:00:02.789Z',
    });

    expect(e0.seq).toBe(0);
    expect(e0.prevHash).toBe(GENESIS_PREV_HASH);
    expect(e1.seq).toBe(1);
    expect(e1.prevHash).toBe(e0.hash);
    expect(e2.seq).toBe(2);
    expect(e2.prevHash).toBe(e1.hash);

    const updatedPo = await PurchaseOrder.findById(po._id).lean();
    expect(updatedPo?.ledgerHead).toEqual({ seq: 2, hash: e2.hash });

    const verification = await verifyChain(po._id);
    expect(verification).toEqual({
      valid: true,
      verificationStatus: 'valid',
      brokenAtIndex: null,
      totalEvents: 3,
      erasedEvidenceCount: 0,
      observedHeadHash: e2.hash,
    });
  });

  it('detects raw collection payload tampering (bypassing Mongoose hooks) at exact brokenAtIndex', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);
    const actor = 'warehouse-user-1';

    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor,
      payload: { poNumber: po.poNumber },
    });
    const middle = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_OPENED',
      actor,
      payload: { financialImpact: 1000, status: 'Open' },
    });
    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_RESOLVED',
      actor,
      payload: { amount: 1000, type: 'credit_note' },
    });

    await Event.collection.updateOne(
      { _id: middle._id },
      { $set: { 'payload.financialImpact': 10 } },
    );

    const verification = await verifyChain(po._id);
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtIndex).toBe(1);
  });

  it('detects raw collection tampering of ONLY event type at exact brokenAtIndex', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);

    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor: 'u1',
      payload: { s: 0 },
    });
    const target = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_OPENED',
      actor: 'u1',
      payload: { s: 1 },
    });
    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_RESOLVED',
      actor: 'u1',
      payload: { s: 2 },
    });

    await Event.collection.updateOne({ _id: target._id }, { $set: { type: 'DISPUTE_ESCALATED' } });

    const verification = await verifyChain(po._id);
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtIndex).toBe(1);
  });

  it('detects raw collection tampering of ONLY shipmentId at exact brokenAtIndex', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);
    const originalShipmentId = new mongoose.Types.ObjectId();
    const forgedShipmentId = new mongoose.Types.ObjectId();

    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor: 'u1',
      payload: { s: 0 },
    });
    const target = await appendEvent({
      orgId,
      chainId: po._id,
      shipmentId: originalShipmentId,
      type: 'SHIPMENT_RECORDED',
      actor: 'u1',
      payload: { s: 1 },
    });

    await Event.collection.updateOne(
      { _id: target._id },
      { $set: { shipmentId: forgedShipmentId } },
    );

    const verification = await verifyChain(po._id);
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtIndex).toBe(1);
  });

  it('detects raw collection tampering of ONLY actor at exact brokenAtIndex', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);

    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor: 'u1',
      payload: { s: 0 },
    });
    const target = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_RESOLVED',
      actor: 'manager-alice',
      payload: { s: 1 },
    });

    await Event.collection.updateOne({ _id: target._id }, { $set: { actor: 'attacker-bob' } });

    const verification = await verifyChain(po._id);
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtIndex).toBe(1);
  });

  it('detects deletion of a middle event via contiguous seq check', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);

    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor: 'u1',
      payload: { s: 0 },
    });
    const middle = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'SHIPMENT_RECORDED',
      actor: 'u1',
      payload: { s: 1 },
    });
    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_OPENED',
      actor: 'u1',
      payload: { s: 2 },
    });

    await Event.collection.deleteOne({ _id: middle._id });

    const verification = await verifyChain(po._id);
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtIndex).toBe(1);
    expect(verification.totalEvents).toBe(2);
  });

  it('detects deletion (truncation) of the last event by comparing against PO ledgerHead', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);

    await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor: 'u1',
      payload: { s: 0 },
    });
    const last = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_RESOLVED',
      actor: 'u1',
      payload: { s: 1 },
    });

    await Event.collection.deleteOne({ _id: last._id });

    const verification = await verifyChain(po._id);
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtIndex).toBe(1);
    expect(verification.reason).toMatch(/truncation|head mismatch/i);
  });

  it('prevents updates and deletions through Mongoose Event model (append-only)', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);

    const created = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor: 'user-1',
      payload: { qty: 500 },
    });

    await expect(
      Event.updateOne({ _id: created._id }, { $set: { actor: 'tampered' } }),
    ).rejects.toThrow(/append-only/i);

    await expect(Event.deleteOne({ _id: created._id })).rejects.toThrow(/append-only/i);
  });

  it('handles 20 parallel appendEvent calls via E11000 retry, verifies valid, and matches PO.ledgerHead to the last event', async () => {
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);

    const promises = Array.from({ length: 20 }, (_, idx) =>
      appendEvent({
        orgId,
        chainId: po._id,
        type: 'EVIDENCE_UPLOADED',
        actor: `worker-${idx}`,
        payload: { batchIndex: idx },
      }),
    );

    const results = await Promise.all(promises);
    expect(results).toHaveLength(20);

    const sortedBySeq = [...results].sort((a, b) => a.seq - b.seq);
    expect(sortedBySeq.map((r) => r.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i));

    const lastEvent = sortedBySeq[19]!;
    const updatedPo = await PurchaseOrder.findById(po._id).lean();
    expect(updatedPo?.ledgerHead).toEqual({
      seq: lastEvent.seq,
      hash: lastEvent.hash,
    });

    const verification = await verifyChain(po._id);
    expect(verification).toEqual({
      valid: true,
      verificationStatus: 'valid',
      brokenAtIndex: null,
      totalEvents: 20,
      erasedEvidenceCount: 0,
      observedHeadHash: lastEvent.hash,
    });
  });

  it('fails verification if an attacker rewrites chain with plain SHA-256 (without LEDGER_SECRET) and fixes PO.ledgerHead', async () => {
    const { sha256, canonicalJson } = await import('../utils/crypto');
    const orgId = new mongoose.Types.ObjectId();
    const po = await createDummyPO(orgId);

    const e0 = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'PO_CREATED',
      actor: 'u1',
      payload: { qty: 500 },
    });
    const e1 = await appendEvent({
      orgId,
      chainId: po._id,
      type: 'DISPUTE_OPENED',
      actor: 'u1',
      payload: { financialImpact: 1000 },
    });

    // Attacker rewrites payload + computes plain SHA-256 hashes + updates PO.ledgerHead
    const forgedPayload0 = { qty: 500 };
    const forgedHash0 = sha256(
      `${po._id.toString()}:0:PO_CREATED:null:${GENESIS_PREV_HASH}:${canonicalJson(forgedPayload0)}:${e0.timestamp}:u1`,
    );
    const forgedPayload1 = { financialImpact: 0 };
    const forgedHash1 = sha256(
      `${po._id.toString()}:1:DISPUTE_OPENED:null:${forgedHash0}:${canonicalJson(forgedPayload1)}:${e1.timestamp}:u1`,
    );

    await Event.collection.updateOne(
      { _id: e0._id },
      { $set: { payload: forgedPayload0, hash: forgedHash0 } },
    );
    await Event.collection.updateOne(
      { _id: e1._id },
      { $set: { payload: forgedPayload1, prevHash: forgedHash0, hash: forgedHash1 } },
    );
    await PurchaseOrder.collection.updateOne(
      { _id: po._id },
      { $set: { ledgerHead: { seq: 1, hash: forgedHash1 } } },
    );

    const verification = await verifyChain(po._id);
    expect(verification.valid).toBe(false);
    expect(verification.brokenAtIndex).toBe(0);
  });
});
