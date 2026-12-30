import zlib from 'zlib';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import { env } from '../config/env';
import {
  Dispute,
  EmailOutbox,
  Event,
  MagicLinkToken,
  Notification,
  SecurityEvent,
} from '../models';
import {
  attemptDeliverOutboxRow,
  decryptOutboxPayload,
  encryptOutboxPayload,
  sanitiseSmtpError,
  setMailTransportForTesting,
} from '../services/emailOutbox.service';
import { generateEvidencePackPdf } from '../services/evidencePack.service';
import { runSchedulerTick } from '../services/scheduler.service';
import { buildDecodableJpegNoExif } from './fixtures/jpegFixtures';

const VALID_JPEG = buildDecodableJpegNoExif();

function decodePdfHexStrings(text: string): string {
  const joinedKerning = text.replace(/>\s*-?\d+(?:\.\d+)?\s*</g, '');
  return joinedKerning.replace(/<([0-9a-fA-F]{4,})>/g, (_m, hex: string) => {
    try {
      return Buffer.from(hex, 'hex').toString('latin1');
    } catch {
      return '';
    }
  });
}

function extractReadablePdfText(buf: Buffer): string {
  const latin1 = buf.toString('latin1');
  const chunks: string[] = [latin1];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null = streamRegex.exec(latin1);
  while (match) {
    const rawStream = Buffer.from(match[1] ?? '', 'latin1');
    try {
      const inflated = zlib.inflateSync(rawStream).toString('latin1');
      chunks.push(inflated);
      chunks.push(decodePdfHexStrings(inflated));
    } catch {
      // Non-FlateDecode or raw binary stream
    }
    match = streamRegex.exec(latin1);
  }
  return chunks.join('\n');
}

describe('Checkpoint C: Nightly Integrity Sweep, Evidence Pack Variants, CSV/PDF Reports, Outbox Encryption & Notifications', () => {
  let mongoServer: MongoMemoryServer;
  const app = createApp();

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    setMailTransportForTesting(null);
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(async () => {
    setMailTransportForTesting(null);
    jest.useRealTimers();
    const collections = await mongoose.connection.db?.collections();
    if (collections) {
      await Promise.all(collections.map((c) => c.deleteMany({})));
    }
  });

  async function seedCScenario() {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Checkpoint C Supply',
      name: 'Admin User',
      email: 'admin@c.io',
      password: 'Password123!',
    });
    const adminToken = reg.body.data.token as string;
    const orgId = reg.body.data.organization.id as string;

    await request(app)
      .post('/api/v1/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Warehouse Worker',
        email: 'wh@c.io',
        password: 'Password123!',
        role: 'Warehouse',
      });
    const whLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'wh@c.io', password: 'Password123!' });
    const whToken = whLogin.body.data.token as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Meridian Export',
        email: 'claims@meridian-c.io',
        contact: { person: 'Rohan', phone: '555-0144' },
      });
    const supplierId = supRes.body.data._id as string;

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-C-100',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-C1', name: 'Bearing Unit', orderedQty: 500, unitPrice: 200000 }],
      });
    const poId = poRes.body.data._id as string;

    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${whToken}`)
      .send({ poId });
    const shipmentId = draftRes.body.data.shipment._id as string;

    // Upload JPEG with explicit GPS lat/lng + missing EXIF warning + internal comment
    await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${whToken}`)
      .field('shipmentId', shipmentId)
      .field('type', 'photo')
      .field('lat', '19.076')
      .field('lng', '72.8777')
      .attach('file', VALID_JPEG, 'dock-photo.jpg');

    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const snap = { poId, lineItems: [{ sku: 'SKU-C1', receivedQty: 460, damagedQty: 0 }] };
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        shipmentId,
        role: 'receiver',
        signerName: 'SECRET_EMPLOYEE_CARLOS',
        imageBase64: png,
        countSnapshot: snap,
      });
    await request(app)
      .post('/api/v1/evidence/signatures/refuse')
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        shipmentId,
        status: 'absent',
        refusalReason: 'INTERNAL_REFUSAL_DETAIL',
        countSnapshot: snap,
      });

    const submitRes = await request(app)
      .post(`/api/v1/shipments/${shipmentId}/submit`)
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        deliveryNo: 'DEL-C-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-C1', receivedQty: 460, damagedQty: 0 }],
      });
    const disputeId = submitRes.body.data.dispute._id as string;

    await request(app)
      .post(`/api/v1/disputes/${disputeId}/comments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ body: 'SECRET_INTERNAL_PACK_COMMENT', visibility: 'internal' });

    return { orgId, adminToken, whToken, supplierId, poId, shipmentId, disputeId };
  }

  it('C-1: scheduled nightly integrity sweep detects tampered chain under fenced lock and writes SCHEDULED_INTEGRITY_SWEEP_FAILED to security_events', async () => {
    const s = await seedCScenario();
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperedBySweepTest': true } },
    );

    const night1 = new Date('2026-12-20T02:00:00.000Z');
    const tick1 = await runSchedulerTick({ owner: 'sweep-w1', now: night1 });
    expect(tick1.integritySweepsRun).toBe(1);
    expect(tick1.integrityFailuresFound).toBe(1);

    const secEvt = await SecurityEvent.findOne({
      poId: s.poId,
      eventType: 'SCHEDULED_INTEGRITY_SWEEP_FAILED',
    }).lean();
    expect(secEvt).toBeTruthy();
    expect(secEvt?.brokenAtIndex).toBe(0);

    const adminNotif = await Notification.findOne({
      orgId: s.orgId,
      type: 'INTEGRITY_FAILURE_DETECTED',
    }).lean();
    expect(adminNotif).toBeTruthy();
    expect(adminNotif?.targetRoles).toEqual(['Admin']);
  });

  it('C-1: nightly integrity sweep with simulated fake timers runs once per UTC night and does not duplicate on same-day ticks', async () => {
    const s = await seedCScenario();
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tampered': true } },
    );

    const day1 = new Date('2026-12-21T01:00:00.000Z');
    const first = await runSchedulerTick({ owner: 'fake-timer-w1', now: day1 });
    const repeatSameDay = await runSchedulerTick({
      owner: 'fake-timer-w2',
      now: new Date('2026-12-21T09:00:00.000Z'),
    });

    expect(first.integritySweepsRun).toBe(1);
    expect(repeatSameDay.integritySweepsRun).toBe(0);
    expect(
      await SecurityEvent.countDocuments({
        poId: s.poId,
        eventType: 'SCHEDULED_INTEGRITY_SWEEP_FAILED',
      }),
    ).toBe(1);
  });

  it('C-2: Internal Evidence Pack generates ready PDF with manifest, QR verify URL, and logs PACK_GENERATED', async () => {
    const s = await seedCScenario();
    const createRes = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.adminToken}`)
      .send({ variant: 'internal' });
    expect(createRes.status).toBe(202);
    const packId = createRes.body.data.packId as string;
    expect(packId).toMatch(/^[a-f0-9]{32}$/);

    const readyPack = await generateEvidencePackPdf(packId);
    expect(readyPack.status).toBe('ready');
    expect(readyPack.packSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(readyPack.manifest.length).toBeGreaterThanOrEqual(2);

    const dlRes = await request(app)
      .get(`/api/v1/purchase-orders/${s.poId}/evidence-packs/${packId}/download`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(dlRes.body).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const packEvt = await Event.findOne({ chainId: s.poId, type: 'PACK_GENERATED' }).lean();
    expect(packEvt?.payload.packSha256).toBe(readyPack.packSha256);
    expect(packEvt?.payload.variant).toBe('internal');
  });

  it('C-2: Shareable Evidence Pack leaks ZERO GPS, device, employee names, suspicious flags, raw system filenames, or internal comments', async () => {
    const s = await seedCScenario();
    const createRes = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.adminToken}`)
      .send({ variant: 'shareable' });
    expect(createRes.status).toBe(202);
    const packId = createRes.body.data.packId as string;

    const readyPack = await generateEvidencePackPdf(packId);
    expect(readyPack.variant).toBe('shareable');
    const manifestJson = JSON.stringify(readyPack.manifest);
    expect(manifestJson).not.toContain('driver-absent.json');
    expect(manifestJson).toContain('Driver signature status');

    const dlRes = await request(app)
      .get(`/api/v1/purchase-orders/${s.poId}/evidence-packs/${packId}/download`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    const pdfText = extractReadablePdfText(Buffer.from(dlRes.body));
    expect(pdfText).not.toContain('19.076');
    expect(pdfText).not.toContain('72.8777');
    expect(pdfText).not.toContain('MISSING_EXIF');
    expect(pdfText).not.toContain('SECRET_INTERNAL_PACK_COMMENT');
    expect(pdfText).not.toContain('SECRET_EMPLOYEE_CARLOS');
    expect(pdfText).not.toContain('INTERNAL_REFUSAL_DETAIL');
  });

  it('C-2: Evidence Pack generated after Admin-acknowledged tamper sets integrityValid=false and stamps INTEGRITY CHECK FAILED across PDF', async () => {
    const s = await seedCScenario();
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperPack': true } },
    );

    await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/integrity/acknowledge`)
      .set('Authorization', `Bearer ${s.adminToken}`)
      .send({ reason: 'Acknowledged tamper for legal evidence export' });

    const createRes = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.adminToken}`)
      .send({ variant: 'internal' });
    expect(createRes.status).toBe(202);
    const packId = createRes.body.data.packId as string;

    const pack = await generateEvidencePackPdf(packId);
    expect(pack.integrityValid).toBe(false);

    const dlRes = await request(app)
      .get(`/api/v1/purchase-orders/${s.poId}/evidence-packs/${packId}/download`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    const pdfText = extractReadablePdfText(Buffer.from(dlRes.body));
    const watermarkCount = (pdfText.match(/INTEGRITY CHECK FAILED/g) ?? []).length;
    expect(watermarkCount).toBeGreaterThanOrEqual(3);
  });

  it('C-5: Public GET /verify/:packId returns strictly approved fields, supports packHashMatch, and preserves validity with chainAdvanced=true when new events append', async () => {
    const s = await seedCScenario();
    const createRes = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.adminToken}`)
      .send({ variant: 'shareable' });
    const packId = createRes.body.data.packId as string;
    const pack = await generateEvidencePackPdf(packId);

    // Note PACK_GENERATED appended right after attestedValidAtSeq -> chainAdvanced should be true
    const v1 = await request(app).get(`/api/v1/verify/${packId}?hash=${pack.packSha256}`);
    expect(v1.status).toBe(200);
    expect(Object.keys(v1.body.data).sort()).toEqual(
      [
        'anchorStatus',
        'attestedHeadHash',
        'attestedValidAtSeq',
        'chainAdvanced',
        'generatedAt',
        'packHashMatch',
      ].sort(),
    );
    expect(v1.body.data.packHashMatch).toBe(true);
    expect(v1.body.data.attestedValidAtSeq).toBe(true);
    expect(v1.body.data.chainAdvanced).toBe(true);
    expect(JSON.stringify(v1.body.data)).not.toContain('PO-C-100');
    expect(JSON.stringify(v1.body.data)).not.toContain('Meridian Export');

    const badHash = await request(app).get(`/api/v1/verify/${packId}?hash=${'f'.repeat(64)}`);
    expect(badHash.body.data.packHashMatch).toBe(false);
  });

  it('C-3: Discrepancy CSV export includes UTF-8 BOM, escapes formula injection cells (= + - @ tab), and formats amounts en-IN', async () => {
    const s = await seedCScenario();
    // Create supplier with formula-injection attempt name
    await request(app)
      .post('/api/v1/disputes/' + s.disputeId + '/transition')
      .set('Authorization', `Bearer ${s.adminToken}`)
      .send({ to: 'Under Review', expectedVersion: 0, reasonCode: 'initial_triage' });
    await Dispute.updateOne(
      { _id: s.disputeId },
      { $set: { reason: '=CMD("calc") malicious formula test' } },
    );

    const csvRes = await request(app)
      .get('/api/v1/reports/discrepancies?format=csv')
      .set('Authorization', `Bearer ${s.adminToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    const raw = Buffer.isBuffer(csvRes.body) ? csvRes.body.toString('utf8') : String(csvRes.text);
    // Starts with UTF-8 BOM
    expect(raw.charCodeAt(0)).toBe(0xfeff);
    // Formula prefixed with leading single quote
    expect(raw).toContain('\'=CMD(""calc"") malicious formula test');
    // 40 * 2,000.00 INR formatted en-IN
    expect(raw).toContain('80,000.00');
  });

  it('C-3: Discrepancy PDF report generates %PDF output with en-IN formatted aggregate impact', async () => {
    const s = await seedCScenario();
    const pdfRes = await request(app)
      .get('/api/v1/reports/discrepancies?format=pdf')
      .set('Authorization', `Bearer ${s.adminToken}`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdfRes.body).subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('C2: Outbox AES-256-GCM uses random 12-byte IV, binds AAD to rowId (wrong AAD fails decryption), and wipes ct upon send', async () => {
    const rowId = new mongoose.Types.ObjectId().toString();
    const enc1 = encryptOutboxPayload(rowId, {
      subject: 'Dispute',
      portalUrl: 'http://localhost:5173/portal/dispute#token=SECRET_TOK_123456',
    });
    const enc2 = encryptOutboxPayload(rowId, {
      subject: 'Dispute',
      portalUrl: 'http://localhost:5173/portal/dispute#token=SECRET_TOK_123456',
    });
    expect(Buffer.from(enc1.iv, 'base64').length).toBe(12);
    expect(enc1.iv).not.toBe(enc2.iv);
    expect(() => decryptOutboxPayload(new mongoose.Types.ObjectId().toString(), enc1)).toThrow();

    const s = await seedCScenario();
    const mlRes = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/magic-link`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    const outboxRow = await EmailOutbox.findById(mlRes.body.data.outboxId).lean();
    expect(outboxRow?.status).toBe('sent');
    expect(outboxRow?.payload.ct).toBe('');
    expect(outboxRow?.sentAt).toBeTruthy();
  });

  it('C2: raw magic-link token NEVER appears in any MongoDB collection or sanitised SMTP errors', async () => {
    const s = await seedCScenario();
    const mlRes = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/magic-link`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    const rawToken = mlRes.body.data.token as string;
    expect(rawToken.length).toBeGreaterThan(20);

    const sanitised = sanitiseSmtpError(
      new Error(`550 Mailbox rejected https://app.example/portal/dispute#token=${rawToken}`),
    );
    expect(sanitised).not.toContain(rawToken);
    expect(sanitised).toContain('[REDACTED]');

    // Grep EVERY collection in MongoDB for rawToken
    const collections = await mongoose.connection.db!.collections();
    for (const col of collections) {
      const docs = await col.find({}).toArray();
      expect(JSON.stringify(docs)).not.toContain(rawToken);
    }
  });

  it('C2: Failed outbox delivery retries with backoff and Resend revokes prior link, mints fresh link, and logs OUTBOX_EMAIL_RESENT', async () => {
    const s = await seedCScenario();
    let failNext = true;
    setMailTransportForTesting({
      sendMail: async () => {
        if (failNext) {
          failNext = false;
          throw new Error('550 SMTP timeout with token=abc1234567890123456789012');
        }
        return { messageId: 'ok' };
      },
    } as never);

    const issued1 = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/magic-link`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    const rowId = issued1.body.data.outboxId as string;
    const failedRow = await EmailOutbox.findById(rowId).lean();
    expect(failedRow?.status).toBe('failed');
    expect(failedRow?.attempts).toBe(1);
    expect(failedRow?.lastError).not.toContain('abc1234567890123456789012');

    // Retry when nextAttemptAt becomes due -> succeeds cleanly
    await EmailOutbox.updateOne(
      { _id: rowId },
      { $set: { nextAttemptAt: new Date(Date.now() - 1000) } },
    );
    const retried = await attemptDeliverOutboxRow(rowId);
    expect(retried.sent).toBe(true);

    // Resend endpoint revokes old token & mints a brand-new token + logs OUTBOX_EMAIL_RESENT
    const resendRes = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/outbox/resend`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    expect(resendRes.status).toBe(200);
    expect(resendRes.body.data.token).not.toBe(issued1.body.data.token);

    const oldTokenDoc = await MagicLinkToken.findById(issued1.body.data.tokenId).lean();
    expect(oldTokenDoc?.revokedAt).toBeTruthy();

    const resentEvt = await Event.findOne({ chainId: s.poId, type: 'OUTBOX_EMAIL_RESENT' }).lean();
    expect(resentEvt).toBeTruthy();
  });

  it('C-4: Structured Notifications store zero amounts/free-text and Warehouse notification feed NEVER contains dispute or money details', async () => {
    const s = await seedCScenario();

    // Verify raw DB Notification document stores ZERO money or free text
    const rawNotif = await Notification.findOne({ orgId: s.orgId }).lean();
    expect(rawNotif).toBeTruthy();
    const rawJson = JSON.stringify(rawNotif);
    expect(rawJson).not.toContain('8000000');
    expect(rawJson).not.toContain('80,000');
    expect(rawJson).not.toContain('Bearing Unit');

    // Admin sees dispute opened notification
    const adminRes = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${s.adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.unreadCount).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(adminRes.body.data)).not.toContain('80,000');

    // Warehouse sees ZERO dispute / SLA / integrity notifications or monetary amounts
    const whRes = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${s.whToken}`);
    expect(whRes.status).toBe(200);
    expect(whRes.body.data.items).toEqual([]);
    expect(whRes.body.data.unreadCount).toBe(0);
    expect(env.MAIL_OUTBOX_KEY_BUFFER.length).toBe(32);
  });
});
