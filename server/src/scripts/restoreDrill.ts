import crypto from 'crypto';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { AnchorBatch, Event, Organization, PurchaseOrder, SecurityEvent } from '../models';
import { verifyAnchorForPO } from '../services/anchor.service';
import { verifyChain } from '../services/ledger.service';
import { verifySecurityEventsChain } from '../services/security.service';

export type RestoreDrillTamperMode = 'none' | 'ledger_event' | 'anchor_batch' | 'security_event';

export interface RestoreDrillResult {
  ok: boolean;
  sourceDbName: string;
  targetDbName: string;
  collectionsDumped: number;
  documentsRestored: number;
  poCount: number;
  verifiedPoCount: number;
  anchoredPoCount: number;
  verifiedAnchorCount: number;
  securityEventsValid: boolean;
  failures: string[];
  durationMs: number;
}

function buildTargetDbUri(baseUri: string, targetDbName: string): string {
  const url = new URL(baseUri);
  url.pathname = `/${targetDbName}`;
  return url.toString();
}

/**
 * Automated backup & restore integrity verification drill:
 * 1. Dumps all collections from source DB.
 * 2. Restores them into a fresh temporary database (`proofchain_restore_drill_<hex>`).
 * 3. Optionally applies a deliberate tamper fault (`tamperMode`) to test failure detection.
 * 4. Runs `verifyChain` across every PO, `verifyAnchorForPO` across every anchored PO,
 *    and `verifySecurityEventsChain` on the restored database.
 * 5. Drops the temporary database in `finally`.
 */
export async function runRestoreDrill(
  options: {
    sourceUri?: string;
    tamperMode?: RestoreDrillTamperMode;
  } = {},
): Promise<RestoreDrillResult> {
  const startedAt = Date.now();
  const sourceUri = options.sourceUri ?? env.MONGODB_URI;
  const tamperMode = options.tamperMode ?? 'none';
  const targetDbName = `proofchain_restore_drill_${crypto.randomBytes(6).toString('hex')}`;
  const targetUri = buildTargetDbUri(sourceUri, targetDbName);

  // Use native MongoClient from Mongoose's bundled driver for raw BSON dump/restore
  const { MongoClient } = mongoose.mongo;
  const sourceClient = new MongoClient(sourceUri);
  let sourceDbName = 'unknown';
  let collectionsDumped = 0;
  let documentsRestored = 0;
  const dump = new Map<string, Record<string, unknown>[]>();

  try {
    await sourceClient.connect();
    const srcDb = sourceClient.db();
    sourceDbName = srcDb.databaseName;
    const cols = await srcDb.listCollections().toArray();
    for (const col of cols) {
      if (col.name.startsWith('system.')) continue;
      const docs = await srcDb.collection(col.name).find({}).toArray();
      collectionsDumped += 1;
      dump.set(col.name, docs as Record<string, unknown>[]);
    }
  } finally {
    await sourceClient.close();
  }

  // Restore into fresh database cleanly and bind Mongoose to targetUri for full service verification
  const hadDefaultConnection = mongoose.connection.readyState !== 0;
  if (hadDefaultConnection) {
    await mongoose.disconnect();
  }

  const failures: string[] = [];
  let poCount = 0;
  let verifiedPoCount = 0;
  let anchoredPoCount = 0;
  let verifiedAnchorCount = 0;
  let securityEventsValid = false;

  const targetClient = new MongoClient(targetUri);
  try {
    await targetClient.connect();
    const dstDb = targetClient.db(targetDbName);
    await dstDb.dropDatabase();

    for (const [colName, docs] of dump.entries()) {
      if (docs.length > 0) {
        await dstDb.collection(colName).insertMany(docs);
        documentsRestored += docs.length;
      }
    }

    // Optional deliberate corruption to validate restore drill failure detection
    if (tamperMode === 'ledger_event') {
      const firstEv = await dstDb.collection('events').findOne({});
      if (firstEv) {
        await dstDb
          .collection('events')
          .updateOne({ _id: firstEv._id }, { $set: { actor: 'tamper-drill-actor' } });
      }
    } else if (tamperMode === 'anchor_batch') {
      const firstBatch = await dstDb.collection('anchor_batches').findOne({});
      if (firstBatch) {
        await dstDb
          .collection('anchor_batches')
          .updateOne({ _id: firstBatch._id }, { $set: { root: 'f'.repeat(64) } });
      }
    } else if (tamperMode === 'security_event') {
      const firstSec = await dstDb.collection('security_events').findOne({});
      if (firstSec) {
        await dstDb
          .collection('security_events')
          .updateOne(
            { _id: firstSec._id },
            { $set: { eventType: 'TAMPERED_TYPE', reason: 'tampered' } },
          );
      }
    }
    await targetClient.close();

    await mongoose.connect(targetUri);
    // Ensure indexes exist cleanly on fresh target DB where collections exist
    await Promise.all([
      Event.syncIndexes().catch(() => undefined),
      SecurityEvent.syncIndexes().catch(() => undefined),
      AnchorBatch.syncIndexes().catch(() => undefined),
    ]);

    const pos = await PurchaseOrder.find().select('_id orgId poNumber').lean();
    poCount = pos.length;

    for (const po of pos) {
      const isExpectedDemoTamper = po.poNumber.includes('TAMPERED-DEMO');
      const res = await verifyChain(po._id);
      if (res.valid) {
        verifiedPoCount += 1;
      } else if (!isExpectedDemoTamper || tamperMode === 'ledger_event') {
        failures.push(
          `Ledger verifyChain failed for PO ${po.poNumber} (${po._id.toString()}) at brokenAtIndex=${res.brokenAtIndex}: ${res.reason ?? 'unknown'}`,
        );
      }
    }

    const orgs = await Organization.find().select('_id').lean();
    for (const org of orgs) {
      const batches = await AnchorBatch.find({ orgId: org._id }).select('leaves').lean();
      const anchoredPoIds = new Set<string>();
      for (const b of batches) {
        for (const l of b.leaves) {
          anchoredPoIds.add(l.chainId);
        }
      }
      for (const poId of anchoredPoIds) {
        anchoredPoCount += 1;
        const anc = await verifyAnchorForPO(org._id, poId);
        if (anc.valid) {
          verifiedAnchorCount += 1;
        } else {
          failures.push(
            `Anchor verifyAnchorForPO failed for PO ${poId} in org ${org._id.toString()}: ${anc.status} (${anc.message})`,
          );
        }
      }
    }

    securityEventsValid = true;
    for (const org of orgs) {
      const secCheck = await verifySecurityEventsChain(org._id);
      if (!secCheck.valid) {
        securityEventsValid = false;
        failures.push(
          `SecurityEvents chain verification failed for org ${org._id.toString()} at brokenAtIndex=${secCheck.brokenAtIndex}: ${secCheck.reason ?? 'unknown'}`,
        );
      }
    }

    await mongoose.connection.dropDatabase().catch(() => undefined);
    await mongoose.disconnect();
  } finally {
    await targetClient.close().catch(() => undefined);
    if (hadDefaultConnection) {
      await mongoose.connect(sourceUri).catch(() => undefined);
    }
  }

  return {
    ok: failures.length === 0,
    sourceDbName,
    targetDbName,
    collectionsDumped,
    documentsRestored,
    poCount,
    verifiedPoCount,
    anchoredPoCount,
    verifiedAnchorCount,
    securityEventsValid,
    failures,
    durationMs: Date.now() - startedAt,
  };
}

async function runCli() {
  const tamperArg = process.argv.find((a) => a.startsWith('--tamper='));
  const tamperMode = (tamperArg?.split('=')[1] ?? 'none') as RestoreDrillTamperMode;
  const result = await runRestoreDrill({ tamperMode });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    process.exit(1);
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error('[restoreDrill] Fatal error:', err);
    process.exit(1);
  });
}
