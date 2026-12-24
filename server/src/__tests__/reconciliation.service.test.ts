import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Dispute, Event, Organization, PurchaseOrder, Supplier, type IPOLineItem } from '../models';
import { closePurchaseOrderReceiving, createPurchaseOrder } from '../services/po.service';
import { reconcileLineItems } from '../services/reconciliation.service';
import { createAndReconcileShipment } from '../services/shipment.service';

describe('Reconciliation Service — Pure Line-Item Rules', () => {
  const makePO = (items: IPOLineItem[]): IPOLineItem[] => items;

  it('matches when 500 units ordered and 500 received with 0 damaged', () => {
    const poItems = makePO([
      { sku: 'SKU-WIDGET-A', name: 'Precision Widget A', orderedQty: 500, unitPrice: 1250 },
    ]);

    const result = reconcileLineItems(
      poItems,
      [{ lineItems: [{ sku: 'SKU-WIDGET-A', receivedQty: 500, damagedQty: 0 }] }],
      { isFinalDelivery: true },
    );

    expect(result.hasDiscrepancy).toBe(false);
    expect(result.overallStatus).toBe('matched');
    expect(result.totalFinancialImpact).toBe(0);
    expect(result.discrepancies).toHaveLength(0);
  });

  it('detects shortage in the 500 ordered / 460 received final delivery scenario', () => {
    const poItems = makePO([
      { sku: 'SKU-VALVE-500', name: 'Industrial Valve', orderedQty: 500, unitPrice: 25 },
    ]);

    const result = reconcileLineItems(
      poItems,
      [{ lineItems: [{ sku: 'SKU-VALVE-500', receivedQty: 460, damagedQty: 0 }] }],
      { isFinalDelivery: true },
    );

    expect(result.hasDiscrepancy).toBe(true);
    expect(result.overallStatus).toBe('discrepancy');
    expect(result.totalFinancialImpact).toBe(1000);
    expect(result.discrepancies[0]).toMatchObject({
      sku: 'SKU-VALVE-500',
      orderedQty: 500,
      receivedQty: 460,
      goodQty: 460,
      discrepancyQty: 40,
      classification: 'shortage',
      financialImpact: 1000,
    });
  });

  it('does NOT flag shortage on a partial delivery (300 then 200 = matched)', () => {
    const poItems = makePO([
      { sku: 'SKU-MOTOR-X', name: 'Servo Motor X', orderedQty: 500, unitPrice: 40 },
    ]);

    const partial1 = reconcileLineItems(
      poItems,
      [{ lineItems: [{ sku: 'SKU-MOTOR-X', receivedQty: 300, damagedQty: 0 }] }],
      { isFinalDelivery: false },
    );
    expect(partial1.hasDiscrepancy).toBe(false);
    expect(partial1.overallStatus).toBe('partial');

    const finalSummary = reconcileLineItems(
      poItems,
      [
        { lineItems: [{ sku: 'SKU-MOTOR-X', receivedQty: 300, damagedQty: 0 }] },
        { lineItems: [{ sku: 'SKU-MOTOR-X', receivedQty: 200, damagedQty: 0 }] },
      ],
      { isFinalDelivery: false },
    );
    expect(finalSummary.hasDiscrepancy).toBe(false);
    expect(finalSummary.overallStatus).toBe('matched');
  });

  it('flags damage immediately even on a partial delivery without flagging unreceived shortage yet', () => {
    const poItems = makePO([
      { sku: 'SKU-GLASS-9', name: 'Tempered Panel', orderedQty: 500, unitPrice: 20 },
    ]);

    const result = reconcileLineItems(
      poItems,
      [{ lineItems: [{ sku: 'SKU-GLASS-9', receivedQty: 200, damagedQty: 15 }] }],
      { isFinalDelivery: false },
    );

    expect(result.hasDiscrepancy).toBe(true);
    expect(result.overallStatus).toBe('discrepancy');
    expect(result.discrepancies).toHaveLength(1);
    expect(result.discrepancies[0]).toMatchObject({
      classification: 'damaged',
      discrepancyQty: 15,
      financialImpact: 300,
    });
  });

  it('classifies overage immediately on partial or final delivery', () => {
    const poItems = makePO([
      { sku: 'SKU-BOLT-10', name: 'Titanium Bolt Pack', orderedQty: 500, unitPrice: 350 },
    ]);

    const result = reconcileLineItems(
      poItems,
      [{ lineItems: [{ sku: 'SKU-BOLT-10', receivedQty: 535, damagedQty: 0 }] }],
      { isFinalDelivery: false },
    );

    expect(result.hasDiscrepancy).toBe(true);
    expect(result.discrepancies[0]).toMatchObject({
      classification: 'overage',
      discrepancyQty: 35,
      financialImpact: 12250,
    });
  });
});

describe('Reconciliation Stateful Flows — Partial, Close Receiving & Dispute Idempotency', () => {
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

  async function seedPoFixture(poNumber: string, expectedDeliveryDate: Date) {
    const org = await Organization.create({
      name: `Org ${poNumber}`,
      slug: `org-${poNumber.toLowerCase()}`,
    });
    const supplier = await Supplier.create({
      orgId: org._id,
      name: `Supplier ${poNumber}`,
      email: `${poNumber.toLowerCase()}@sup.io`,
      contact: { person: 'Jane', phone: '555-0101' },
    });
    const actorId = new mongoose.Types.ObjectId().toString();
    const po = await createPurchaseOrder(org._id.toString(), actorId, {
      poNumber,
      supplierId: supplier._id.toString(),
      expectedDeliveryDate,
      lineItems: [{ sku: 'SKU-A', name: 'Part A', orderedQty: 500, unitPrice: 10 }],
    });
    return { org, supplier, actorId, po };
  }

  it('does not open shortage dispute when receivedAt > expectedDeliveryDate on a partial delivery', async () => {
    const { org, actorId, po } = await seedPoFixture(
      'PO-LATE-PARTIAL',
      new Date('2026-01-01T00:00:00.000Z'),
    );

    const rec = await createAndReconcileShipment(org._id.toString(), actorId, {
      poId: po._id.toString(),
      deliveryNo: 'DEL-LP-1',
      receivedAt: new Date('2026-02-01T00:00:00.000Z'),
      isFinalDelivery: false,
      lineItems: [{ sku: 'SKU-A', receivedQty: 300, damagedQty: 0 }],
    });

    expect(rec.shipment.status).toBe('Partial');
    expect(rec.dispute).toBeNull();
    const updatedPo = await PurchaseOrder.findById(po._id).lean();
    expect(updatedPo?.status).toBe('Partially Received');
  });

  it('opens a shortage dispute for the full ordered quantity when close-receiving is called with zero shipments', async () => {
    const { org, actorId, po } = await seedPoFixture(
      'PO-ZERO-SHIP',
      new Date('2026-12-30T00:00:00.000Z'),
    );

    const closed = await closePurchaseOrderReceiving(
      org._id.toString(),
      po._id.toString(),
      actorId,
      'Supplier failed to ship entire order',
    );

    expect(closed.po.status).toBe('Closed');
    expect(closed.alreadyClosed).toBe(false);
    expect(closed.dispute).toBeTruthy();
    expect(closed.dispute?.financialImpact).toBe(5000);
    expect(closed.dispute?.discrepancies[0]).toMatchObject({
      sku: 'SKU-A',
      orderedQty: 500,
      receivedQty: 0,
      discrepancyQty: 500,
      classification: 'shortage',
    });
  });

  it('rejects a shipment submitted after the PO is Closed with 409 Conflict', async () => {
    const { org, actorId, po } = await seedPoFixture(
      'PO-AFTER-CLOSE',
      new Date('2026-12-30T00:00:00.000Z'),
    );

    await closePurchaseOrderReceiving(org._id.toString(), po._id.toString(), actorId);

    await expect(
      createAndReconcileShipment(org._id.toString(), actorId, {
        poId: po._id.toString(),
        deliveryNo: 'DEL-LATE-CLOSED',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-A', receivedQty: 500, damagedQty: 0 }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('makes close-receiving idempotent when called twice', async () => {
    const { org, actorId, po } = await seedPoFixture(
      'PO-DOUBLE-CLOSE',
      new Date('2026-12-30T00:00:00.000Z'),
    );

    const first = await closePurchaseOrderReceiving(org._id.toString(), po._id.toString(), actorId);
    const second = await closePurchaseOrderReceiving(
      org._id.toString(),
      po._id.toString(),
      actorId,
    );

    expect(first.alreadyClosed).toBe(false);
    expect(second.alreadyClosed).toBe(true);
    expect(second.dispute?._id.toString()).toBe(first.dispute?._id.toString());

    const disputes = await Dispute.find({ poId: po._id });
    expect(disputes).toHaveLength(1);

    const closeEvents = await Event.find({ chainId: po._id, type: 'PO_RECEIVING_CLOSED' });
    expect(closeEvents).toHaveLength(1);
  });

  it('500 ordered -> 300 partial (no dispute) -> 160 final (1 dispute for 40) -> extra 40 updates figures without auto-resolving', async () => {
    const { org, actorId, po } = await seedPoFixture(
      'PO-EXTRA-40',
      new Date('2026-12-30T00:00:00.000Z'),
    );

    // 1. 300 received partial -> no dispute
    const r1 = await createAndReconcileShipment(org._id.toString(), actorId, {
      poId: po._id.toString(),
      deliveryNo: 'DEL-E-1',
      isFinalDelivery: false,
      lineItems: [{ sku: 'SKU-A', receivedQty: 300, damagedQty: 0 }],
    });
    expect(r1.dispute).toBeNull();

    // 2. 160 received final -> cumulative 460, 1 dispute for 40 short ($400)
    const r2 = await createAndReconcileShipment(org._id.toString(), actorId, {
      poId: po._id.toString(),
      deliveryNo: 'DEL-E-2',
      isFinalDelivery: true,
      lineItems: [{ sku: 'SKU-A', receivedQty: 160, damagedQty: 0 }],
    });
    expect(r2.dispute).toBeTruthy();
    expect(r2.dispute?.financialImpact).toBe(400);
    expect(r2.dispute?.discrepancies).toHaveLength(1);
    const disputeId = r2.dispute!._id.toString();

    // 3. Extra shipment of 40 arrives -> cumulative 500; dispute stays Open for human resolution with updated figures
    const r3 = await createAndReconcileShipment(org._id.toString(), actorId, {
      poId: po._id.toString(),
      deliveryNo: 'DEL-E-3',
      isFinalDelivery: true,
      lineItems: [{ sku: 'SKU-A', receivedQty: 40, damagedQty: 0 }],
    });

    expect(r3.dispute?._id.toString()).toBe(disputeId);
    expect(r3.dispute?.status).toBe('Open'); // NOT auto-resolved
    expect(r3.dispute?.financialImpact).toBe(0);
    expect(r3.dispute?.discrepancies).toHaveLength(0);

    const allDisputes = await Dispute.find({ poId: po._id });
    expect(allDisputes).toHaveLength(1);
  });

  it('opens a new dispute only after the prior dispute on the PO is Resolved', async () => {
    const { org, actorId, po } = await seedPoFixture(
      'PO-NEW-AFTER-RES',
      new Date('2026-12-30T00:00:00.000Z'),
    );

    const r1 = await createAndReconcileShipment(org._id.toString(), actorId, {
      poId: po._id.toString(),
      deliveryNo: 'DEL-R-1',
      isFinalDelivery: false,
      lineItems: [{ sku: 'SKU-A', receivedQty: 200, damagedQty: 10 }],
    });
    const d1Id = r1.dispute!._id.toString();

    await Dispute.updateOne({ _id: d1Id }, { $set: { status: 'Resolved' } });

    const r2 = await createAndReconcileShipment(org._id.toString(), actorId, {
      poId: po._id.toString(),
      deliveryNo: 'DEL-R-2',
      isFinalDelivery: true,
      lineItems: [{ sku: 'SKU-A', receivedQty: 350, damagedQty: 0 }], // good = 540 (overage 40)
    });

    expect(r2.dispute!._id.toString()).not.toBe(d1Id);
    expect(await Dispute.countDocuments({ poId: po._id })).toBe(2);
  });
});
