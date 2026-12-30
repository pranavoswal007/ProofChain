import crypto from 'crypto';
import fs from 'fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import { setTestLedgerKeyringOverrides } from '../config/env';
import { assertProductionBootGuards, type ProdGuardConfig } from '../config/prodGuards';
import {
  Dispute,
  Event,
  Evidence,
  EvidencePack,
  Organization,
  PurchaseOrder,
  ScheduledJob,
  SecurityEvent,
} from '../models';
import {
  createEvidencePackJob,
  generateEvidencePackPdf,
  processPendingEvidencePackQueue,
} from '../services/evidencePack.service';
import { appendEvent, verifyChain } from '../services/ledger.service';
import { generateDiscrepancyReportCsv } from '../services/report.service';
import { runSchedulerTick } from '../services/scheduler.service';
import {
  acknowledgePoIntegrityFailure,
  getIntegrityStatusForPO,
  verifySecurityEventsChain,
} from '../services/security.service';
import { getUploadsRoot } from '../utils/uploadsPath';
import { collectRegisteredRoutes } from '../utils/routeIntrospect';
import { buildDecodableJpegNoExif } from './fixtures/jpegFixtures';

const VALID_JPEG = buildDecodableJpegNoExif();

function buildValidProdGuardConfig(): ProdGuardConfig {
  const { privateKey } = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return {
    nodeEnv: 'production',
    enforceProdGuards: true,
    cloudinaryCloudName: 'proofchain-prod',
    cloudinaryApiKey: 'prod-cloud-api-key',
    cloudinaryApiSecret: 'prod-cloud-api-secret',
    smtpHost: 'smtp.proofchain.example.com',
    demoMode: false,
    ledgerSecret: 'L'.repeat(32),
    mailOutboxKey: 'a'.repeat(64),
    jwtSecret: 'J'.repeat(32),
    magicLinkSecret: 'M'.repeat(32),
    internalTickSecret: 'T'.repeat(32),
    anchorSigningKey: privateKey,
    anchorKeyId: 'anchor-2026-v1',
    clientUrl: 'https://proofchain.example.com',
    cookieSecure: true,
  };
}

describe('Checkpoint 0: Phase 3 Closeout, Scoped Acks, Queue Limits, Erasure, Boot Guards & Security Sweeps', () => {
  let mongoServer: MongoMemoryServer;
  const app = createApp();

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    setTestLedgerKeyringOverrides(null);
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(async () => {
    setTestLedgerKeyringOverrides(null);
    jest.restoreAllMocks();
    const collections = await mongoose.connection.db?.collections();
    if (collections) {
      await Promise.all(collections.map((c) => c.deleteMany({})));
    }
  });

  async function seedOrgAndDispute(suffix = 'a') {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({
        orgName: `Org ${suffix}`,
        name: `Admin ${suffix}`,
        email: `admin-${suffix}@proofchain.io`,
        password: 'Password123!',
      });
    const token = reg.body.data.token as string;
    const orgId = reg.body.data.organization.id as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: `Supplier ${suffix}`,
        email: `supplier-${suffix}@vendor.io`,
        contact: { person: 'Contact', phone: '555-0100' },
      });
    const supplierId = supRes.body.data._id as string;

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        poNumber: `PO-${suffix.toUpperCase()}-100`,
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-01', name: 'Widget', orderedQty: 500, unitPrice: 200000 }],
      });
    const poId = poRes.body.data._id as string;

    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${token}`)
      .send({ poId });
    const shipmentId = draftRes.body.data.shipment._id as string;

    const evRes = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', shipmentId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG, { filename: 'pallet.jpg', contentType: 'image/jpeg' });
    const evidenceId = evRes.body.data._id as string;

    const sigBuf = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId,
        role: 'receiver',
        signerName: `Receiver ${suffix}`,
        imageBase64: `data:image/png;base64,${sigBuf.toString('base64')}`,
      });
    await request(app)
      .post('/api/v1/evidence/signatures/refuse')
      .set('Authorization', `Bearer ${token}`)
      .send({ shipmentId, status: 'absent', reason: 'Driver departed early' });

    const submitRes = await request(app)
      .post(`/api/v1/shipments/${shipmentId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: `DN-${suffix}-1`,
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-01', receivedQty: 460, damagedQty: 0 }],
      });
    const disputeId = submitRes.body.data.dispute._id as string;

    return { token, orgId, supplierId, poId, shipmentId, evidenceId, disputeId };
  }

  // 0.1 Scoped Integrity Acknowledgement
  it('0.1: acknowledges integrity failure scoped to exact (chainId, brokenAtIndex, observedHeadHash) and allows pack/resolve', async () => {
    const s = await seedOrgAndDispute('ack1');
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperA': true } },
    );

    const ackRes = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/integrity/acknowledge`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ reason: 'Investigated exact seq 0 mismatch' });
    expect([200, 201]).toContain(ackRes.status);
    expect(ackRes.body.data.acknowledged).toBe(true);

    const packRes = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ variant: 'internal' });
    expect(packRes.status).toBe(202);
  });

  it('0.1: a different failure (different brokenAtIndex or altered observedHeadHash) on the same PO blocks high-trust actions again', async () => {
    const s = await seedOrgAndDispute('ack2');
    const org = await Organization.findById(s.orgId).lean();
    const admin = await mongoose.connection.db!.collection('users').findOne({ orgId: org!._id });
    const adminId = admin!._id.toString();

    // Tamper seq 0 -> Admin acknowledges (poId, brokenAtIndex: 0, headHash H1)
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamper1': true } },
    );
    await acknowledgePoIntegrityFailure({
      orgId: s.orgId,
      poId: s.poId,
      actorId: adminId,
      actorRole: 'Admin',
      reason: 'Acknowledged initial failure at seq 0',
    });
    const status1 = await getIntegrityStatusForPO(s.poId, s.orgId);
    expect(status1.acknowledged).toBe(true);

    // Subsequent distinct tamper mutates the head hash (e.g. forged/altered tail event or head)
    await PurchaseOrder.updateOne({ _id: s.poId }, { $set: { 'ledgerHead.hash': 'd'.repeat(64) } });
    const status2 = await getIntegrityStatusForPO(s.poId, s.orgId);
    expect(status2.valid).toBe(false);
    expect(status2.acknowledged).toBe(false);

    // Packing now fails with 409 INTEGRITY_GATE_BLOCKED
    const packBlocked = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ variant: 'internal' });
    expect(packBlocked.status).toBe(409);
    expect(packBlocked.body.error?.code).toBe('INTEGRITY_GATE_BLOCKED');
  });

  // 0.2 security_events append-only hash-linking
  it('0.2: security_events maintains contiguous seq, prevHash, and valid SHA-256 hash links', async () => {
    const s = await seedOrgAndDispute('sec1');
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperSec': true } },
    );
    await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ variant: 'internal' });
    await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/integrity/acknowledge`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ reason: 'Checking security_events hash chain' });

    const chainCheck = await verifySecurityEventsChain(s.orgId);
    expect(chainCheck.valid).toBe(true);
    expect(chainCheck.totalEvents).toBeGreaterThanOrEqual(2);
  });

  it('0.2: rejects updateOne and deleteMany operations through SecurityEvent Mongoose guards', async () => {
    await expect(
      SecurityEvent.updateOne({}, { $set: { reason: 'mutated' } }).exec(),
    ).rejects.toThrow(/append-only/i);
    await expect(SecurityEvent.deleteMany({}).exec()).rejects.toThrow(/append-only/i);
  });

  it('0.2: detects raw collection tampering on security_events at exact brokenAtIndex via verifySecurityEventsChain', async () => {
    const s = await seedOrgAndDispute('sec2');
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperSec2': true } },
    );
    await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/integrity/acknowledge`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ reason: 'Recorded ack for tamper check' });

    await SecurityEvent.collection.updateOne(
      { orgId: new mongoose.Types.ObjectId(s.orgId), seq: 0 },
      { $set: { reason: 'raw-tampered-reason' } },
    );

    const check = await verifySecurityEventsChain(s.orgId);
    expect(check.valid).toBe(false);
    expect(check.brokenAtIndex).toBe(0);
  });

  // 0.3 Evidence Pack queue, caps & timeout
  it('0.3: processes pending Evidence Pack generations strictly one at a time via claimed-job worker lock', async () => {
    const s1 = await seedOrgAndDispute('q1');
    const reg2Sup = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${s1.token}`)
      .send({
        poNumber: 'PO-Q1-200',
        supplierId: s1.supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-01', name: 'Widget', orderedQty: 100, unitPrice: 10000 }],
      });
    const po2Id = reg2Sup.body.data._id as string;

    const job1 = await createEvidencePackJob({
      orgId: s1.orgId,
      poId: s1.poId,
      userId: 'system',
      variant: 'internal',
      autoStart: false,
    });
    const job2 = await createEvidencePackJob({
      orgId: s1.orgId,
      poId: po2Id,
      userId: 'system',
      variant: 'internal',
      autoStart: false,
    });

    // Force deterministic delay inside worker to verify mutual exclusion via queue processing
    const res = await processPendingEvidencePackQueue({ maxJobs: 5, testDelayMs: 40 });
    expect(res.processed).toBe(2);
    const p1 = await EvidencePack.findOne({ packId: job1.packId }).lean();
    const p2 = await EvidencePack.findOne({ packId: job2.packId }).lean();
    expect(p1?.status).toBe('ready');
    expect(p2?.status).toBe('ready');
  });

  it('0.3: fails Evidence Pack clearly when photo count exceeds configured maxPhotos cap', async () => {
    const s = await seedOrgAndDispute('qcap1');
    const job = await createEvidencePackJob({
      orgId: s.orgId,
      poId: s.poId,
      userId: 'system',
      variant: 'internal',
      autoStart: false,
    });
    // Pack has 1 photo; test cap of 0 photos
    const failed = await generateEvidencePackPdf(job.packId, { maxPhotos: 0 });
    expect(failed.status).toBe('failed');
    expect(failed.errorMessage).toMatch(/photo cap exceeded/i);
  });

  it('0.3: fails Evidence Pack clearly when cumulative photo size exceeds configured maxImageBytes cap', async () => {
    const s = await seedOrgAndDispute('qcap2');
    const job = await createEvidencePackJob({
      orgId: s.orgId,
      poId: s.poId,
      userId: 'system',
      variant: 'internal',
      autoStart: false,
    });
    const failed = await generateEvidencePackPdf(job.packId, { maxImageBytes: 10 });
    expect(failed.status).toBe('failed');
    expect(failed.errorMessage).toMatch(/cumulative photo size exceeds cap/i);
  });

  it('0.3: aborts generation cleanly on per-pack timeout with status=failed and descriptive errorMessage', async () => {
    const s = await seedOrgAndDispute('qtime');
    const job = await createEvidencePackJob({
      orgId: s.orgId,
      poId: s.poId,
      userId: 'system',
      variant: 'internal',
      autoStart: false,
    });
    const timedOut = await generateEvidencePackPdf(job.packId, {
      timeoutMs: 25,
      testDelayMs: 180,
    });
    expect(timedOut.status).toBe('failed');
    expect(timedOut.errorMessage).toMatch(/timed out after 25ms/i);
  });

  // 0.4 CSV numeric typing vs formula escaping
  it('0.4: writes numeric CSV columns as unprefixed numbers including negative amounts', async () => {
    const s = await seedOrgAndDispute('csv1');
    await Dispute.updateOne({ _id: s.disputeId }, { $set: { financialImpact: -12050 } });
    const csvBuf = await generateDiscrepancyReportCsv({ orgId: s.orgId });
    const csv = csvBuf.toString('utf8');
    expect(csv).toContain(',-120.5,');
    expect(csv).not.toContain("'-120.5");
  });

  it('0.4: prefixes formula-injection characters (=cmd) on CSV text cells while preserving numeric columns', async () => {
    const s = await seedOrgAndDispute('csv2');
    await Dispute.updateOne({ _id: s.disputeId }, { $set: { reason: '=cmd|"/C calc"!A0' } });
    const csvBuf = await generateDiscrepancyReportCsv({ orgId: s.orgId });
    const csv = csvBuf.toString('utf8');
    expect(csv).toContain('\'=cmd|""/C calc""!A0');
    expect(csv).toContain(',80000,');
  });

  // 0.5 PII erasure for evidence files
  it('0.5: eraseEvidenceFile replaces stored file with tombstone, clears PII, and logs EVIDENCE_ERASED without PII', async () => {
    const s = await seedOrgAndDispute('erase1');
    await Evidence.updateOne(
      { _id: s.evidenceId },
      { $set: { 'exif.gps': { lat: 19.076, lng: 72.8777 }, 'exif.device': 'SecretPhone-9' } },
    );

    const eraseRes = await request(app)
      .post(`/api/v1/evidence/${s.evidenceId}/erase`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ reason: 'GDPR Article 17 media erasure request' });
    expect(eraseRes.status).toBe(200);
    expect(eraseRes.body.data.status).toBe('erased');

    const ev = await Evidence.findById(s.evidenceId).lean();
    expect(ev?.erasedAt).toBeTruthy();
    expect(ev?.filename).toBe('erased-evidence.tombstone');
    expect(ev?.exif?.gps).toBeUndefined();
    expect(ev?.exif?.device).toBeUndefined();

    const fileOnDisk = fs.readFileSync(`${getUploadsRoot()}/${ev!.storageKey!}`, 'utf8');
    expect(JSON.parse(fileOnDisk).status).toBe('erased');

    const evt = await Event.findOne({ chainId: s.poId, type: 'EVIDENCE_ERASED' }).lean();
    expect(evt).toBeTruthy();
    expect(JSON.stringify(evt?.payload)).not.toContain('SecretPhone-9');
    expect(JSON.stringify(evt?.payload)).not.toContain('GDPR Article 17');
  });

  it('0.5: ledger verification and file access report erased evidence distinctly from tampered chains', async () => {
    const s = await seedOrgAndDispute('erase2');
    await request(app)
      .post(`/api/v1/evidence/${s.evidenceId}/erase`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ reason: 'Erasure check' });

    const verify = await verifyChain(s.poId);
    expect(verify.valid).toBe(true);
    expect(verify.verificationStatus).toBe('erased');
    expect(verify.erasedEvidenceCount).toBe(1);
    expect(verify.erasedEvidenceIds).toContain(s.evidenceId);

    const fileRes = await request(app)
      .get(`/api/v1/evidence/${s.evidenceId}/file`)
      .set('Authorization', `Bearer ${s.token}`);
    expect(fileRes.status).toBe(410);
    expect(fileRes.body.error?.code).toBe('EVIDENCE_ERASED');
  });

  // 0.6 & Amendment 12: Batched resumable integrity sweep (500 POs + timeout cursor advance)
  it('0.6: sweeps 500 POs across multiple resumable batches under fenced lock honoring per-run cap', async () => {
    const s = await seedOrgAndDispute('sweep500');
    const orgObjId = new mongoose.Types.ObjectId(s.orgId);
    const supObjId = new mongoose.Types.ObjectId(s.supplierId);

    // Seed 499 additional Open POs (500 total) cleanly with bulk insert
    const creatorId = new mongoose.Types.ObjectId();
    const bulkPos = Array.from({ length: 499 }, (_, idx) => ({
      orgId: orgObjId,
      supplierId: supObjId,
      createdBy: creatorId,
      poNumber: `PO-SWEEP-${String(idx).padStart(4, '0')}`,
      expectedDeliveryDate: new Date(Date.now() + 86_400_000),
      status: 'Open',
      totalValue: 10000,
      lineItems: [{ sku: 'SKU-S', name: 'Batch Item', orderedQty: 10, unitPrice: 1000 }],
    }));
    await PurchaseOrder.insertMany(bulkPos);

    let totalChecked = 0;
    let runs = 0;
    while (runs < 10) {
      const tick = await runSchedulerTick({
        owner: `sweep-worker-${runs}`,
        maxIntegrityPosPerRun: 120,
      });
      totalChecked += tick.integrityPosChecked;
      runs += 1;
      const pendingSweep = await ScheduledJob.findOne({
        orgId: orgObjId,
        jobType: 'integrity_sweep',
      }).lean();
      if (pendingSweep?.status === 'done') break;
    }

    expect(totalChecked).toBe(500);
    expect(runs).toBe(5); // 120 * 4 + 20 = 500 across 5 batches
    const completedSweep = await ScheduledJob.findOne({
      orgId: orgObjId,
      jobType: 'integrity_sweep',
    }).lean();
    expect(completedSweep?.status).toBe('done');
  }, 25_000);

  it('0.6 + Amendment 12: advances sweep cursor past a PO that times out and records INTEGRITY_SWEEP_TIMEOUT in security_events', async () => {
    const s = await seedOrgAndDispute('sweeptime');
    const orgObjId = new mongoose.Types.ObjectId(s.orgId);
    const supObjId = new mongoose.Types.ObjectId(s.supplierId);
    const creatorId = new mongoose.Types.ObjectId();
    const po2 = await PurchaseOrder.create({
      orgId: orgObjId,
      supplierId: supObjId,
      createdBy: creatorId,
      poNumber: 'PO-SLOW-TIMEOUT',
      expectedDeliveryDate: new Date(Date.now() + 86_400_000),
      status: 'Open',
      totalValue: 5000,
      lineItems: [{ sku: 'SKU-1', name: 'Slow PO', orderedQty: 5, unitPrice: 1000 }],
    });
    const po3 = await PurchaseOrder.create({
      orgId: orgObjId,
      supplierId: supObjId,
      createdBy: creatorId,
      poNumber: 'PO-AFTER-TIMEOUT',
      expectedDeliveryDate: new Date(Date.now() + 86_400_000),
      status: 'Open',
      totalValue: 5000,
      lineItems: [{ sku: 'SKU-2', name: 'Post Timeout PO', orderedQty: 5, unitPrice: 1000 }],
    });

    const verifiedIds: string[] = [];
    const tick = await runSchedulerTick({
      owner: 'timeout-worker',
      maxIntegrityPosPerRun: 10,
      perPoTimeoutMs: 25,
      verifyPoFn: async (poId) => {
        verifiedIds.push(poId.toString());
        if (poId.toString() === po2._id.toString()) {
          await new Promise((r) => setTimeout(r, 120));
        }
        return verifyChain(poId);
      },
    });

    expect(tick.integrityTimeoutsCount).toBe(1);
    expect(verifiedIds).toContain(po2._id.toString());
    expect(verifiedIds).toContain(po3._id.toString());

    const timeoutEvt = await SecurityEvent.findOne({
      orgId: orgObjId,
      poId: po2._id,
      eventType: 'INTEGRITY_SWEEP_TIMEOUT',
    }).lean();
    expect(timeoutEvt).toBeTruthy();
    expect(timeoutEvt?.reason).toMatch(/timed out/i);
  });

  it('0.6: POST /internal/tick drives resumable integrity sweep batch without relying on in-process intervals', async () => {
    process.env.INTERNAL_TICK_SECRET = 'checkpoint0-internal-tick-secret-32chars';
    const s = await seedOrgAndDispute('httptick');

    const res = await request(app)
      .post('/api/v1/internal/tick')
      .set('x-internal-secret', 'checkpoint0-internal-tick-secret-32chars');
    expect(res.status).toBe(200);
    expect(res.body.data.acquiredLock).toBe(true);
    expect(res.body.data.integritySweepsRun).toBe(1);
    expect(res.body.data.integrityPosChecked).toBeGreaterThanOrEqual(1);
    expect(s.poId).toBeTruthy();
  });

  // 0.8 & Amendment 11: Production boot guards (one named test per guard)
  it('0.8: passes when ENFORCE_PROD_GUARDS=false even without production cloud/SMTP secrets', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.enforceProdGuards = false;
    cfg.cloudinaryCloudName = '';
    cfg.smtpHost = '';
    cfg.anchorSigningKey = '';
    expect(() => assertProductionBootGuards(cfg)).not.toThrow();
  });

  it('0.8: passes in production with ENFORCE_PROD_GUARDS=true when all guards, Ed25519 key, and distinct symmetric secrets are valid', () => {
    expect(() => assertProductionBootGuards(buildValidProdGuardConfig())).not.toThrow();
  });

  it('0.8: refuses production boot when storage is local (Cloudinary missing)', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.cloudinaryCloudName = '';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/local upload fallback is disallowed/i);
  });

  it('0.8: refuses production boot when SMTP is not configured', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.smtpHost = '';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/SMTP_HOST/i);
  });

  it('0.8: refuses production boot when DEMO_MODE is true', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.demoMode = true;
    expect(() => assertProductionBootGuards(cfg)).toThrow(/DEMO_MODE/i);
  });

  it('0.8: refuses production boot when LEDGER_SECRET is missing or shorter than 32 bytes', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.ledgerSecret = 'too-short';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/LEDGER_SECRET.*32 bytes/i);
  });

  it('0.8: refuses production boot when MAIL_OUTBOX_KEY is missing or not 32 bytes', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.mailOutboxKey = 'short-key';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/MAIL_OUTBOX_KEY.*32 bytes/i);
  });

  it('0.8: refuses production boot when JWT_SECRET is missing or shorter than 32 bytes', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.jwtSecret = 'short-jwt';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/JWT_SECRET.*32 bytes/i);
  });

  it('0.8: refuses production boot when MAGIC_LINK_SECRET is missing or shorter than 32 bytes', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.magicLinkSecret = 'short-ml';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/MAGIC_LINK_SECRET.*32 bytes/i);
  });

  it('0.8: refuses production boot when INTERNAL_TICK_SECRET is missing or shorter than 32 bytes', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.internalTickSecret = '';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/INTERNAL_TICK_SECRET.*32 bytes/i);
  });

  it('0.8: refuses production boot when two symmetric secrets reuse the same key material', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.jwtSecret = cfg.ledgerSecret;
    expect(() => assertProductionBootGuards(cfg)).toThrow(/must be distinct symmetric secrets/i);
  });

  it('0.8 + Amendment 11: refuses production boot when ANCHOR_SIGNING_KEY is missing or not an Ed25519 key', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.anchorSigningKey = 'not-an-ed25519-key';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/Ed25519/i);

    const { privateKey: rsaKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const cfgRsa = buildValidProdGuardConfig();
    cfgRsa.anchorSigningKey = rsaKey;
    expect(() => assertProductionBootGuards(cfgRsa)).toThrow(/Ed25519/i);
  });

  it('0.8 + Amendment 11: refuses production boot when ANCHOR_KEY_ID is blank', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.anchorKeyId = '   ';
    expect(() => assertProductionBootGuards(cfg)).toThrow(/ANCHOR_KEY_ID/i);
  });

  it('0.8: refuses production boot when CORS CLIENT_URL is missing, wildcard (*), or localhost/non-HTTPS', () => {
    const cfgWild = buildValidProdGuardConfig();
    cfgWild.clientUrl = '*';
    expect(() => assertProductionBootGuards(cfgWild)).toThrow(/CORS/i);

    const cfgLocal = buildValidProdGuardConfig();
    cfgLocal.clientUrl = 'http://localhost:5173';
    expect(() => assertProductionBootGuards(cfgLocal)).toThrow(/CLIENT_URL/i);
  });

  it('0.8: refuses production boot when cookies are not marked Secure', () => {
    const cfg = buildValidProdGuardConfig();
    cfg.cookieSecure = false;
    expect(() => assertProductionBootGuards(cfg)).toThrow(/Secure/i);
  });

  // 0.9 Ledger key rotation
  it('0.9: verifies a multi-key ledger chain containing events signed under both v1 and rotated v2 secrets', async () => {
    const poId = new mongoose.Types.ObjectId();
    const orgId = new mongoose.Types.ObjectId();
    const supId = new mongoose.Types.ObjectId();
    await PurchaseOrder.create({
      _id: poId,
      orgId,
      supplierId: supId,
      createdBy: new mongoose.Types.ObjectId(),
      poNumber: 'PO-ROTATE-1',
      expectedDeliveryDate: new Date(),
      status: 'Open',
      totalValue: 1000,
      lineItems: [{ sku: 'SKU-R', name: 'Rotated Item', orderedQty: 1, unitPrice: 1000 }],
    });

    const v1Secret = 'v1-ledger-secret-material-32chars!';
    const v2Secret = 'v2-ledger-secret-material-32chars!';

    setTestLedgerKeyringOverrides(
      { v1: v1Secret, v2: v2Secret },
      { keyId: 'v1', secret: v1Secret },
    );
    await appendEvent({
      orgId,
      chainId: poId,
      type: 'PO_CREATED',
      actor: 'user-1',
      payload: { step: 1 },
    });

    setTestLedgerKeyringOverrides(
      { v1: v1Secret, v2: v2Secret },
      { keyId: 'v2', secret: v2Secret },
    );
    const evt2 = await appendEvent({
      orgId,
      chainId: poId,
      type: 'COMMENT_ADDED',
      actor: 'user-1',
      payload: { step: 2, visibility: 'internal' },
    });
    expect(evt2.keyId).toBe('v2');

    const verify = await verifyChain(poId);
    expect(verify.valid).toBe(true);
    expect(verify.totalEvents).toBe(2);
  });

  it('0.9: fails chain verification explicitly if a required historical keyId secret is missing from keyring', async () => {
    const poId = new mongoose.Types.ObjectId();
    const orgId = new mongoose.Types.ObjectId();
    const supId = new mongoose.Types.ObjectId();
    await PurchaseOrder.create({
      _id: poId,
      orgId,
      supplierId: supId,
      createdBy: new mongoose.Types.ObjectId(),
      poNumber: 'PO-ROTATE-MISSING',
      expectedDeliveryDate: new Date(),
      status: 'Open',
      totalValue: 1000,
      lineItems: [{ sku: 'SKU-R', name: 'Rotated Item', orderedQty: 1, unitPrice: 1000 }],
    });

    const v1Secret = 'v1-ledger-secret-material-32chars!';
    setTestLedgerKeyringOverrides({ v1: v1Secret }, { keyId: 'v1', secret: v1Secret });
    await appendEvent({
      orgId,
      chainId: poId,
      type: 'PO_CREATED',
      actor: 'user-1',
      payload: { step: 1 },
    });

    // Drop v1 from keyring
    setTestLedgerKeyringOverrides({ v2: 'v2-only-secret-material-32chars!!' }, null);
    const verify = await verifyChain(poId);
    expect(verify.valid).toBe(false);
    expect(verify.brokenAtIndex).toBe(0);
    expect(verify.reason).toMatch(/Unknown ledger keyId "v1"/i);
  });

  // 0.10 Automated Security Sweeps
  it('0.10a: rejects NoSQL $ operator injection ($ne, $gt, $where) in request body, query, and params', async () => {
    const s = await seedOrgAndDispute('nosql');

    const bodyInj = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: { $ne: null }, password: { $gt: '' } });
    expect(bodyInj.status).toBe(400);

    const queryInj = await request(app)
      .get('/api/v1/purchase-orders?status[$ne]=Closed')
      .set('Authorization', `Bearer ${s.token}`);
    expect(queryInj.status).toBe(400);

    const nestedInj = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/comments`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({ body: 'hello', $where: '1==1' });
    expect(nestedInj.status).toBe(400);
  });

  it('0.10b: cross-organization IDOR sweep returns 403 or 404 across all :id resource routes for another org token', async () => {
    const orgA = await seedOrgAndDispute('idora');
    const orgB = await seedOrgAndDispute('idorb');

    const packJob = await createEvidencePackJob({
      orgId: orgA.orgId,
      poId: orgA.poId,
      userId: 'system',
      variant: 'internal',
    });

    const routes = collectRegisteredRoutes(app);
    const idParamRoutes = routes.filter(
      (r) =>
        r.path.includes(':') &&
        !r.path.startsWith('/api/v1/verify/') &&
        !r.path.startsWith('/api/v1/supplier/') &&
        !r.path.startsWith('/api/v1/demo/') &&
        !r.path.startsWith('/api/v1/internal/'),
    );

    expect(idParamRoutes.length).toBeGreaterThanOrEqual(15);

    for (const r of idParamRoutes) {
      let targetPath = r.path;
      if (targetPath.startsWith('/api/v1/purchase-orders/')) {
        targetPath = targetPath.replace(':id', orgA.poId).replace(':packId', packJob.packId);
      } else if (targetPath.startsWith('/api/v1/shipments/')) {
        targetPath = targetPath.replace(':id', orgA.shipmentId);
      } else if (targetPath.startsWith('/api/v1/evidence/')) {
        targetPath = targetPath
          .replace(':shipmentId', orgA.shipmentId)
          .replace(':id', orgA.evidenceId);
      } else if (targetPath.startsWith('/api/v1/disputes/')) {
        targetPath = targetPath
          .replace(':id', orgA.disputeId)
          .replace(':noteId', new mongoose.Types.ObjectId().toString());
      } else if (targetPath.startsWith('/api/v1/suppliers/')) {
        targetPath = targetPath.replace(':id', orgA.supplierId);
      } else {
        targetPath = targetPath.replace(/:[^/]+/g, orgA.poId);
      }

      const methodFn = r.method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete' | 'put';
      const res = await request(app)
        [methodFn](targetPath)
        .set('Authorization', `Bearer ${orgB.token}`)
        .send({ reason: 'cross-org probe' });

      if (![400, 403, 404].includes(res.status)) {
        throw new Error(
          `Cross-org IDOR failure on ${r.method} ${targetPath}: got HTTP ${res.status}`,
        );
      }
      expect([400, 403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(`PO-IDORA-100`);
      expect(JSON.stringify(res.body)).not.toContain(`Supplier idora`);
    }
  });

  it('0.10c-auth: registration rejects mass-assignment role and orgId overrides', async () => {
    const existingOrg = await Organization.create({ name: 'Victim Org', slug: 'victim-org' });
    const res = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Clean New Org',
      name: 'Mallory',
      email: 'mallory@attacker.io',
      password: 'Password123!',
      role: 'Warehouse',
      orgId: existingOrg._id.toString(),
    });
    expect(res.status).toBe(400);
  });

  it('0.10c-domain: PO and dispute endpoints ignore or reject mass-assignment privileged fields (status, version, ledgerHead, isDemo)', async () => {
    const s = await seedOrgAndDispute('mass');
    const poCreate = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${s.token}`)
      .send({
        poNumber: 'PO-MASS-1',
        supplierId: s.supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-M', name: 'Item', orderedQty: 10, unitPrice: 1000 }],
        isDemo: true,
        ledgerHead: { seq: 99, hash: 'a'.repeat(64) },
      });

    expect(poCreate.status).toBe(201);
    const createdPo = await PurchaseOrder.findById(poCreate.body.data._id).lean();
    expect(createdPo?.status).toBe('Open');
    expect(createdPo?.isDemo).toBe(false);
    expect(createdPo?.ledgerHead?.seq).toBe(0);

    // Explicitly passing a privileged/terminal status is rejected by createPOSchema
    const poBadStatus = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${s.token}`)
      .send({
        poNumber: 'PO-MASS-2',
        supplierId: s.supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-M', name: 'Item', orderedQty: 10, unitPrice: 1000 }],
        status: 'Closed',
      });
    expect(poBadStatus.status).toBe(400);

    const beforeDispute = await Dispute.findById(s.disputeId).lean();
    await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/comments`)
      .set('Authorization', `Bearer ${s.token}`)
      .send({
        body: 'Valid comment',
        visibility: 'internal',
        status: 'Resolved',
        version: 999,
      });
    const afterDispute = await Dispute.findById(s.disputeId).lean();
    expect(afterDispute?.status).toBe(beforeDispute?.status);
    expect(afterDispute?.version).toBe(beforeDispute?.version);
  });
});
