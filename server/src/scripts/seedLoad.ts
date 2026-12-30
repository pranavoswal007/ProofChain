import os from 'os';
import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../config/db';
import {
  AnalyticsCache,
  AnomalyDismissal,
  Dispute,
  Organization,
  PurchaseOrder,
  Shipment,
  Supplier,
  User,
} from '../models';
import { getAnalyticsOverview, getSupplierScorecardById } from '../services/analytics.service';
import { invalidateOrgAnalyticsCache } from '../services/analyticsCache.service';

const LOAD_ORG_SLUG = 'proofchain-load-benchmark';
const SUPPLIER_COUNT = 200;
const PO_COUNT = 5000;
const DISPUTE_COUNT = 50000;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx]! * 100) / 100;
}

async function main() {
  await connectDB();
  const startAll = performance.now();

  let org = await Organization.findOne({ slug: LOAD_ORG_SLUG });
  if (org) {
    console.log(`[seed:load] Cleaning prior data for ${LOAD_ORG_SLUG}...`);
    await Promise.all([
      Dispute.deleteMany({ orgId: org._id }),
      PurchaseOrder.deleteMany({ orgId: org._id }),
      Shipment.deleteMany({ orgId: org._id }),
      Supplier.deleteMany({ orgId: org._id }),
      User.deleteMany({ orgId: org._id }),
      AnalyticsCache.deleteMany({ orgId: org._id }),
      AnomalyDismissal.deleteMany({ orgId: org._id }),
    ]);
  } else {
    org = await Organization.create({
      name: 'ProofChain Load Benchmark Org',
      slug: LOAD_ORG_SLUG,
      settings: {
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        slaHours: 48,
      },
    });
  }

  const orgId = org._id;
  const adminUser = await User.create({
    orgId,
    name: 'Load Benchmark Admin',
    email: 'load-admin@proofchain.local',
    passwordHash: 'not-used-in-benchmark-hash',
    role: 'Admin',
  });

  // 1. Insert 200 Suppliers
  const supplierDocs = Array.from({ length: SUPPLIER_COUNT }, (_, i) => ({
    _id: new mongoose.Types.ObjectId(),
    orgId,
    name: `Load Supplier ${String(i + 1).padStart(3, '0')}`,
    contact: { person: `Ops Lead ${i + 1}`, phone: `+91-98000-${String(10000 + i).slice(0, 5)}` },
    email: `load-supplier-${i + 1}@example.test`,
    ratingMetrics: {
      totalShipments: 25,
      disputeCount: 0,
      accuracyRate: 96,
      onTimeRate: 95,
      score: 4.5,
    },
  }));
  await Supplier.insertMany(supplierDocs, { ordered: false });

  // 2. Insert 5,000 Purchase Orders (spanning last 90 days)
  const now = Date.now();
  const dayMs = 86_400_000;
  const poDocs = Array.from({ length: PO_COUNT }, (_, i) => {
    const sup = supplierDocs[i % SUPPLIER_COUNT]!;
    const skuNum = (i % 40) + 1;
    const status = i < 3500 ? 'Closed' : i < 4200 ? 'Received' : 'Partially Received';
    const createdAt = new Date(now - ((i % 85) + 2) * dayMs);
    const orderedQty = 500;
    const unitPrice = 200_000; // ₹2,000.00 in paise
    return {
      _id: new mongoose.Types.ObjectId(),
      orgId,
      poNumber: `PO-LOAD-${String(i + 1).padStart(5, '0')}`,
      supplierId: sup._id,
      lineItems: [
        {
          sku: `SKU-LOAD-${String(skuNum).padStart(3, '0')}`,
          name: `Industrial Component ${skuNum}`,
          orderedQty,
          unitPrice,
        },
      ],
      expectedDeliveryDate: new Date(createdAt.getTime() + 3 * dayMs),
      status,
      totalValue: orderedQty * unitPrice,
      blindReceiving: false,
      isDemo: false,
      createdBy: adminUser._id,
      createdAt,
      updatedAt: createdAt,
    };
  });
  await PurchaseOrder.insertMany(poDocs, { ordered: false });

  // 3. Insert 5,000 Shipments (one baseline shipment per PO so accuracy = good/ordered works realistically)
  const shipmentDocs = poDocs.map((po, i) => ({
    _id: new mongoose.Types.ObjectId(),
    orgId,
    poId: po._id,
    deliveryNo: `DEL-LOAD-${String(i + 1).padStart(5, '0')}`,
    receivedBy: adminUser._id,
    receivedAt: po.expectedDeliveryDate,
    lineItems: [
      {
        sku: po.lineItems[0]!.sku,
        receivedQty: i % 5 === 0 ? 460 : 500,
        damagedQty: i % 10 === 0 ? 10 : 0,
      },
    ],
    status: i % 5 === 0 ? 'Discrepancy' : 'Matched',
    isFinalDelivery: po.status === 'Closed',
    isPartial: po.status !== 'Closed',
    createdAt: po.createdAt,
    updatedAt: po.updatedAt,
  }));
  await Shipment.insertMany(shipmentDocs, { ordered: false });

  // 4. Insert 50,000 Disputes in batches of 5,000
  const faultCycle = ['supplier', 'supplier', 'supplier', 'carrier', 'none'] as const;
  const statusCycle = [
    'Resolved',
    'Resolved',
    'Resolved',
    'Open',
    'Supplier Responded',
    'Escalated',
  ] as const;
  const batchSize = 5000;
  for (let offset = 0; offset < DISPUTE_COUNT; offset += batchSize) {
    const batch = [];
    for (let j = 0; j < batchSize; j += 1) {
      const idx = offset + j;
      const po = poDocs[idx % PO_COUNT]!;
      const ship = shipmentDocs[idx % PO_COUNT]!;
      const status = statusCycle[idx % statusCycle.length]!;
      const createdAt = new Date(po.createdAt.getTime() + 60 * 60 * 1000);
      const notifiedAt = new Date(createdAt.getTime() + 30 * 60 * 1000);
      const respondedAt = new Date(notifiedAt.getTime() + (2 + (idx % 20)) * 3600 * 1000);
      const resolvedAt = new Date(createdAt.getTime() + (6 + (idx % 48)) * 3600 * 1000);
      const slaDeadline = new Date(createdAt.getTime() + 48 * 3600 * 1000);
      const faultParty = faultCycle[idx % faultCycle.length]!;

      batch.push({
        orgId,
        poId: po._id,
        shipmentId: ship._id,
        supplierId: po.supplierId,
        status,
        reason: 'Automated load benchmark shortage record',
        discrepancies: [
          {
            sku: po.lineItems[0]!.sku,
            name: po.lineItems[0]!.name,
            orderedQty: 500,
            receivedQty: 460,
            damagedQty: 0,
            goodQty: 460,
            discrepancyQty: 40,
            classification: 'shortage',
            unitPrice: 200_000,
            financialImpact: 8_000_000,
            taxRateBps: 1800,
            taxAmount: 1_440_000,
            totalInclTax: 9_440_000,
          },
        ],
        financialImpact: 8_000_000,
        taxTotal: 1_440_000,
        financialImpactInclTax: 9_440_000,
        slaDeadline,
        notifiedAt,
        createdBy: adminUser._id,
        ...(status === 'Supplier Responded' || status === 'Resolved'
          ? {
              supplierResponse: {
                action: 'contest',
                responderName: 'Supplier Ops',
                respondedAt,
              },
            }
          : {}),
        ...(status === 'Resolved'
          ? {
              resolution: {
                type: idx % 15 === 0 ? 'rejected' : 'credit_note',
                faultParty,
                amount: 9_440_000,
                amountExTax: 8_000_000,
                taxAmount: 1_440_000,
                taxRateBps: 1800,
                supplierAgreed: true,
                resolvedAt,
              },
            }
          : {}),
        createdAt,
        updatedAt: resolvedAt,
      });
    }
    await Dispute.insertMany(batch, { ordered: false });
  }

  // Ensure indexes exist before running query benchmarks
  await Promise.all([
    Dispute.syncIndexes(),
    PurchaseOrder.syncIndexes(),
    Shipment.syncIndexes(),
    Supplier.syncIndexes(),
  ]);

  const seedMs = Math.round(performance.now() - startAll);
  console.log(
    `[seed:load] Seeded ${SUPPLIER_COUNT} suppliers, ${PO_COUNT} POs, ${DISPUTE_COUNT} disputes in ${seedMs}ms.`,
  );

  // Measure uncached cold aggregation p95 across 100 iterations per endpoint
  // Explicitly clear and verify AnalyticsCache count === 0 before each cold query
  const RUNS = 100;
  const overviewLatencies: number[] = [];
  const scorecardLatencies: number[] = [];
  const orgIdStr = orgId.toString();

  for (let run = 0; run < RUNS; run += 1) {
    await invalidateOrgAnalyticsCache(orgIdStr);
    const cacheRemaining = await AnalyticsCache.countDocuments({ orgId });
    if (cacheRemaining !== 0) {
      throw new Error(`Expected cleared analytics cache before cold run, found ${cacheRemaining}`);
    }

    const supId = supplierDocs[run % supplierDocs.length]!._id.toString();
    const t0 = performance.now();
    await getAnalyticsOverview({
      orgId: orgIdStr,
      role: 'Admin',
    });
    overviewLatencies.push(performance.now() - t0);

    await invalidateOrgAnalyticsCache(orgIdStr);
    if ((await AnalyticsCache.countDocuments({ orgId })) !== 0) {
      throw new Error('Expected cleared analytics cache before cold scorecard run');
    }

    const t1 = performance.now();
    await getSupplierScorecardById({
      orgId: orgIdStr,
      role: 'Admin',
      supplierId: supId,
    });
    scorecardLatencies.push(performance.now() - t1);
  }

  // Capture query plan explain() verifying IXSCAN usage on Dispute and PurchaseOrder pipelines
  const overviewDisputeExplain = await Dispute.collection
    .aggregate([{ $match: { orgId } }, { $group: { _id: '$status', count: { $sum: 1 } } }])
    .explain('executionStats');
  const scorecardPoExplain = await PurchaseOrder.collection
    .aggregate([
      { $match: { orgId, status: 'Closed' } },
      { $group: { _id: '$supplierId', closedPosCount: { $sum: 1 } } },
    ])
    .explain('executionStats');
  const scorecardDisputeExplain = await Dispute.collection
    .find({ orgId, poId: { $in: poDocs.slice(0, 50).map((p) => p._id) } })
    .explain('executionStats');

  const extractPlanSummary = (exp: Record<string, unknown>) => {
    const json = JSON.stringify(exp);
    const idxMatches = [...json.matchAll(/"indexName":"([^"]+)"/g)].map((m) => m[1]);
    const stageMatches = [...json.matchAll(/"stage":"([^"]+)"/g)].map((m) => m[1]);
    const execMatch = json.match(/"executionTimeMillis":(\d+)/);
    const docsMatch = json.match(/"totalDocsExamined":(\d+)/);
    return {
      stages: Array.from(new Set(stageMatches)),
      indexes: Array.from(new Set(idxMatches)),
      executionTimeMillis: execMatch ? Number(execMatch[1]) : null,
      totalDocsExamined: docsMatch ? Number(docsMatch[1]) : null,
    };
  };

  // Also measure cached latency (warm first, then hot hit)
  await invalidateOrgAnalyticsCache(orgIdStr);
  const tCache0 = performance.now();
  await getAnalyticsOverview({ orgId: orgIdStr, role: 'Admin' });
  const warmCacheOverviewMs = performance.now() - tCache0;
  const tCache1 = performance.now();
  await getAnalyticsOverview({ orgId: orgIdStr, role: 'Admin' });
  const hitCacheOverviewMs = performance.now() - tCache1;

  overviewLatencies.sort((a, b) => a - b);
  scorecardLatencies.sort((a, b) => a - b);

  const cpus = os.cpus();
  console.log(
    `[seed:load] Hardware: ${os.platform()} ${os.arch()}, ${cpus[0]?.model ?? 'CPU'} x${cpus.length}, RAM=${Math.round(os.totalmem() / 1024 / 1024 / 1024)}GB, DB=local MongoDB only`,
  );
  console.log(
    `[seed:load] Uncached overview (${RUNS} runs, cache verified 0, 50k disputes): p50=${percentile(overviewLatencies, 50)}ms, p95=${percentile(overviewLatencies, 95)}ms`,
  );
  console.log(
    `[seed:load] Uncached scorecard (${RUNS} runs, cache verified 0, 200 peers / 50k disputes): p50=${percentile(scorecardLatencies, 50)}ms, p95=${percentile(scorecardLatencies, 95)}ms`,
  );
  console.log(
    `[seed:load] Cached overview: warm=${Math.round(warmCacheOverviewMs * 100) / 100}ms, hit=${Math.round(hitCacheOverviewMs * 100) / 100}ms`,
  );
  console.log(
    `[seed:load] Explain (overview Dispute $match): ${JSON.stringify(extractPlanSummary(overviewDisputeExplain as Record<string, unknown>))}`,
  );
  console.log(
    `[seed:load] Explain (scorecard Closed PO $match): ${JSON.stringify(extractPlanSummary(scorecardPoExplain as Record<string, unknown>))}`,
  );
  console.log(
    `[seed:load] Explain (scorecard Dispute orgId+poId): ${JSON.stringify(extractPlanSummary(scorecardDisputeExplain as Record<string, unknown>))}`,
  );

  await disconnectDB();
}

main().catch((err) => {
  console.error('[seed:load] Failed:', err);
  process.exit(1);
});
