import crypto from 'crypto';
import mongoose from 'mongoose';
import os from 'os';
import { performance } from 'perf_hooks';
import { env } from '../config/env';
import { Event, Organization, PurchaseOrder, Supplier } from '../models';
import { verifyChain } from '../services/ledger.service';
import { computeEventHash, GENESIS_PREV_HASH } from '../utils/crypto';

async function seedSequentialEvents(
  orgId: mongoose.Types.ObjectId,
  chainId: mongoose.Types.ObjectId,
  actor: string,
  count: number,
  startSeq: number,
  initialPrevHash: string,
): Promise<{ lastSeq: number; lastHash: string }> {
  const docs: Array<Record<string, unknown>> = [];
  let prevHash = initialPrevHash;

  for (let i = 0; i < count; i += 1) {
    const seq = startSeq + i;
    const timestamp = new Date(1798000000000 + seq * 1000);
    const payload = { step: seq, note: `Benchmark synthetic ledger event #${seq}` };
    const hash = computeEventHash({
      chainId: chainId.toString(),
      seq,
      prevHash,
      type: 'COMMENT_ADDED',
      shipmentId: null,
      payload,
      timestamp: timestamp.toISOString(),
      actor,
      keyId: env.LEDGER_KEY_ID,
    });
    docs.push({
      orgId,
      chainId,
      shipmentId: null,
      seq,
      type: 'COMMENT_ADDED',
      actor,
      payload,
      timestamp,
      prevHash,
      keyId: env.LEDGER_KEY_ID,
      hash,
    });
    prevHash = hash;
  }

  for (let offset = 0; offset < docs.length; offset += 2000) {
    await Event.collection.insertMany(docs.slice(offset, offset + 2000));
  }

  const lastSeq = startSeq + count - 1;
  await PurchaseOrder.updateOne(
    { _id: chainId },
    { $set: { ledgerHead: { seq: lastSeq, hash: prevHash } } },
  );
  return { lastSeq, lastHash: prevHash };
}

async function runBenchmark() {
  const benchDbName = `proofchain_bench_${crypto.randomBytes(4).toString('hex')}`;
  const url = new URL(env.MONGODB_URI);
  url.pathname = `/${benchDbName}`;
  await mongoose.connect(url.toString());

  try {
    await Event.syncIndexes();
    const org = await Organization.create({ name: 'Bench Org', slug: `bench-${Date.now()}` });
    const sup = await Supplier.create({
      orgId: org._id,
      name: 'Bench Supplier',
      email: 'bench@supplier.local',
      contact: { person: 'Bench Ops', phone: '+91-9000000000' },
    });
    const po = await PurchaseOrder.create({
      orgId: org._id,
      poNumber: 'PO-BENCH-10K',
      supplierId: sup._id,
      createdBy: new mongoose.Types.ObjectId(),
      expectedDeliveryDate: new Date(),
      lineItems: [{ sku: 'SKU-1', name: 'Bench Valve', orderedQty: 100, unitPrice: 1000 }],
      totalValue: 100000,
    });

    const head1k = await seedSequentialEvents(
      org._id,
      po._id,
      org._id.toString(),
      1000,
      0,
      GENESIS_PREV_HASH,
    );

    const t1Start = performance.now();
    const res1k = await verifyChain(po._id);
    const ms1k = performance.now() - t1Start;

    await seedSequentialEvents(org._id, po._id, org._id.toString(), 9000, 1000, head1k.lastHash);

    const t10kStart = performance.now();
    const res10k = await verifyChain(po._id);
    const ms10k = performance.now() - t10kStart;

    // Incremental verification from event #9000 forward (equivalent to post-anchor suffix verification)
    const tIncStart = performance.now();
    const suffixCount = await Event.countDocuments({ chainId: po._id, seq: { $gte: 9000 } });
    const resInc = await verifyChain(po._id, 9999);
    const msIncReadOnly = performance.now() - tIncStart;

    const cpus = os.cpus();
    console.log(
      JSON.stringify(
        {
          hardware: `${os.platform()} ${os.arch()}, ${cpus[0]?.model ?? 'CPU'} x${cpus.length}, RAM=${Math.round(os.totalmem() / 1024 ** 3)}GB`,
          database: 'local MongoDB only',
          verify1000: {
            valid: res1k.valid,
            totalEvents: res1k.totalEvents,
            durationMs: Math.round(ms1k * 100) / 100,
          },
          verify10000: {
            valid: res10k.valid,
            totalEvents: res10k.totalEvents,
            durationMs: Math.round(ms10k * 100) / 100,
          },
          suffixCountExample: suffixCount,
          fullScanUpTo9999Ms: Math.round(msIncReadOnly * 100) / 100,
          resIncValid: resInc.valid,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.connection.dropDatabase().catch(() => undefined);
    await mongoose.disconnect();
  }
}

runBenchmark().catch((err) => {
  console.error('[bench:ledger] Failed:', err);
  process.exit(1);
});
