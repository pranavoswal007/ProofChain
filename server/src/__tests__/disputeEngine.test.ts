import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import { Dispute, Event, PurchaseOrder, type DisputeStatus } from '../models';
import {
  computeLineGstHalfUp,
  computeTaxBreakdownForLines,
  recomputePaymentHold,
  sweepPendingDisputeIntents,
} from '../services/dispute.service';
import { verifyChain } from '../services/ledger.service';

describe('Checkpoint A: Dispute Engine, Ledger Intent Atomicity, GST, Payment Hold & Timeline', () => {
  let mongoServer: MongoMemoryServer;
  const app = createApp();

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(async () => {
    const collections = await mongoose.connection.db?.collections();
    if (collections) {
      await Promise.all(collections.map((c) => c.deleteMany({})));
    }
  });

  async function seedDisputeFixture() {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Dispute Engine Supply',
      name: 'Admin User',
      email: 'admin@de.io',
      password: 'Password123!',
    });
    const adminToken = reg.body.data.token as string;

    const invMgr = await request(app)
      .post('/api/v1/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Manager User',
        email: 'mgr@de.io',
        password: 'Password123!',
        role: 'Manager',
      });
    expect(invMgr.status).toBe(201);
    const mgrLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'mgr@de.io', password: 'Password123!' });
    const managerToken = mgrLogin.body.data.token as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Apex Precision',
        email: 'claims@apex.io',
        contact: { person: 'Elena', phone: '555-0101' },
      });

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-DE-1',
        supplierId: supRes.body.data._id,
        expectedDeliveryDate: new Date(Date.now() + 86_400_000).toISOString(),
        lineItems: [{ sku: 'SKU-DE-1', name: 'Check Valve', orderedQty: 500, unitPrice: 200000 }],
      });
    const poId = poRes.body.data._id as string;

    const shipRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-DE-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-DE-1', receivedQty: 460, damagedQty: 0 }],
      });
    const disputeId = shipRes.body.data.dispute._id as string;

    return { adminToken, managerToken, poId, disputeId };
  }

  const TRANSITION_CASES: Array<{
    from: DisputeStatus;
    to: DisputeStatus;
    role: 'Admin' | 'Manager';
    expectedStatus: number;
    expectedEventType?: string;
    reasonCode?: string;
  }> = [
    {
      from: 'Open',
      to: 'Supplier Notified',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_SUPPLIER_NOTIFIED',
    },
    {
      from: 'Open',
      to: 'Under Review',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_UNDER_REVIEW',
      reasonCode: 'initial_triage',
    },
    {
      from: 'Open',
      to: 'Escalated',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_ESCALATED',
    },
    {
      from: 'Open',
      to: 'Resolved',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_RESOLVED',
    },
    { from: 'Open', to: 'Supplier Responded', role: 'Manager', expectedStatus: 409 },
    {
      from: 'Supplier Notified',
      to: 'Supplier Responded',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'SUPPLIER_RESPONDED',
    },
    {
      from: 'Supplier Notified',
      to: 'Under Review',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_UNDER_REVIEW',
    },
    {
      from: 'Supplier Notified',
      to: 'Escalated',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_ESCALATED',
    },
    {
      from: 'Supplier Notified',
      to: 'Resolved',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_RESOLVED',
    },
    {
      from: 'Supplier Responded',
      to: 'Under Review',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_UNDER_REVIEW',
    },
    {
      from: 'Supplier Responded',
      to: 'Escalated',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_ESCALATED',
    },
    {
      from: 'Supplier Responded',
      to: 'Resolved',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_RESOLVED',
    },
    {
      from: 'Under Review',
      to: 'Supplier Notified',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_SUPPLIER_NOTIFIED',
    },
    {
      from: 'Under Review',
      to: 'Escalated',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_ESCALATED',
    },
    {
      from: 'Under Review',
      to: 'Resolved',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_RESOLVED',
    },
    {
      from: 'Escalated',
      to: 'Supplier Responded',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'SUPPLIER_RESPONDED',
    },
    {
      from: 'Escalated',
      to: 'Under Review',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_UNDER_REVIEW',
    },
    {
      from: 'Escalated',
      to: 'Resolved',
      role: 'Manager',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_RESOLVED',
    },
    { from: 'Resolved', to: 'Open', role: 'Admin', expectedStatus: 409 },
    { from: 'Resolved', to: 'Escalated', role: 'Admin', expectedStatus: 409 },
    { from: 'Resolved', to: 'Under Review', role: 'Manager', expectedStatus: 403 },
    {
      from: 'Resolved',
      to: 'Under Review',
      role: 'Admin',
      expectedStatus: 200,
      expectedEventType: 'DISPUTE_REOPENED',
    },
  ];

  it.each(TRANSITION_CASES)(
    'transition matrix: $from -> $to as $role returns HTTP $expectedStatus',
    async ({ from, to, role, expectedStatus, expectedEventType, reasonCode }) => {
      const { adminToken, managerToken, poId, disputeId } = await seedDisputeFixture();
      await Dispute.updateOne({ _id: disputeId }, { $set: { status: from, version: 3 } });

      const token = role === 'Admin' ? adminToken : managerToken;
      const res = await request(app)
        .post(`/api/v1/disputes/${disputeId}/transition`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          to,
          expectedVersion: 3,
          ...(reasonCode ? { reasonCode } : {}),
          notes: `Test ${from} -> ${to}`,
        });

      expect(res.status).toBe(expectedStatus);
      if (expectedStatus === 200) {
        expect(res.body.data.status).toBe(to);
        expect(res.body.data.version).toBe(4);
        const latestEvent = await Event.findOne({ chainId: poId }).sort({ seq: -1 }).lean();
        if (to === 'Resolved') {
          // PAYMENT_HOLD_CLEARED appends right after DISPUTE_RESOLVED
          const resolvedEvent = await Event.findOne({
            chainId: poId,
            ...(expectedEventType ? { type: expectedEventType as never } : {}),
          }).lean();
          expect(resolvedEvent).toBeTruthy();
        } else {
          expect(latestEvent?.type).toBe(expectedEventType);
        }
        const check = await verifyChain(poId);
        expect(check.valid).toBe(true);
      }
    },
  );

  it('requires reasonCode (400) on Open -> Under Review and records it in the DISPUTE_UNDER_REVIEW event payload', async () => {
    const { managerToken, poId, disputeId } = await seedDisputeFixture();
    const missing = await request(app)
      .post(`/api/v1/disputes/${disputeId}/transition`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ to: 'Under Review', expectedVersion: 0 });
    expect(missing.status).toBe(400);

    const ok = await request(app)
      .post(`/api/v1/disputes/${disputeId}/transition`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ to: 'Under Review', expectedVersion: 0, reasonCode: 'evidence_audit' });
    expect(ok.status).toBe(200);
    const evt = await Event.findOne({ chainId: poId, type: 'DISPUTE_UNDER_REVIEW' })
      .sort({ seq: -1 })
      .lean();
    expect(evt?.payload.reasonCode).toBe('evidence_audit');
    expect((await verifyChain(poId)).valid).toBe(true);
  });

  it('sweeper: uses system:intent-sweeper actor while preserving intendedBy in payload', async () => {
    const { poId, disputeId } = await seedDisputeFixture();
    await Dispute.updateOne(
      { _id: disputeId },
      {
        $set: {
          status: 'Under Review',
          version: 1,
          ledgerIntent: {
            intentId: 'sys-actor-check-001',
            type: 'DISPUTE_UNDER_REVIEW',
            payload: { disputeId, previousStatus: 'Open', newStatus: 'Under Review' },
            actor: 'mgr-crash-sim',
            createdAt: new Date(),
          },
        },
      },
    );

    const swept = await sweepPendingDisputeIntents({ disputeId });
    expect(swept).toBe(1);
    const sweptEvent = await Event.findOne({
      chainId: poId,
      intentId: 'sys-actor-check-001',
    }).lean();
    expect(sweptEvent?.actor).toBe('system:intent-sweeper');
    expect(sweptEvent?.payload.intendedBy).toBe('mgr-crash-sim');
  });

  it('crash recovery (pre-append crash): sweeper completes pending ledgerIntent once with valid chain and clears intent', async () => {
    const { poId, disputeId } = await seedDisputeFixture();
    const initialCount = await Event.countDocuments({ chainId: poId });

    // Simulate process crash right after atomic Dispute update saved ledgerIntent (before appendEvent ran)
    await Dispute.updateOne(
      { _id: disputeId },
      {
        $set: {
          status: 'Under Review',
          version: 1,
          ledgerIntent: {
            intentId: 'crash-pre-append-001',
            type: 'DISPUTE_UNDER_REVIEW',
            payload: { disputeId, previousStatus: 'Open', newStatus: 'Under Review' },
            actor: 'mgr-crash-sim',
            createdAt: new Date(),
          },
        },
      },
    );

    const swept = await sweepPendingDisputeIntents({ disputeId });
    expect(swept).toBe(1);

    const afterCount = await Event.countDocuments({ chainId: poId });
    expect(afterCount).toBe(initialCount + 1);
    const updatedDispute = await Dispute.findById(disputeId).lean();
    expect(updatedDispute?.ledgerIntent).toBeUndefined();
    expect((await verifyChain(poId)).valid).toBe(true);

    // Calling sweeper again creates zero duplicates
    await sweepPendingDisputeIntents({ disputeId });
    expect(await Event.countDocuments({ chainId: poId })).toBe(afterCount);
  });

  it('crash recovery (post-append crash before intent clear): sweeper clears intent with ZERO duplicate events', async () => {
    const { poId, disputeId } = await seedDisputeFixture();

    await Dispute.updateOne(
      { _id: disputeId },
      {
        $set: {
          status: 'Under Review',
          version: 1,
          ledgerIntent: {
            intentId: 'crash-post-append-002',
            type: 'DISPUTE_UNDER_REVIEW',
            payload: { disputeId, previousStatus: 'Open', newStatus: 'Under Review' },
            actor: 'mgr-crash-sim',
            createdAt: new Date(),
          },
        },
      },
    );

    // Run first sweep (appends event & clears), then re-inject same intentId to mimic pre-clear crash
    await sweepPendingDisputeIntents({ disputeId });
    const countAfterFirst = await Event.countDocuments({ chainId: poId });

    await Dispute.updateOne(
      { _id: disputeId },
      {
        $set: {
          ledgerIntent: {
            intentId: 'crash-post-append-002',
            type: 'DISPUTE_UNDER_REVIEW',
            payload: { disputeId, previousStatus: 'Open', newStatus: 'Under Review' },
            actor: 'mgr-crash-sim',
            createdAt: new Date(),
          },
        },
      },
    );

    await sweepPendingDisputeIntents({ disputeId });
    expect(await Event.countDocuments({ chainId: poId })).toBe(countAfterFirst);
    const disp = await Dispute.findById(disputeId).lean();
    expect(disp?.ledgerIntent).toBeUndefined();
    expect((await verifyChain(poId)).valid).toBe(true);
  });

  it('handles two parallel dispute transitions via version optimistic concurrency (one 200 winner, one 409 conflict)', async () => {
    const { managerToken, disputeId } = await seedDisputeFixture();

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/v1/disputes/${disputeId}/transition`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ to: 'Under Review', expectedVersion: 0, reasonCode: 'initial_triage' }),
      request(app)
        .post(`/api/v1/disputes/${disputeId}/transition`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ to: 'Escalated', expectedVersion: 0 }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  });

  it('GST: rounds exact .5 basis-point half-up boundary upward', () => {
    // 110 * 500 / 10000 = 5.5 -> 6 (half-up); 105 * 500 / 10000 = 5.25 -> 5; 10050 * 1800 / 10000 = 1809
    expect(computeLineGstHalfUp(110, 500)).toBe(6);
    expect(computeLineGstHalfUp(105, 500)).toBe(5);
    expect(computeLineGstHalfUp(10050, 1800)).toBe(1809);
  });

  it('GST: sums individually rounded per-line GST amounts across multi-line disputes', () => {
    const breakdown = computeTaxBreakdownForLines(
      [
        { sku: 'SKU-A', financialImpact: 110 }, // 5.5 -> 6 at 500 bps
        { sku: 'SKU-B', financialImpact: 110 }, // 5.5 -> 6 at 500 bps (sum of rounded = 12, vs unrounded sum 220*500=11)
      ],
      undefined,
      500,
    );
    expect(breakdown.totalExTax).toBe(220);
    expect(breakdown.taxTotal).toBe(12);
    expect(breakdown.totalInclTax).toBe(232);
  });

  it('GST: returns zero tax at 0 bps and preserves ex-tax total', () => {
    expect(computeLineGstHalfUp(8000000, 0)).toBe(0);
    const breakdown = computeTaxBreakdownForLines(
      [{ sku: 'SKU-EXEMPT', financialImpact: 8000000 }],
      undefined,
      0,
    );
    expect(breakdown.taxTotal).toBe(0);
    expect(breakdown.totalInclTax).toBe(8000000);
  });

  it('GST: maintains exact integer minor units on large multi-crore amounts with zero float drift', () => {
    // ₹5,00,00,000.00 = 5,000,000,000 paise * 18% (1800 bps) = 900,000,000 paise exactly
    const tax = computeLineGstHalfUp(5000000000, 1800);
    expect(tax).toBe(900000000);
    expect(Number.isInteger(tax)).toBe(true);
  });

  it('propose-resolution: returns exact ex-tax, GST & incl-tax breakdown on credit note proposal', async () => {
    const { managerToken, disputeId } = await seedDisputeFixture();
    // 40 * 200,000 = 8,000,000 paise ex-tax; 18% (1800 bps) GST = 1,440,000; incl-tax = 9,440,000
    const res = await request(app)
      .post(`/api/v1/disputes/${disputeId}/propose-resolution`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        type: 'credit_note',
        taxRateBps: 1800,
        notes: 'Credit note with 18% GST',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.financialImpact).toBe(8000000);
    expect(res.body.data.taxTotal).toBe(1440000);
    expect(res.body.data.financialImpactInclTax).toBe(9440000);
    expect(res.body.data.proposedResolution.amount).toBe(9440000);
    expect(res.body.data.proposedResolution.amountExTax).toBe(8000000);
    expect(res.body.data.proposedResolution.taxAmount).toBe(1440000);
  });

  it('blocks resolution amount exceeding disputed value for Manager (403) and allows Admin only with overrideReason', async () => {
    const { adminToken, managerToken, disputeId } = await seedDisputeFixture();

    const mgrExceed = await request(app)
      .post(`/api/v1/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        type: 'refund',
        faultParty: 'supplier',
        amount: 9000000,
        closingNote: 'Over cap attempt',
      });
    expect(mgrExceed.status).toBe(403);

    const adminNoReason = await request(app)
      .post(`/api/v1/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        type: 'refund',
        faultParty: 'supplier',
        amount: 9000000,
      });
    expect(adminNoReason.status).toBe(400);

    const adminOverride = await request(app)
      .post(`/api/v1/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        type: 'refund',
        faultParty: 'supplier',
        amount: 9000000,
        overrideReason: 'Includes emergency air-freight recovery penalty approved by VP',
        closingNote: 'Settled with override',
      });
    expect(adminOverride.status).toBe(200);
    expect(adminOverride.body.data.status).toBe('Resolved');
    expect(adminOverride.body.data.resolution.amount).toBe(9000000);
  });

  it('requires replacementQty and promisedDate when resolution type is replacement', async () => {
    const { managerToken, disputeId } = await seedDisputeFixture();

    const missing = await request(app)
      .post(`/api/v1/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ type: 'replacement', faultParty: 'supplier', amount: 8000000 });
    expect(missing.status).toBe(400);

    const ok = await request(app)
      .post(`/api/v1/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        type: 'replacement',
        faultParty: 'supplier',
        amount: 8000000,
        replacementQty: 40,
        promisedDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        closingNote: 'Vendor dispatching 40 units next week',
      });
    expect(ok.status).toBe(200);
  });

  it('sets PO.paymentHold on dispute open, recomputes on GST proposal, clears on resolve, and re-activates when Admin reopens', async () => {
    const { adminToken, managerToken, poId, disputeId } = await seedDisputeFixture();

    let po = await PurchaseOrder.findById(poId).lean();
    expect(po?.paymentHold?.active).toBe(true);
    expect(po?.paymentHold?.heldAmount).toBe(8000000);
    expect(po?.paymentHold?.disputeIds.map((id) => id.toString())).toContain(disputeId);

    // Proposing 18% GST updates incl-tax heldAmount on PO
    await request(app)
      .post(`/api/v1/disputes/${disputeId}/propose-resolution`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ type: 'credit_note', taxRateBps: 1800 });
    po = await PurchaseOrder.findById(poId).lean();
    expect(po?.paymentHold?.heldAmount).toBe(9440000);

    // Resolving clears payment hold
    await request(app)
      .post(`/api/v1/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        type: 'credit_note',
        faultParty: 'supplier',
        taxRateBps: 1800,
        amount: 9440000,
        closingNote: 'Settled',
      });
    po = await PurchaseOrder.findById(poId).lean();
    expect(po?.paymentHold?.active).toBe(false);
    expect(po?.paymentHold?.heldAmount).toBe(0);

    // Admin Reopen (Resolved -> Under Review) immediately restores active payment hold
    const reopenRes = await request(app)
      .post(`/api/v1/disputes/${disputeId}/reopen`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Credit note bounced back by AP finance' });
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.data.status).toBe('Under Review');

    po = await PurchaseOrder.findById(poId).lean();
    expect(po?.paymentHold?.active).toBe(true);
    expect(po?.paymentHold?.heldAmount).toBe(9440000);

    // Idempotent helper returns consistent hold state
    const check = await recomputePaymentHold(poId);
    expect(check.active).toBe(true);
    expect(check.heldAmount).toBe(9440000);
  });

  it('stores dispute comments strictly as immutable COMMENT_ADDED events with internal vs shared visibility', async () => {
    const { managerToken, poId, disputeId } = await seedDisputeFixture();

    const c1 = await request(app)
      .post(`/api/v1/disputes/${disputeId}/comments`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ body: 'Internal finance check: withhold 18% GST too', visibility: 'internal' });
    const c2 = await request(app)
      .post(`/api/v1/disputes/${disputeId}/comments`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ body: 'Please upload the dispatch weighbridge slip', visibility: 'shared' });

    expect(c1.status).toBe(201);
    expect(c2.status).toBe(201);

    const timelineRes = await request(app)
      .get(`/api/v1/purchase-orders/${poId}/timeline?limit=50`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(timelineRes.status).toBe(200);

    const commentItems = timelineRes.body.data.items.filter(
      (i: { type: string }) => i.type === 'COMMENT_ADDED',
    );
    expect(commentItems).toHaveLength(2);
    expect(commentItems[0].visibility).toBe('internal');
    expect(commentItems[1].visibility).toBe('shared');
  });

  it('verifies chain upToSeq cleanly even after additional events advance the chain', async () => {
    const { managerToken, poId, disputeId } = await seedDisputeFixture();
    const midHead = (await PurchaseOrder.findById(poId).lean())!.ledgerHead!;
    const seqAtPack = midHead.seq!;
    const hashAtPack = midHead.hash!;

    // Advance chain with more events
    await request(app)
      .post(`/api/v1/disputes/${disputeId}/comments`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ body: 'Post-pack comment 1', visibility: 'internal' });

    const latestPo = await PurchaseOrder.findById(poId).lean();
    expect(latestPo!.ledgerHead.seq!).toBeGreaterThan(seqAtPack);

    const historicalCheck = await verifyChain(poId, seqAtPack);
    expect(historicalCheck.valid).toBe(true);
    expect(historicalCheck.headSeq).toBe(seqAtPack);
    expect(historicalCheck.headHash).toBe(hashAtPack);
  });
});
