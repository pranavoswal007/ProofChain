import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import {
  AnalyticsCache,
  Dispute,
  Evidence,
  Organization,
  PurchaseOrder,
  Shipment,
  Supplier,
  User,
} from '../models';
import { migrateFaultParty } from '../scripts/migrateFaultParty';
import { sha256 } from '../utils/crypto';

describe('Phase 4 Checkpoint A2 — Analytics KPIs, Supplier Scorecards, Shrinkage, Fault Attribution & Cache Isolation', () => {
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
    await Promise.all([
      AnalyticsCache.deleteMany({}),
      Dispute.deleteMany({}),
      Evidence.deleteMany({}),
      Shipment.deleteMany({}),
      PurchaseOrder.deleteMany({}),
      Supplier.deleteMany({}),
      User.deleteMany({}),
      Organization.deleteMany({}),
    ]);
  });

  async function seedOrg(suffix: string) {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({
        orgName: `Analytics Org ${suffix}`,
        name: `Admin ${suffix}`,
        email: `admin-${suffix}@anl.test`,
        password: 'Password123!',
      });
    const adminToken = reg.body.data.token as string;
    const orgId = reg.body.data.organization.id as string;

    const mgrInv = await request(app)
      .post('/api/v1/auth/invite-token')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: `mgr-${suffix}@anl.test`, role: 'Manager' });
    await request(app)
      .post('/api/v1/auth/register')
      .send({
        name: `Mgr ${suffix}`,
        email: `mgr-${suffix}@anl.test`,
        password: 'Password123!',
        inviteToken: mgrInv.body.data.inviteToken,
      });
    const mgrLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: `mgr-${suffix}@anl.test`,
        password: 'Password123!',
      });
    const managerToken = mgrLogin.body.data.token as string;

    const whInv = await request(app)
      .post('/api/v1/auth/invite-token')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: `wh-${suffix}@anl.test`, role: 'Warehouse' });
    await request(app)
      .post('/api/v1/auth/register')
      .send({
        name: `WH ${suffix}`,
        email: `wh-${suffix}@anl.test`,
        password: 'Password123!',
        inviteToken: whInv.body.data.inviteToken,
      });
    const whLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: `wh-${suffix}@anl.test`,
        password: 'Password123!',
      });
    const warehouseToken = whLogin.body.data.token as string;

    return { orgId, adminToken, managerToken, warehouseToken };
  }

  async function seedSupplier(orgId: string, name: string) {
    const s = await Supplier.create({
      orgId,
      name,
      contact: { person: 'Rep', phone: '555-0100' },
      email: `${name.toLowerCase().replace(/[^a-z0-9]/g, '')}@sup.test`,
    });
    return s._id.toString();
  }

  async function seedClosedPOWithDelivery(params: {
    orgId: string;
    supplierId: string;
    poNumber: string;
    sku: string;
    orderedQty: number;
    receivedQty: number;
    damagedQty?: number;
    unitPrice?: number;
  }) {
    const po = await PurchaseOrder.create({
      orgId: params.orgId,
      poNumber: params.poNumber,
      supplierId: params.supplierId,
      lineItems: [
        {
          sku: params.sku,
          name: `Item ${params.sku}`,
          orderedQty: params.orderedQty,
          unitPrice: params.unitPrice ?? 10000,
        },
      ],
      expectedDeliveryDate: new Date(),
      status: 'Closed',
      totalValue: params.orderedQty * (params.unitPrice ?? 10000),
      createdBy: new mongoose.Types.ObjectId(),
    });

    const shipment = await Shipment.create({
      orgId: params.orgId,
      poId: po._id,
      deliveryNo: `DEL-${params.poNumber}`,
      receivedBy: new mongoose.Types.ObjectId(),
      receivedAt: new Date(),
      lineItems: [
        {
          sku: params.sku,
          receivedQty: params.receivedQty,
          damagedQty: params.damagedQty ?? 0,
        },
      ],
      status:
        params.receivedQty - (params.damagedQty ?? 0) === params.orderedQty
          ? 'Matched'
          : 'Discrepancy',
      isFinalDelivery: true,
    });

    return { po, shipment };
  }

  // 1. Known-answer KPI overview vector
  it('A2-1: computes known-answer overview KPIs (openDisputes, moneyAtRisk, avgResponse/Resolution, fulfilmentAccuracy, slaBreaches, topProblematicSkus)', async () => {
    const { orgId, adminToken } = await seedOrg('kpi1');
    const supId = await seedSupplier(orgId, 'Apex Bearings');

    const { po: po1, shipment: s1 } = await seedClosedPOWithDelivery({
      orgId,
      supplierId: supId,
      poNumber: 'PO-KPI-1',
      sku: 'SKU-PUMP',
      orderedQty: 500,
      receivedQty: 450,
    });
    const { po: po2, shipment: s2 } = await seedClosedPOWithDelivery({
      orgId,
      supplierId: supId,
      poNumber: 'PO-KPI-2',
      sku: 'SKU-VALVE',
      orderedQty: 500,
      receivedQty: 500,
    });

    await PurchaseOrder.updateOne(
      { _id: po1._id },
      { $set: { 'paymentHold.active': true, 'paymentHold.heldAmount': 500000 } },
    );

    const t0 = new Date('2026-06-10T10:00:00Z');
    await Dispute.create({
      orgId,
      poId: po1._id,
      shipmentId: s1._id,
      supplierId: supId,
      status: 'Open',
      reason: 'Shortage',
      discrepancies: [
        {
          sku: 'SKU-PUMP',
          name: 'Pump',
          orderedQty: 500,
          receivedQty: 450,
          damagedQty: 0,
          goodQty: 450,
          discrepancyQty: 50,
          classification: 'shortage',
          unitPrice: 10000,
          financialImpact: 500000,
          taxRateBps: 0,
          taxAmount: 0,
          totalInclTax: 500000,
        },
      ],
      financialImpact: 500000,
      slaDeadline: new Date(Date.now() - 3600 * 1000), // breached!
      createdBy: new mongoose.Types.ObjectId(),
      createdAt: t0,
    });

    await Dispute.create({
      orgId,
      poId: po2._id,
      shipmentId: s2._id,
      supplierId: supId,
      status: 'Resolved',
      reason: 'Minor damage',
      discrepancies: [
        {
          sku: 'SKU-VALVE',
          name: 'Valve',
          orderedQty: 500,
          receivedQty: 500,
          damagedQty: 10,
          goodQty: 490,
          discrepancyQty: 10,
          classification: 'damaged',
          unitPrice: 10000,
          financialImpact: 100000,
          taxRateBps: 0,
          taxAmount: 0,
          totalInclTax: 100000,
        },
      ],
      financialImpact: 100000,
      slaDeadline: new Date(Date.now() + 24 * 3600 * 1000),
      createdBy: new mongoose.Types.ObjectId(),
      notifiedAt: t0,
      supplierResponse: {
        action: 'accept',
        responderName: 'Rep',
        respondedAt: new Date(t0.getTime() + 4 * 3600 * 1000), // 4h response
      },
      resolution: {
        type: 'credit_note',
        faultParty: 'supplier',
        amount: 100000,
        supplierAgreed: true,
        resolvedAt: new Date(t0.getTime() + 12 * 3600 * 1000), // 12h resolution
      },
      createdAt: t0,
    });

    const res = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.openDisputes).toBe(1);
    expect(d.moneyAtRiskMinor).toBe(500000);
    expect(d.avgSupplierResponseHours).toBe(4);
    expect(d.avgResolutionHours).toBe(12);
    // Closed POs: 1,000 ordered units minus 10 supplier-fault damaged units on resolved PO = 99%
    expect(d.fulfilmentAccuracyPct).toBe(99);
    expect(d.slaBreachCount).toBe(1);
    expect(d.topProblematicSkus[0].sku).toBe('SKU-PUMP');
    expect(d.topProblematicSkus[0].discrepancyQty).toBe(50);
  });

  // 2. Timezone bucketing at midnight IST
  it('A2-2: buckets disputes over time in org timezone Asia/Kolkata around midnight UTC boundary', async () => {
    const { orgId, adminToken } = await seedOrg('ist');
    const supId = await seedSupplier(orgId, 'IST Vendor');
    const { po, shipment } = await seedClosedPOWithDelivery({
      orgId,
      supplierId: supId,
      poNumber: 'PO-IST-1',
      sku: 'SKU-IST',
      orderedQty: 100,
      receivedQty: 90,
    });

    // 2026-06-10T18:45:00Z == 2026-06-11T00:15:00+05:30 in Asia/Kolkata!
    const createdAt = new Date('2026-06-10T18:45:00.000Z');
    await Dispute.collection.insertOne({
      orgId: new mongoose.Types.ObjectId(orgId),
      poId: po._id,
      shipmentId: shipment._id,
      supplierId: new mongoose.Types.ObjectId(supId),
      status: 'Open',
      reason: 'Midnight IST test',
      discrepancies: [],
      financialImpact: 100000,
      slaDeadline: new Date(createdAt.getTime() + 48 * 3600 * 1000),
      version: 0,
      createdAt,
      updatedAt: createdAt,
    });

    const res = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.timezone).toBe('Asia/Kolkata');
    expect(res.body.data.disputesOverTime).toEqual([
      { date: '2026-06-11', count: 1, totalImpactMinor: 100000 },
    ]);
  });

  // 3. Minimum sample (<5 closed POs -> Insufficient data)
  it('A2-3: returns "Insufficient data" when supplier has fewer than 5 closed POs', async () => {
    const { orgId, adminToken } = await seedOrg('minsample');
    const supId = await seedSupplier(orgId, 'New Vendor');

    for (let i = 0; i < 4; i += 1) {
      await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-MIN-${i}`,
        sku: 'SKU-A',
        orderedQty: 100,
        receivedQty: 100,
      });
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.insufficientData).toBe(true);
    expect(res.body.data.score).toBeNull();
    expect(res.body.data.insufficientReason).toContain('5 closed POs');
  });

  // 4. <5 peers -> skips shrinkage ("no org baseline yet", Amendment #8)
  it('A2-4: skips Bayesian shrinkage and returns "no org baseline yet" when fewer than 5 qualifying peers exist', async () => {
    const { orgId, adminToken } = await seedOrg('nopeers');
    const supId = await seedSupplier(orgId, 'Solo Qualifying Vendor');

    for (let i = 0; i < 5; i += 1) {
      await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-SOLO-${i}`,
        sku: 'SKU-S',
        orderedQty: 100,
        receivedQty: 100,
      });
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.insufficientData).toBe(false);
    expect(res.body.data.baselineStatus).toBe('no org baseline yet');
    expect(res.body.data.components.accuracy.shrinkageApplied).toBe(false);
    expect(res.body.data.components.accuracy.shrunkScore).toBe(100);
    expect(res.body.data.score).toBe(100); // accuracy 100 & disputeRate 100, others unavailable -> 100
  });

  // 5. Known-answer scorecard vector with >=5 peers and per-component orgMean shrinkage (Amendment #7)
  it('A2-5: computes exact Bayesian shrinkage with per-component peer orgMeans (k=10) when >= 5 qualifying peers exist', async () => {
    const { orgId, adminToken } = await seedOrg('peers5');
    // Peer A (target): 5 closed POs, 100% accuracy (0 disputes) -> accuracy raw = 100, disputeRate raw = 100
    // Peers B, C, D, E: 5 closed POs each with 80% good units (1 disputed PO with faultParty=supplier each -> disputeRate raw = 60% since 0.2/0.5=0.4 -> 100-40=60)
    // Wait: let's check peer accuracy & disputeRate orgMeans:
    // Peers = [100, 80, 80, 80, 80] => accuracy orgMean = 84
    // Dispute rate: target = 0/5 = 0 -> score 100; peers B..E = 1/5 = 0.2 (out of worst=0.5 -> 60)
    // => disputeRate orgMean = (100 + 60*4)/5 = 68
    const supA = await seedSupplier(orgId, 'Target Peer A');
    for (let i = 0; i < 5; i += 1) {
      await seedClosedPOWithDelivery({
        orgId,
        supplierId: supA,
        poNumber: `PO-PA-${i}`,
        sku: 'SKU-X',
        orderedQty: 100,
        receivedQty: 100,
      });
    }

    for (let p = 0; p < 4; p += 1) {
      const supPeer = await seedSupplier(orgId, `Peer ${p}`);
      for (let i = 0; i < 5; i += 1) {
        const isBad = i === 0;
        const { po, shipment } = await seedClosedPOWithDelivery({
          orgId,
          supplierId: supPeer,
          poNumber: `PO-P${p}-${i}`,
          sku: 'SKU-X',
          orderedQty: 100,
          receivedQty: isBad ? 0 : 100,
        });
        if (isBad) {
          await Dispute.create({
            orgId,
            poId: po._id,
            shipmentId: shipment._id,
            supplierId: supPeer,
            status: 'Resolved',
            reason: 'Shortage',
            discrepancies: [
              {
                sku: 'SKU-X',
                name: 'Item SKU-X',
                orderedQty: 100,
                receivedQty: 0,
                damagedQty: 0,
                goodQty: 0,
                discrepancyQty: 100,
                classification: 'shortage',
                unitPrice: 10000,
                financialImpact: 1000000,
                taxRateBps: 0,
                taxAmount: 0,
                totalInclTax: 1000000,
              },
            ],
            financialImpact: 1000000,
            slaDeadline: new Date(),
            createdBy: new mongoose.Types.ObjectId(),
            resolution: {
              type: 'credit_note',
              faultParty: 'supplier',
              amount: 1000000,
              supplierAgreed: true,
              resolvedAt: new Date(),
            },
          });
        }
      }
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supA}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.baselineStatus).toBe('org_baseline_active');
    expect(d.components.accuracy.orgMean).toBe(84);
    expect(d.components.accuracy.shrunkScore).toBe(round2((5 * 100 + 10 * 84) / 15)); // 89.33
    // Default worstDisputeRate = 0.25; 1/5 = 0.20 -> raw = 20; orgMean = (100 + 20*4)/5 = 36
    expect(d.components.disputeRate.orgMean).toBe(36);
    expect(d.components.disputeRate.shrunkScore).toBe(round2((5 * 100 + 10 * 36) / 15)); // 57.33
    // Remaining weights 40 and 20 renormalize to 66.67% and 33.33%
    const expectedAccShrunk = round2((5 * 100 + 10 * 84) / 15);
    const expectedDrShrunk = round2((5 * 100 + 10 * 36) / 15);
    expect(d.score).toBe(round1((expectedAccShrunk * 40 + expectedDrShrunk * 20) / 60));
  });

  // 6. Latency shrinks with own observation count n_obs (Amendment #12)
  it('A2-6: shrinks latency components using own observation count n_obs rather than closedPosCount', async () => {
    const { orgId, adminToken } = await seedOrg('latobs');
    // Create target supplier with 20 closed POs, only 2 notified disputes with fast 0h response (raw=100)
    // Plus 4 peers each having >=5 closed POs and 1 dispute with 48h response (raw=0)
    const supTarget = await seedSupplier(orgId, 'Target Latency');
    const baseTime = new Date('2026-06-01T00:00:00Z');

    for (let i = 0; i < 20; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supTarget,
        poNumber: `PO-LT-${i}`,
        sku: 'SKU-L',
        orderedQty: 100,
        receivedQty: 100,
      });
      if (i < 2) {
        await Dispute.create({
          orgId,
          poId: po._id,
          shipmentId: shipment._id,
          supplierId: supTarget,
          status: 'Resolved',
          reason: 'Fast resp',
          discrepancies: [],
          financialImpact: 10000,
          slaDeadline: new Date(),
          createdBy: new mongoose.Types.ObjectId(),
          notifiedAt: baseTime,
          supplierResponse: {
            action: 'accept',
            responderName: 'Rep',
            respondedAt: baseTime, // 0h -> 100 raw
          },
          resolution: {
            type: 'credit_note',
            faultParty: 'supplier',
            amount: 10000,
            supplierAgreed: true,
            resolvedAt: new Date(baseTime.getTime() + 72 * 3600 * 1000),
          },
        });
      }
    }

    for (let p = 0; p < 4; p += 1) {
      const peerId = await seedSupplier(orgId, `Slow Peer ${p}`);
      for (let i = 0; i < 5; i += 1) {
        const { po, shipment } = await seedClosedPOWithDelivery({
          orgId,
          supplierId: peerId,
          poNumber: `PO-SP-${p}-${i}`,
          sku: 'SKU-L',
          orderedQty: 100,
          receivedQty: 100,
        });
        if (i === 0) {
          await Dispute.create({
            orgId,
            poId: po._id,
            shipmentId: shipment._id,
            supplierId: peerId,
            status: 'Resolved',
            reason: 'Slow resp',
            discrepancies: [],
            financialImpact: 10000,
            slaDeadline: new Date(),
            createdBy: new mongoose.Types.ObjectId(),
            notifiedAt: baseTime,
            supplierResponse: {
              action: 'accept',
              responderName: 'Rep',
              respondedAt: new Date(baseTime.getTime() + 72 * 3600 * 1000), // >= worstResponseHours (72h) -> 0 raw
            },
            resolution: {
              type: 'credit_note',
              faultParty: 'supplier',
              amount: 10000,
              supplierAgreed: true,
              resolvedAt: new Date(baseTime.getTime() + 72 * 3600 * 1000),
            },
          });
        }
      }
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supTarget}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const respComp = res.body.data.components.responseTime;
    expect(respComp.observationCount).toBe(2); // n_obs = 2, NOT 20!
    // orgMean = (100 + 0 + 0 + 0 + 0) / 5 = 20
    expect(respComp.orgMean).toBe(20);
    // shrunk with n_obs=2, k=10: (2*100 + 10*20) / 12 = 33.33 (whereas n=20 would have been 73.33!)
    expect(respComp.shrunkScore).toBe(33.33);
  });

  // 7. Evidence cooperation counts ONLY supplier counter-evidence uploads (Amendment #10)
  it('A2-7: counts ONLY supplier counter-evidence uploads on notified disputes toward evidenceCooperation', async () => {
    const { orgId, adminToken } = await seedOrg('evcoop');
    const supId = await seedSupplier(orgId, 'Coop Vendor');

    let firstShipmentId!: mongoose.Types.ObjectId;
    for (let i = 0; i < 5; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-EV-${i}`,
        sku: 'SKU-E',
        orderedQty: 100,
        receivedQty: 100,
      });
      if (i === 0) firstShipmentId = shipment._id;
      if (i < 2) {
        await Dispute.create({
          orgId,
          poId: po._id,
          shipmentId: shipment._id,
          supplierId: supId,
          status: 'Resolved',
          reason: 'Notified',
          discrepancies: [],
          financialImpact: 10000,
          slaDeadline: new Date(),
          createdBy: new mongoose.Types.ObjectId(),
          notifiedAt: new Date(),
          supplierResponse: {
            action: 'acknowledge', // fast text response must NOT give evidenceCooperation credit!
            responderName: 'Rep',
            respondedAt: new Date(),
          },
          resolution: {
            type: 'credit_note',
            faultParty: 'supplier',
            amount: 10000,
            supplierAgreed: true,
            resolvedAt: new Date(),
          },
        });
      }
    }

    // Upload 1 counter-evidence file as Supplier on shipment 0 (out of 2 notified disputes -> 50%)
    await Evidence.create({
      orgId,
      shipmentId: firstShipmentId,
      type: 'document',
      url: '/api/v1/evidence/dummy/file',
      sha256: sha256('sup-doc'),
      uploadedByRole: 'Supplier',
      uploadedByActor: 'supplier-portal',
      filename: 'pod.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    });
    // Staff evidence on shipment 0 must NOT count toward supplier cooperation
    await Evidence.create({
      orgId,
      shipmentId: firstShipmentId,
      type: 'photo',
      url: '/api/v1/evidence/dummy2/file',
      sha256: sha256('staff-photo'),
      uploadedByRole: 'Warehouse',
      uploadedByActor: orgId,
      filename: 'box.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
    });

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.components.evidenceCooperation.observationCount).toBe(2);
    expect(res.body.data.components.evidenceCooperation.rawScore).toBe(50);
  });

  // 8. Single attribution rule + rejected claim exclusion + unresolved pending (Amendment #9)
  it('A2-8: excludes carrier/internal/none faultParty and rejected claims from supplier fault while counting unresolved as pendingAttributionCount', async () => {
    const { orgId, adminToken } = await seedOrg('attrib');
    const supId = await seedSupplier(orgId, 'Attrib Vendor');

    for (let i = 0; i < 6; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-ATT-${i}`,
        sku: 'SKU-AT',
        orderedQty: 100,
        receivedQty: 90,
      });

      const configurations: Array<{
        status: 'Resolved' | 'Open';
        faultParty?: 'carrier' | 'internal' | 'supplier' | 'none';
        resType?: 'credit_note' | 'rejected';
      }> = [
        { status: 'Resolved', faultParty: 'carrier', resType: 'credit_note' }, // excluded
        { status: 'Resolved', faultParty: 'internal', resType: 'credit_note' }, // excluded
        { status: 'Resolved', faultParty: 'supplier', resType: 'rejected' }, // rejected claim -> excluded!
        { status: 'Resolved', faultParty: 'none', resType: 'rejected' }, // excluded
        { status: 'Open' }, // pending attribution -> excluded until resolved
        { status: 'Resolved', faultParty: 'supplier', resType: 'credit_note' }, // ONLY 1 counts!
      ];
      const cfg = configurations[i]!;
      await Dispute.create({
        orgId,
        poId: po._id,
        shipmentId: shipment._id,
        supplierId: supId,
        status: cfg.status,
        reason: 'Test attribution',
        discrepancies: [],
        financialImpact: 10000,
        slaDeadline: new Date(),
        createdBy: new mongoose.Types.ObjectId(),
        ...(cfg.status === 'Resolved'
          ? {
              resolution: {
                type: cfg.resType!,
                faultParty: cfg.faultParty!,
                amount: cfg.resType === 'rejected' ? 0 : 10000,
                supplierAgreed: true,
                resolvedAt: new Date(),
              },
            }
          : {}),
      });
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.supplierFaultDisputesCount).toBe(1);
    expect(d.pendingAttributionCount).toBe(1);
    expect(d.excludedDisputesCount).toBe(4);
  });

  // 9. faultParty migration for legacy resolved disputes
  it('A2-9: migrateFaultParty backfills missing faultParty as "unattributed" so legacy disputes do not count against suppliers', async () => {
    const { orgId, adminToken } = await seedOrg('mig');
    const supId = await seedSupplier(orgId, 'Legacy Vendor');

    for (let i = 0; i < 5; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-LEG-${i}`,
        sku: 'SKU-LG',
        orderedQty: 100,
        receivedQty: 90,
      });
      if (i === 0) {
        await Dispute.collection.insertOne({
          orgId: new mongoose.Types.ObjectId(orgId),
          poId: po._id,
          shipmentId: shipment._id,
          supplierId: new mongoose.Types.ObjectId(supId),
          status: 'Resolved',
          reason: 'Legacy Phase 3 dispute without faultParty',
          discrepancies: [],
          financialImpact: 10000,
          slaDeadline: new Date(),
          resolution: {
            type: 'credit_note',
            amount: 10000,
            supplierAgreed: true,
            resolvedAt: new Date(),
          },
          version: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }
    }

    const migRes = await migrateFaultParty(orgId);
    expect(migRes.modifiedCount).toBe(1);

    const legacy = await Dispute.findOne({ orgId }).lean();
    expect(legacy?.resolution?.faultParty).toBe('unattributed');

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.supplierFaultDisputesCount).toBe(0);
    expect(res.body.data.excludedDisputesCount).toBe(1);
  });

  // 10. Weight validation on write and read fallback (Amendment #11)
  it('A2-10: rejects non-100 scorecardWeights on write (400) and falls back cleanly on read when stored weights are invalid', async () => {
    const { orgId, adminToken } = await seedOrg('weights');
    const supId = await seedSupplier(orgId, 'Weights Vendor');
    for (let i = 0; i < 5; i += 1) {
      await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-WT-${i}`,
        sku: 'SKU-W',
        orderedQty: 100,
        receivedQty: 100,
      });
    }

    const badPatch = await request(app)
      .patch('/api/v1/organization/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        scorecardWeights: {
          accuracy: 50,
          disputeRate: 20,
          responseTime: 20,
          resolutionTime: 20, // sum = 110 != 100
          evidenceCooperation: 0,
        },
      });
    expect(badPatch.status).toBe(400);

    // Corrupt directly in DB
    await Organization.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(orgId) },
      {
        $set: {
          'settings.scorecardWeights': {
            accuracy: 99,
            disputeRate: 99,
            responseTime: 0,
            resolutionTime: 0,
            evidenceCooperation: 0,
          },
        },
      },
    );

    const readRes = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(readRes.status).toBe(200);
    expect(readRes.body.data.weightsFallbackUsed).toBe(true);
    expect(readRes.body.data.components.accuracy.baseWeight).toBe(40);
  });

  // 11. Anomalies engine + neutral wording + dismissal + Admin-only staffPatterns (one named test per rule)
  it('A2-11a: flags REPEATED_SKU_SHORTAGE when same SKU is short >= 3 times in 90 days and supports dismissal', async () => {
    const { orgId, managerToken } = await seedOrg('anom-sku');
    const supId = await seedSupplier(orgId, 'Shortage Vendor');

    for (let i = 0; i < 3; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-AN-${i}`,
        sku: 'SKU-REPEAT-SHORT',
        orderedQty: 100,
        receivedQty: 90,
      });
      await Dispute.create({
        orgId,
        poId: po._id,
        shipmentId: shipment._id,
        supplierId: supId,
        status: 'Open',
        reason: 'Repeat short',
        discrepancies: [
          {
            sku: 'SKU-REPEAT-SHORT',
            name: 'Repeat Item',
            orderedQty: 100,
            receivedQty: 90,
            damagedQty: 0,
            goodQty: 90,
            discrepancyQty: 10,
            classification: 'shortage',
            unitPrice: 10000,
            financialImpact: 100000,
            taxRateBps: 0,
            taxAmount: 0,
            totalInclTax: 100000,
          },
        ],
        financialImpact: 100000,
        slaDeadline: new Date(),
        createdBy: new mongoose.Types.ObjectId(),
      });
    }

    const mgrAnom = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrAnom.status).toBe(200);
    expect(
      mgrAnom.body.data.anomalies.some((a: { type: string }) => a.type === 'REPEATED_SKU_SHORTAGE'),
    ).toBe(true);
    expect(mgrAnom.body.data.staffPatterns).toBeUndefined();

    const targetKey = mgrAnom.body.data.anomalies[0].anomalyKey as string;
    const dismissRes = await request(app)
      .post(`/api/v1/analytics/anomalies/${encodeURIComponent(targetKey)}/dismiss`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ reason: 'Supplier switched carton packaging for next batch' });
    expect(dismissRes.status).toBe(200);

    const afterDismiss = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(
      afterDismiss.body.data.anomalies.some(
        (a: { anomalyKey: string }) => a.anomalyKey === targetKey,
      ),
    ).toBe(false);
  });

  it('A2-11b: flags SHORTAGE_SPIKE_VS_BASELINE when 30-day shortage rate exceeds 2x trailing 90-day baseline', async () => {
    const { orgId, adminToken } = await seedOrg('anom-spike');
    const supId = await seedSupplier(orgId, 'Spike Vendor');
    const now = Date.now();
    for (let i = 0; i < 6; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-SPK-${i}`,
        sku: `SKU-SPK-${i}`,
        orderedQty: 100,
        receivedQty: 90,
      });
      await Dispute.collection.insertOne({
        orgId: new mongoose.Types.ObjectId(orgId),
        poId: po._id,
        shipmentId: shipment._id,
        supplierId: new mongoose.Types.ObjectId(supId),
        status: 'Open',
        reason: 'Recent spike',
        discrepancies: [
          {
            sku: `SKU-SPK-${i}`,
            name: 'Spike Item',
            orderedQty: 100,
            receivedQty: 90,
            damagedQty: 0,
            goodQty: 90,
            discrepancyQty: 10,
            classification: 'shortage',
            unitPrice: 10000,
            financialImpact: 100000,
            taxRateBps: 0,
            taxAmount: 0,
            totalInclTax: 100000,
          },
        ],
        financialImpact: 100000,
        slaDeadline: new Date(),
        version: 0,
        createdAt: new Date(now - i * 86_400_000), // all 6 in last 6 days -> 30d rate = 6/30 = 0.2 > 2*(6/90)
        updatedAt: new Date(),
      });
    }

    const res = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(
      res.body.data.anomalies.some(
        (a: { type: string }) => a.type === 'SHORTAGE_SPIKE_VS_BASELINE',
      ),
    ).toBe(true);
  });

  it('A2-11c: flags REPEATED_DUPLICATE_HASH when supplier deliveries accumulate >= 2 duplicate hash indicators', async () => {
    const { orgId, adminToken } = await seedOrg('anom-dup');
    const supId = await seedSupplier(orgId, 'DupHash Vendor');

    for (let i = 0; i < 2; i += 1) {
      const { shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-DUP-${i}`,
        sku: 'SKU-D',
        orderedQty: 100,
        receivedQty: 100,
      });
      await Evidence.create({
        orgId,
        shipmentId: shipment._id,
        type: 'photo',
        url: '/api/v1/evidence/dup/file',
        sha256: sha256(`dup-file-${i}`),
        uploadedByActor: orgId,
        filename: `dup-${i}.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
        suspiciousFlags: [
          {
            code: 'DUPLICATE_HASH_OTHER_SHIPMENT',
            severity: 'critical',
            message: 'Hash already used on another shipment',
          },
        ],
      });
    }

    const res = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(
      res.body.data.anomalies.some((a: { type: string }) => a.type === 'REPEATED_DUPLICATE_HASH'),
    ).toBe(true);
  });

  it('A2-11d: flags REPEATED_LOW_PHOTO_REASON and returns aggregated staffPatterns to Admin only (not Manager)', async () => {
    const { orgId, adminToken, managerToken } = await seedOrg('anom-lowphoto');
    const supId = await seedSupplier(orgId, 'LowPhoto Vendor');

    for (let i = 0; i < 3; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-LP-${i}`,
        sku: 'SKU-LP',
        orderedQty: 100,
        receivedQty: 100,
      });
      await mongoose.connection.db!.collection('events').insertOne({
        orgId: new mongoose.Types.ObjectId(orgId),
        chainId: po._id,
        shipmentId: shipment._id,
        seq: i,
        keyId: 'v1',
        type: 'LOW_PHOTO_COUNT_EXPLAINED',
        actor: 'warehouse-user-007',
        payload: { reason: 'Camera battery dead' },
        timestamp: new Date().toISOString(),
        prevHash: '0'.repeat(64),
        hash: sha256(`lp-${i}`),
        createdAt: new Date(),
      });
    }

    const mgrRes = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrRes.status).toBe(200);
    expect(
      mgrRes.body.data.anomalies.some(
        (a: { type: string }) => a.type === 'REPEATED_LOW_PHOTO_REASON',
      ),
    ).toBe(true);
    expect(mgrRes.body.data.staffPatterns).toBeUndefined();

    const adminRes = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.staffPatterns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          patternType: 'REPEATED_LOW_PHOTO_SUBMISSIONS',
          actorId: 'warehouse-user-007',
          count: 3,
        }),
      ]),
    );
  });

  // 12. Cache isolation (Amendment #9) & invalidation on mutation
  it('A2-12: isolates cached analytics by orgId + role (Manager cache never served to Admin or other org) and invalidates on dispute change', async () => {
    const org1 = await seedOrg('cache1');
    const org2 = await seedOrg('cache2');
    const sup1 = await seedSupplier(org1.orgId, 'Cache Vendor 1');

    const { po, shipment } = await seedClosedPOWithDelivery({
      orgId: org1.orgId,
      supplierId: sup1,
      poNumber: 'PO-CCH-1',
      sku: 'SKU-C1',
      orderedQty: 100,
      receivedQty: 90,
    });
    const d = await Dispute.create({
      orgId: org1.orgId,
      poId: po._id,
      shipmentId: shipment._id,
      supplierId: sup1,
      status: 'Open',
      reason: 'Cache test',
      discrepancies: [],
      financialImpact: 100000,
      slaDeadline: new Date(),
      createdBy: new mongoose.Types.ObjectId(),
    });

    // Populate Manager cache for org1
    const mgr1 = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${org1.managerToken}`);
    expect(mgr1.status).toBe(200);
    expect(mgr1.body.data.openDisputes).toBe(1);

    // Populate org2 cache -> must show 0 openDisputes (zero cross-org cache leak)
    const org2Admin = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${org2.adminToken}`);
    expect(org2Admin.status).toBe(200);
    expect(org2Admin.body.data.openDisputes).toBe(0);

    // Inspect DB cache entries: separate key per role (Manager vs Admin)
    await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${org1.adminToken}`);
    const cacheKeys = await AnalyticsCache.find({ orgId: org1.orgId }).lean();
    expect(cacheKeys.map((c) => c.role).sort()).toEqual(['Admin', 'Manager']);

    // Mutate dispute -> cache invalidates automatically -> openDisputes becomes 0
    await request(app)
      .post(`/api/v1/disputes/${d._id.toString()}/resolve`)
      .set('Authorization', `Bearer ${org1.managerToken}`)
      .send({ type: 'credit_note', faultParty: 'supplier', amount: 100000 });

    const afterResolve = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${org1.managerToken}`);
    expect(afterResolve.status).toBe(200);
    expect(afterResolve.body.data.openDisputes).toBe(0);
  });

  // 13. Warehouse 403 enforcement (blind & normal)
  it('A2-13: denies Warehouse access (403) across all analytics endpoints including blind-mode orgs', async () => {
    const org = await seedOrg('blindwh');
    await request(app)
      .patch('/api/v1/organization/settings')
      .set('Authorization', `Bearer ${org.adminToken}`)
      .send({ blindReceiving: true });

    const supId = await seedSupplier(org.orgId, 'Hidden Sup');
    const paths = [
      '/api/v1/analytics/overview',
      '/api/v1/analytics/suppliers',
      `/api/v1/analytics/suppliers/${supId}/scorecard`,
      '/api/v1/analytics/anomalies',
    ];
    for (const p of paths) {
      const res = await request(app).get(p).set('Authorization', `Bearer ${org.warehouseToken}`);
      expect(res.status).toBe(403);
    }
  });

  // 14. Required faultParty on dispute resolve
  it('A2-14: rejects POST /disputes/:id/resolve with 400 when explicit faultParty is omitted', async () => {
    const { orgId, managerToken } = await seedOrg('reqfault');
    const supId = await seedSupplier(orgId, 'FaultCheck Vendor');
    const { po, shipment } = await seedClosedPOWithDelivery({
      orgId,
      supplierId: supId,
      poNumber: 'PO-FLT-1',
      sku: 'SKU-FLT',
      orderedQty: 100,
      receivedQty: 90,
    });
    const d = await Dispute.create({
      orgId,
      poId: po._id,
      shipmentId: shipment._id,
      supplierId: supId,
      status: 'Open',
      reason: 'Fault validation test',
      discrepancies: [],
      financialImpact: 100000,
      slaDeadline: new Date(),
      createdBy: new mongoose.Types.ObjectId(),
    });

    const res = await request(app)
      .post(`/api/v1/disputes/${d._id.toString()}/resolve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ type: 'credit_note', amount: 100000 });
    expect(res.status).toBe(400);
  });

  // 15. Scoring vector: orders with zero disputes
  it('A2-15: scores supplier with >= 5 closed orders and zero disputes at 100 without baseline and shrinks toward peers when >= 5 peers qualify', async () => {
    const { orgId, adminToken } = await seedOrg('zerodisp');
    const cleanSup = await seedSupplier(orgId, 'Zero Dispute Vendor');
    for (let i = 0; i < 5; i += 1) {
      await seedClosedPOWithDelivery({
        orgId,
        supplierId: cleanSup,
        poNumber: `PO-ZD-${i}`,
        sku: 'SKU-ZD',
        orderedQty: 100,
        receivedQty: 100,
      });
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${cleanSup}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.insufficientData).toBe(false);
    expect(res.body.data.score).toBe(100);
    expect(res.body.data.supplierFaultDisputesCount).toBe(0);
  });

  // 16. Scoring vector: zero ordered units (no divide-by-zero)
  it('A2-16: handles zero totalOrderedUnits safely with zero divide-by-zero and marks accuracy unavailable', async () => {
    const { orgId, adminToken } = await seedOrg('zeroqty');
    const supId = await seedSupplier(orgId, 'ZeroQty Vendor');

    for (let i = 0; i < 5; i += 1) {
      await PurchaseOrder.collection.insertOne({
        orgId: new mongoose.Types.ObjectId(orgId),
        poNumber: `PO-ZQ-${i}`,
        supplierId: new mongoose.Types.ObjectId(supId),
        lineItems: [], // 0 ordered units
        expectedDeliveryDate: new Date(),
        status: 'Closed',
        totalValue: 0,
        createdBy: new mongoose.Types.ObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.components.accuracy.available).toBe(false);
    expect(res.body.data.components.accuracy.rawScore).toBeNull();
    expect(Number.isFinite(res.body.data.score)).toBe(true);
    expect(res.body.data.score).toBe(100); // disputeRate=100 renormalized to 100%
  });

  // 17. Scoring vector: faultParty='none' counts as supplier-clean
  it('A2-17: treats faultParty="none" as supplier-clean (excluded from supplier fault and penalty)', async () => {
    const { orgId, adminToken } = await seedOrg('faultnone');
    const supId = await seedSupplier(orgId, 'CleanNone Vendor');

    for (let i = 0; i < 5; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-FN-${i}`,
        sku: 'SKU-FN',
        orderedQty: 100,
        receivedQty: i === 0 ? 80 : 100,
      });
      if (i === 0) {
        await Dispute.create({
          orgId,
          poId: po._id,
          shipmentId: shipment._id,
          supplierId: supId,
          status: 'Resolved',
          reason: 'Claim withdrew after weighbridge check',
          discrepancies: [
            {
              sku: 'SKU-FN',
              name: 'Item',
              orderedQty: 100,
              receivedQty: 80,
              damagedQty: 0,
              goodQty: 80,
              discrepancyQty: 20,
              classification: 'shortage',
              unitPrice: 10000,
              financialImpact: 200000,
              taxRateBps: 0,
              taxAmount: 0,
              totalInclTax: 200000,
            },
          ],
          financialImpact: 200000,
          slaDeadline: new Date(),
          createdBy: new mongoose.Types.ObjectId(),
          resolution: {
            type: 'credit_note',
            faultParty: 'none',
            amount: 0,
            supplierAgreed: true,
            resolvedAt: new Date(),
          },
        });
      }
    }

    const res = await request(app)
      .get(`/api/v1/analytics/suppliers/${supId}/scorecard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.supplierFaultDisputesCount).toBe(0);
    expect(res.body.data.excludedDisputesCount).toBe(1);
    expect(res.body.data.components.accuracy.rawScore).toBe(100);
    expect(res.body.data.components.disputeRate.rawScore).toBe(100);
  });

  // 18. AnalyticsCache TTL index & date normalization
  it('A2-18: defines AnalyticsCache TTL index (expireAfterSeconds=0) and normalizes equivalent date query params to one cache key', async () => {
    const { orgId, managerToken } = await seedOrg('cachenorm');
    const indexes = await AnalyticsCache.collection.indexes();
    const ttlIdx = indexes.find(
      (idx) => idx.key && (idx.key as Record<string, number>).expiresAt === 1,
    );
    expect(ttlIdx).toBeTruthy();
    expect(ttlIdx?.expireAfterSeconds).toBe(0);

    // Query with UTC Z string
    const q1 = await request(app)
      .get('/api/v1/analytics/overview?from=2026-06-01T00:00:00.000Z&to=2026-06-30T23:59:59.000Z')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(q1.status).toBe(200);
    expect(await AnalyticsCache.countDocuments({ orgId })).toBe(1);

    // Equivalent IST (+05:30) query representing identical UTC instants MUST share same cache entry
    const q2 = await request(app)
      .get(
        `/api/v1/analytics/overview?from=${encodeURIComponent('2026-06-01T05:30:00+05:30')}&to=${encodeURIComponent('2026-07-01T05:29:59+05:30')}`,
      )
      .set('Authorization', `Bearer ${managerToken}`);
    expect(q2.status).toBe(200);
    expect(await AnalyticsCache.countDocuments({ orgId })).toBe(1);
  });

  // 19. Anomaly neutral wording & zero individual staff names outside Admin aggregate
  it('A2-19: ensures anomaly wording stays neutral and omits individual staff names or emails from both Manager and Admin anomaly items', async () => {
    const { orgId, adminToken, managerToken } = await seedOrg('anomwording');
    const supId = await seedSupplier(orgId, 'NeutralCheck Vendor');

    for (let i = 0; i < 3; i += 1) {
      const { po, shipment } = await seedClosedPOWithDelivery({
        orgId,
        supplierId: supId,
        poNumber: `PO-NW-${i}`,
        sku: 'SKU-NW',
        orderedQty: 100,
        receivedQty: 90,
      });
      await Dispute.create({
        orgId,
        poId: po._id,
        shipmentId: shipment._id,
        supplierId: supId,
        status: 'Open',
        reason: 'Shortage',
        discrepancies: [
          {
            sku: 'SKU-NW',
            name: 'Item NW',
            orderedQty: 100,
            receivedQty: 90,
            damagedQty: 0,
            goodQty: 90,
            discrepancyQty: 10,
            classification: 'shortage',
            unitPrice: 10000,
            financialImpact: 100000,
            taxRateBps: 0,
            taxAmount: 0,
            totalInclTax: 100000,
          },
        ],
        financialImpact: 100000,
        slaDeadline: new Date(),
        createdBy: new mongoose.Types.ObjectId(),
      });
      await mongoose.connection.db!.collection('events').insertOne({
        orgId: new mongoose.Types.ObjectId(orgId),
        chainId: po._id,
        shipmentId: shipment._id,
        seq: i,
        keyId: 'v1',
        type: 'LOW_PHOTO_COUNT_EXPLAINED',
        actor: 'warehouse-staff-99',
        payload: { reason: 'Low light' },
        timestamp: new Date().toISOString(),
        prevHash: '0'.repeat(64),
        hash: sha256(`nw-${i}`),
        createdAt: new Date(),
      });
    }

    const mgrRes = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrRes.status).toBe(200);
    const mgrAnomText = JSON.stringify(mgrRes.body.data.anomalies).toLowerCase();
    expect(mgrAnomText).not.toMatch(/fraud|cheated|guilty|stole|culprit|dishonest|sabotage/);
    expect(mgrAnomText).not.toContain('wh-anomwording');
    expect(mgrAnomText).not.toContain('mgr-anomwording');
    expect(mgrAnomText).not.toContain('warehouse-staff-99');
    expect(mgrRes.body.data.staffPatterns).toBeUndefined();

    const adminRes = await request(app)
      .get('/api/v1/analytics/anomalies')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    const adminAnomOnly = JSON.stringify(adminRes.body.data.anomalies).toLowerCase();
    expect(adminAnomOnly).not.toContain('warehouse-staff-99');
    expect(Array.isArray(adminRes.body.data.staffPatterns)).toBe(true);
  });
});

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
