import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  Dispute,
  Event,
  Organization,
  PurchaseOrder,
  ScheduledJob,
  Supplier,
  User,
} from '../models';
import {
  acquireLock,
  buildSlaJobKeys,
  completeClaimedJob,
  releaseLock,
  renewLock,
  runSchedulerTick,
} from '../services/scheduler.service';
import { GENESIS_PREV_HASH, computeEventHash } from '../utils/crypto';

describe('Checkpoint A: Fenced SLA Scheduler, Lease Locks, Reclaim & Downtime Catch-Up', () => {
  let mongoServer: MongoMemoryServer;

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

  async function seedSchedulerFixtures(slaOffsetHours: number, expectedDeliveryOffsetHours = 24) {
    const org = await Organization.create({
      name: 'Scheduler Supply',
      slug: `sched-${Math.random().toString(36).slice(2, 7)}`,
      settings: { defaultSlaDays: 5, currency: 'INR', autoCloseReceiving: false },
    });
    const user = await User.create({
      name: 'Manager',
      email: `mgr-${Math.random().toString(36).slice(2, 7)}@sched.io`,
      passwordHash: 'hash',
      role: 'Manager',
      orgId: org._id,
    });
    const supplier = await Supplier.create({
      orgId: org._id,
      name: 'Sched Vendor',
      email: 'v@sched.io',
      contact: { person: 'Rep', phone: '555' },
    });
    const po = await PurchaseOrder.create({
      orgId: org._id,
      poNumber: `PO-SCH-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      supplierId: supplier._id,
      expectedDeliveryDate: new Date(Date.now() + expectedDeliveryOffsetHours * 3600_000),
      status: 'Open',
      totalValue: 1000000,
      lineItems: [{ sku: 'SKU-S1', name: 'Item', orderedQty: 100, unitPrice: 10000 }],
      createdBy: user._id,
    });
    const dispute = await Dispute.create({
      orgId: org._id,
      poId: po._id,
      supplierId: supplier._id,
      status: 'Open',
      version: 0,
      reason: 'Shortage test',
      discrepancies: [],
      financialImpact: 100000,
      taxTotal: 0,
      financialImpactInclTax: 100000,
      slaDeadline: new Date(Date.now() + slaOffsetHours * 3600_000),
      createdBy: user._id,
    });

    // Genesis event on PO chain
    const ts = new Date().toISOString();
    const h0 = computeEventHash({
      keyId: 'v1',
      chainId: po._id.toString(),
      seq: 0,
      type: 'PO_CREATED',
      shipmentId: null,
      prevHash: GENESIS_PREV_HASH,
      payload: { poNumber: po.poNumber },
      timestamp: ts,
      actor: user._id.toString(),
    });
    await Event.create({
      orgId: org._id,
      chainId: po._id,
      seq: 0,
      keyId: 'v1',
      type: 'PO_CREATED',
      actor: user._id.toString(),
      payload: { poNumber: po.poNumber },
      timestamp: ts,
      prevHash: GENESIS_PREV_HASH,
      hash: h0,
    });
    await PurchaseOrder.updateOne({ _id: po._id }, { $set: { ledgerHead: { seq: 0, hash: h0 } } });

    return { org, po, dispute };
  }

  it('prevents two competing workers from acquiring the exclusive scheduler lease simultaneously', async () => {
    const l1 = await acquireLock('sla-scheduler', 'worker-A', 30_000);
    const l2 = await acquireLock('sla-scheduler', 'worker-B', 30_000);
    expect(l1).not.toBeNull();
    expect(l1?.owner).toBe('worker-A');
    expect(l1?.fence).toBe(1);
    expect(l2).toBeNull();

    // Concurrent tick by worker-B observes acquiredLock=false and performs zero writes
    const tickB = await runSchedulerTick({ owner: 'worker-B' });
    expect(tickB.acquiredLock).toBe(false);

    await releaseLock('sla-scheduler', 'worker-A', l1!.fence);
    const l3 = await acquireLock('sla-scheduler', 'worker-B', 30_000);
    expect(l3?.owner).toBe('worker-B');
    expect(l3?.fence).toBe(2);
  });

  it('re-acquires lock with incremented fence after lease expires mid-job', async () => {
    const l1 = await acquireLock('sla-scheduler', 'worker-A', 5);
    expect(l1?.fence).toBe(1);
    await new Promise((r) => setTimeout(r, 25));

    const l2 = await acquireLock('sla-scheduler', 'worker-B', 30_000);
    expect(l2?.owner).toBe('worker-B');
    expect(l2?.fence).toBe(2);
  });

  it('reclaims a crashed running job past lockedUntil and executes idempotently via jobKey', async () => {
    const { po, dispute } = await seedSchedulerFixtures(-1);
    const keys = buildSlaJobKeys(dispute._id.toString(), dispute.slaDeadline);

    // Simulate worker crashing mid-job while status='running' and lockedUntil expired in past
    await ScheduledJob.create({
      jobKey: keys.escalateKey,
      orgId: po.orgId,
      poId: po._id,
      disputeId: dispute._id,
      jobType: 'sla_escalate',
      status: 'running',
      attempts: 1,
      runAfter: new Date(Date.now() - 60_000),
      lockedUntil: new Date(Date.now() - 10_000),
    });

    const tick = await runSchedulerTick({ owner: 'recovery-worker', now: new Date() });
    expect(tick.reclaimedStaleJobs).toBe(1);
    expect(tick.escalationsTriggered).toBe(1);

    const jobDoc = await ScheduledJob.findOne({ jobKey: keys.escalateKey }).lean();
    expect(jobDoc?.status).toBe('done');
    expect(jobDoc?.attempts).toBe(2);

    const updatedDispute = await Dispute.findById(dispute._id).lean();
    expect(updatedDispute?.status).toBe('Escalated');
  });

  it('changing dispute slaDeadline produces a new unique jobKey without colliding', async () => {
    const dId = new mongoose.Types.ObjectId().toString();
    const d1 = new Date('2026-12-20T00:00:00.000Z');
    const d2 = new Date('2026-12-25T00:00:00.000Z');
    const k1 = buildSlaJobKeys(dId, d1);
    const k2 = buildSlaJobKeys(dId, d2);
    expect(k1.warningKey).not.toBe(k2.warningKey);
    expect(k1.escalateKey).not.toBe(k2.escalateKey);
  });

  it('running cron tick twice (simulated time) produces exactly ONE SLA warning and ONE escalation', async () => {
    const { po, dispute } = await seedSchedulerFixtures(12); // deadline 12h away -> 24h warning already due!

    const t1 = await runSchedulerTick({ owner: 'cron-1', now: new Date() });
    const t2 = await runSchedulerTick({ owner: 'cron-2', now: new Date() });

    expect(t1.warningsTriggered).toBe(1);
    expect(t2.warningsTriggered).toBe(0);
    expect(await Event.countDocuments({ chainId: po._id, type: 'SLA_WARNING_SENT' })).toBe(1);

    // Advance simulated time past slaDeadline -> escalation fires once
    const futureNow = new Date(dispute.slaDeadline.getTime() + 60_000);
    const t3 = await runSchedulerTick({ owner: 'cron-3', now: futureNow });
    const t4 = await runSchedulerTick({ owner: 'cron-4', now: futureNow });
    expect(t3.escalationsTriggered).toBe(1);
    expect(t4.escalationsTriggered).toBe(0);
    expect(await Event.countDocuments({ chainId: po._id, type: 'DISPUTE_ESCALATED' })).toBe(1);
  });

  it('downtime catch-up processes oldest due jobs first up to cap and collapses multiple stale warnings into one digest', async () => {
    const f1 = await seedSchedulerFixtures(2);
    // Create a second dispute in the SAME org whose SLA warning is also due
    const f2Dispute = await Dispute.create({
      orgId: f1.org._id,
      poId: f1.po._id,
      supplierId: f1.po.supplierId,
      status: 'Open',
      version: 0,
      reason: 'Second overdue dispute',
      discrepancies: [],
      financialImpact: 50000,
      taxTotal: 0,
      financialImpactInclTax: 50000,
      slaDeadline: new Date(Date.now() + 4 * 3600_000),
      createdBy: f1.dispute.createdBy,
    });

    // Catch-up cap of 2 processes the 2 oldest due warning jobs and emits 1 org digest summary
    const res = await runSchedulerTick({
      owner: 'wake-worker',
      now: new Date(),
      catchUpCap: 2,
    });
    expect(res.processedJobs).toBe(2);
    expect(res.warningsTriggered).toBe(2);
    expect(res.digestSummariesEmitted).toBe(1);
    expect(f2Dispute._id).toBeTruthy();
  });

  it('emits DELIVERY_WINDOW_PASSED_NOTICE without auto-opening a shortage dispute when org autoCloseReceiving is false', async () => {
    const f = await seedSchedulerFixtures(72, -12); // PO expected delivery 12h in the past

    const res = await runSchedulerTick({ owner: 'win-worker', now: new Date() });
    expect(res.windowNoticesTriggered).toBe(1);
    expect(
      await Event.countDocuments({ chainId: f.po._id, type: 'DELIVERY_WINDOW_PASSED_NOTICE' }),
    ).toBe(1);
    // Still only the 1 pre-existing dispute; zero new auto-opened disputes
    expect(await Dispute.countDocuments({ poId: f.po._id })).toBe(1);
  });

  it('rejects stale fence write when a paused worker wakes up after lease expiry and another worker preempts the lock', async () => {
    const f = await seedSchedulerFixtures(12);
    const keys = buildSlaJobKeys(f.dispute._id.toString(), f.dispute.slaDeadline);
    await ScheduledJob.create({
      jobKey: keys.warningKey,
      orgId: f.po.orgId,
      poId: f.po._id,
      disputeId: f.dispute._id,
      jobType: 'sla_warning',
      status: 'pending',
      attempts: 0,
      runAfter: new Date(Date.now() - 60_000),
    });

    let pausedWorkerFence = 0;
    let pausedJobId = '';

    await expect(
      runSchedulerTick({
        owner: 'paused-worker-1',
        now: new Date(),
        leaseMs: 15,
        onJobClaimed: async ({ jobId, fence }) => {
          pausedJobId = jobId;
          pausedWorkerFence = fence;
          // Simulate Worker 1 pausing past its 15ms lease while Worker 2 preempts fence + 1
          await new Promise((r) => setTimeout(r, 35));
          const preempted = await acquireLock('sla-scheduler', 'active-worker-2', 30_000);
          expect(preempted?.fence).toBe(fence + 1);
          await ScheduledJob.updateOne({ _id: jobId }, { $set: { lastFence: preempted!.fence } });
        },
      }),
    ).rejects.toThrow(/STALE_FENCE/);

    // Direct fenced completion attempt with the stale fence is also rejected (returns false)
    const directReject = await completeClaimedJob(
      pausedJobId,
      'paused-worker-1',
      pausedWorkerFence,
    );
    expect(directReject).toBe(false);
    expect(keys.warningKey).toBeTruthy();
  });

  it('keeps lease alive across a long-running job via heartbeat renewal so a competing worker cannot acquire lock', async () => {
    const lease = await acquireLock('sla-scheduler', 'long-worker', 80);
    expect(lease).not.toBeNull();

    // Renew heartbeat every 40ms across 160ms total (> initial 80ms lease)
    for (let step = 0; step < 3; step += 1) {
      await new Promise((r) => setTimeout(r, 45));
      const renewed = await renewLock('sla-scheduler', 'long-worker', lease!.fence, 80);
      expect(renewed).toBe(true);
      const competitor = await acquireLock('sla-scheduler', 'intruder-worker', 80);
      expect(competitor).toBeNull();
    }

    await releaseLock('sla-scheduler', 'long-worker', lease!.fence);
    const afterDone = await acquireLock('sla-scheduler', 'next-worker', 80);
    expect(afterDone?.owner).toBe('next-worker');
  });
});
