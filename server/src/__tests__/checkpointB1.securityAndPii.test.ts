import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import {
  Dispute,
  Event,
  EVENT_TYPES,
  MutableNote,
  Notification,
  Party,
  SecurityEvent,
} from '../models';
import { runSeed } from '../scripts/seed';
import { registerUser } from '../services/auth.service';
import { verifyChain } from '../services/ledger.service';
import { erasePartyPii } from '../services/party.service';
import { summarizeLedgerEvent } from '../services/timeline.service';
import { buildDecodableJpegNoExif } from './fixtures/jpegFixtures';

const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const VALID_JPEG = buildDecodableJpegNoExif();

describe('Patch B.1: Resolution Derivation, Integrity Gating, Supplier Templates, Min Photos, PII Policy & Headers', () => {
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

  async function seedB1Scenario(opts: { blind?: boolean } = {}) {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'B1 Compliance Org',
      name: 'Maya Admin',
      email: 'admin@b1.io',
      password: 'Password123!',
    });
    const adminToken = reg.body.data.token as string;
    const orgId = reg.body.data.organization.id as string;

    await request(app)
      .post('/api/v1/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Sam Manager',
        email: 'manager@b1.io',
        password: 'Password123!',
        role: 'Manager',
      });
    const mgrLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'manager@b1.io', password: 'Password123!' });
    const managerToken = mgrLogin.body.data.token as string;

    await request(app)
      .post('/api/v1/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Carlos Warehouse',
        email: 'wh@b1.io',
        password: 'Password123!',
        role: 'Warehouse',
      });
    const whLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'wh@b1.io', password: 'Password123!' });
    const whToken = whLogin.body.data.token as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Apex Precision',
        email: 'claims@apex-b1.io',
        contact: { person: 'Elena Vance', phone: '555-0199' },
      });
    const supplierId = supRes.body.data._id as string;

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-B1-001',
        supplierId,
        blindReceiving: Boolean(opts.blind),
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-B1-1', name: 'Valve', orderedQty: 500, unitPrice: 200000 }],
      });
    const poId = poRes.body.data._id as string;

    const shipRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-B1-1',
        isFinalDelivery: true,
        lineItems: [
          { sku: 'SKU-B1-1', receivedQty: 460, damagedQty: 0, notes: 'EMP_FREE_TEXT_SECRET' },
        ],
      });
    const disputeId = shipRes.body.data.dispute._id as string;
    const shipmentId = shipRes.body.data.shipment._id as string;

    return { orgId, adminToken, managerToken, whToken, supplierId, poId, shipmentId, disputeId };
  }

  it('B.1 #1: derives supplierAgreed strictly from supplier accept event in ledger and ignores forged client boolean', async () => {
    const s = await seedB1Scenario();
    const res = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/resolve`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({
        type: 'credit_note',
        faultParty: 'supplier',
        amount: 8000000,
        supplierAgreed: true, // client claims supplier agreed, but NO accept event exists in ledger
        closingNote: 'Closed unilaterally',
      });
    expect(res.status).toBe(200);
    expect(res.body.data.resolution.supplierAgreed).toBe(false);
  });

  it('B.1 #1: supports separate managerAttested field requiring reason and emits MANAGER_ATTESTED_SUPPLIER_AGREEMENT', async () => {
    const s = await seedB1Scenario();
    const bad = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/resolve`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({
        type: 'credit_note',
        faultParty: 'supplier',
        amount: 8000000,
        managerAttested: true,
      });
    expect(bad.status).toBe(400);

    const ok = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/resolve`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({
        type: 'credit_note',
        faultParty: 'supplier',
        amount: 8000000,
        managerAttested: true,
        managerAttestationReason: 'Signed vendor credit email confirmation PDF #991',
      });
    expect(ok.status).toBe(200);
    expect(ok.body.data.resolution.supplierAgreed).toBe(false);
    expect(ok.body.data.resolution.managerAttested).toBe(true);

    const attestEvt = await Event.findOne({
      chainId: s.poId,
      type: 'MANAGER_ATTESTED_SUPPLIER_AGREEMENT',
    }).lean();
    expect(attestEvt).toBeTruthy();
    expect((await verifyChain(s.poId)).valid).toBe(true);
  });

  it('B.1 #2: blocks dispute resolve (409 INTEGRITY_GATE_BLOCKED) when verifyChain fails', async () => {
    const s = await seedB1Scenario();
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperedField': 'BAD' } },
    );

    const res = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/resolve`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({ type: 'credit_note', faultParty: 'supplier', amount: 8000000 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INTEGRITY_GATE_BLOCKED');
  });

  it('B.1 #2: blocks Evidence Pack generation (409 INTEGRITY_GATE_BLOCKED) when verifyChain fails', async () => {
    const s = await seedB1Scenario();
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperedField': 'BAD' } },
    );

    const res = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/evidence-pack`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({ variant: 'internal' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INTEGRITY_GATE_BLOCKED');
  });

  it('B.1 #2: forbids Manager from acknowledging integrity failure (403)', async () => {
    const s = await seedB1Scenario();
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperedField': 'BAD' } },
    );

    const mgrAck = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/integrity/acknowledge`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({ reason: 'Manager trying to bypass' });
    expect(mgrAck.status).toBe(403);
  });

  it('B.1 #2: Admin acknowledgement writes to security_events (not Event ledger), notifies Admins, and unblocks resolve & pack', async () => {
    const s = await seedB1Scenario();
    const eventsBefore = await Event.countDocuments({ chainId: s.poId });

    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(s.poId), seq: 0 },
      { $set: { 'payload.tamperedField': 'BAD' } },
    );

    const ackRes = await request(app)
      .post(`/api/v1/purchase-orders/${s.poId}/integrity/acknowledge`)
      .set('Authorization', `Bearer ${s.adminToken}`)
      .send({ reason: 'Confirmed forensic audit ticket SEC-404; clearing operations' });
    expect(ackRes.status).toBe(201);
    expect(ackRes.body.data.acknowledged).toBe(true);

    // Written strictly to security_events, NEVER to the broken Event ledger
    expect(await Event.countDocuments({ chainId: s.poId })).toBe(eventsBefore);
    const secAck = await SecurityEvent.findOne({
      poId: s.poId,
      eventType: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    }).lean();
    expect(secAck).toBeTruthy();

    const adminNotif = await Notification.findOne({
      orgId: s.orgId,
      type: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    }).lean();
    expect(adminNotif).toBeTruthy();

    // Now resolve succeeds
    const resolveRes = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/resolve`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({ type: 'credit_note', faultParty: 'supplier', amount: 8000000 });
    expect(resolveRes.status).toBe(200);
  });

  it('B.1 #5: hides raw system filenames on supplier evidence DTO (Driver signature status instead of driver-absent.json)', async () => {
    const s = await seedB1Scenario();
    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({ poId: s.poId });
    const draftId = draftRes.body.data.shipment._id as string;

    await request(app)
      .post('/api/v1/evidence/signatures/refuse')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        shipmentId: draftId,
        status: 'absent',
        refusalReason: 'INTERNAL_EMP_FREE_TEXT_DRIVER_NOTE',
      });

    await Dispute.updateOne({ _id: s.disputeId }, { $set: { shipmentId: draftId } });
    const linkRes = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/magic-link`)
      .set('Authorization', `Bearer ${s.managerToken}`);
    const sess = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: linkRes.body.data.token });
    const rawCookies = sess.headers['set-cookie'];
    const cookies = (Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : [])
      .map((c) => c.split(';')[0])
      .join('; ');

    const portalRes = await request(app).get('/api/v1/supplier/dispute').set('Cookie', cookies);
    expect(portalRes.status).toBe(200);
    const json = JSON.stringify(portalRes.body.data);
    expect(json).toContain('Driver signature status');
    expect(json).not.toContain('driver-absent.json');
    expect(json).not.toContain('INTERNAL_EMP_FREE_TEXT_DRIVER_NOTE');
  });

  it('B.1 #5: uses per-viewer sequential displayIndex instead of raw ledger seq on supplier timeline & reveals shared notes only when shared', async () => {
    const s = await seedB1Scenario();
    const internalComment = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/comments`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({ body: 'SECRET_INTERNAL_COMMENT_NEVER_SHARED', visibility: 'internal' });
    expect(internalComment.status).toBe(201);
    const noteId = internalComment.body.data.noteId as string;

    const linkRes = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/magic-link`)
      .set('Authorization', `Bearer ${s.managerToken}`);
    const sess = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: linkRes.body.data.token });
    const rawCookies = sess.headers['set-cookie'];
    const cookies = (Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : [])
      .map((c) => c.split(';')[0])
      .join('; ');

    const tl1 = await request(app).get('/api/v1/supplier/dispute/timeline').set('Cookie', cookies);
    expect(JSON.stringify(tl1.body)).not.toContain('SECRET_INTERNAL_COMMENT_NEVER_SHARED');
    const indices = tl1.body.data.items.map((i: { displayIndex: number }) => i.displayIndex);
    expect(indices).toEqual(indices.map((_: number, idx: number) => idx + 1));
    for (const item of tl1.body.data.items) {
      expect(item.seq).toBeUndefined();
    }

    // Explicitly share comment -> logs COMMENT_SHARED and exposes it to supplier
    const shareRes = await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/comments/${noteId}/share`)
      .set('Authorization', `Bearer ${s.managerToken}`);
    expect(shareRes.status).toBe(200);

    const tl2 = await request(app).get('/api/v1/supplier/dispute/timeline').set('Cookie', cookies);
    expect(JSON.stringify(tl2.body)).toContain('SECRET_INTERNAL_COMMENT_NEVER_SHARED');
  });

  it('B.1 #6: summarizeLedgerEvent produces human-readable summary for EVERY EVENT_TYPES entry', () => {
    for (const evtType of EVENT_TYPES) {
      const summary = summarizeLedgerEvent({ type: evtType, payload: {} }, 'Manager');
      expect(summary.length).toBeGreaterThan(3);
      expect(summary).not.toBe(evtType);
    }
  });

  it('B.1 #6: summarizeLedgerEvent hides unknown event types ("Record updated" for Supplier, safe label for staff)', () => {
    const unknown = 'FUTURE_SECRET_INTERNAL_EVENT_X9';
    expect(summarizeLedgerEvent({ type: unknown, payload: {} }, 'Supplier')).toBe('Record updated');
    const staffLabel = summarizeLedgerEvent({ type: unknown, payload: {} }, 'Manager');
    expect(staffLabel).toBe('System event recorded');
    expect(staffLabel).not.toContain(unknown);
  });

  it('B.1 #8: enforces minDeliveryPhotos (default 1) at submit (422) and accepts typed lowPhotoReason logged to ledger', async () => {
    const s = await seedB1Scenario({ blind: false });
    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({ poId: s.poId });
    const draftId = draftRes.body.data.shipment._id as string;
    const snap = { poId: s.poId, lineItems: [{ sku: 'SKU-B1-1', receivedQty: 40, damagedQty: 0 }] };

    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: snap,
      });
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        shipmentId: draftId,
        role: 'driver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: snap,
      });

    // Submit with 0 photos and NO reason -> 422 MIN_DELIVERY_PHOTOS_REASON_REQUIRED
    const blocked = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        deliveryNo: 'DEL-NOPHOTO-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1-1', receivedQty: 40, damagedQty: 0 }],
      });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('MIN_DELIVERY_PHOTOS_REASON_REQUIRED');

    // Submit with lowPhotoReason -> 201 and logs LOW_PHOTO_COUNT_EXPLAINED
    const ok = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        deliveryNo: 'DEL-NOPHOTO-1',
        isFinalDelivery: true,
        lowPhotoReason: 'Dock handheld camera battery dead during night drop',
        lineItems: [{ sku: 'SKU-B1-1', receivedQty: 40, damagedQty: 0 }],
      });
    expect(ok.status).toBe(201);
    const evt = await Event.findOne({ chainId: s.poId, type: 'LOW_PHOTO_COUNT_EXPLAINED' }).lean();
    expect(evt).toBeTruthy();
    expect(JSON.stringify(evt?.payload)).not.toContain('battery dead');
  });

  it('B.1 #8: enforces minDeliveryPhotos identically in blind receiving mode', async () => {
    const s = await seedB1Scenario({ blind: true });
    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({ poId: s.poId });
    const draftId = draftRes.body.data.shipment._id as string;
    const snap = { poId: s.poId, lineItems: [{ sku: 'SKU-B1-1', receivedQty: 40, damagedQty: 0 }] };

    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: snap,
      });
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        shipmentId: draftId,
        role: 'driver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: snap,
      });

    const blocked = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        deliveryNo: 'DEL-BLIND-NP',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1-1', receivedQty: 40, damagedQty: 0 }],
      });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('MIN_DELIVERY_PHOTOS_REASON_REQUIRED');
  });

  it('B.1 #9: PII policy stores zero raw emails, person names, or free text in ledger payloads & erasePartyPii preserves verifyChain validity', async () => {
    const s = await seedB1Scenario();
    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({ poId: s.poId });
    const draftId = draftRes.body.data.shipment._id as string;
    const snap = { poId: s.poId, lineItems: [{ sku: 'SKU-B1-1', receivedQty: 40, damagedQty: 0 }] };

    await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${s.whToken}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG, 'dock.jpg');
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        signerName: 'JaneReceiver PII_NAME',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: snap,
      });
    await request(app)
      .post('/api/v1/evidence/signatures/refuse')
      .set('Authorization', `Bearer ${s.whToken}`)
      .send({
        shipmentId: draftId,
        status: 'refused',
        driverName: 'BobDriver PII_NAME',
        refusalReason: 'SECRET_REFUSAL_FREE_TEXT',
        countSnapshot: snap,
      });

    await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/comments`)
      .set('Authorization', `Bearer ${s.managerToken}`)
      .send({ body: 'MANAGER_PRIVATE_COMMENT_BODY_XYZ', visibility: 'internal' });

    await request(app)
      .post(`/api/v1/disputes/${s.disputeId}/magic-link`)
      .set('Authorization', `Bearer ${s.managerToken}`);

    const events = await Event.find({ chainId: s.poId }).lean();
    const serializedPayloads = JSON.stringify(events.map((e) => e.payload));
    expect(serializedPayloads).not.toContain('claims@apex-b1.io');
    expect(serializedPayloads).not.toContain('JaneReceiver PII_NAME');
    expect(serializedPayloads).not.toContain('BobDriver PII_NAME');
    expect(serializedPayloads).not.toContain('SECRET_REFUSAL_FREE_TEXT');
    expect(serializedPayloads).not.toContain('MANAGER_PRIVATE_COMMENT_BODY_XYZ');
    expect(serializedPayloads).not.toContain('EMP_FREE_TEXT_SECRET');

    const parties = await Party.find({ orgId: s.orgId }).lean();
    expect(parties.length).toBeGreaterThan(0);
    for (const p of parties) {
      await erasePartyPii(s.orgId, p._id.toString());
    }

    const erasedParties = await Party.find({ orgId: s.orgId }).lean();
    for (const p of erasedParties) {
      expect(p.name).toBe('[PII Erased]');
      expect(p.email).toBeUndefined();
    }
    const notes = await MutableNote.find({ poId: s.poId }).lean();
    expect(notes.some((n) => n.body === '[Redacted per PII erasure]')).toBe(true);

    // Chain MUST remain cryptographically intact after full PII erasure
    const chain = await verifyChain(s.poId);
    expect(chain.valid).toBe(true);
    expect(chain.brokenAtIndex).toBeNull();
  });

  it('B.1 #10: vercel.json, vite.config.ts, and supplier Express API enforce CSP, frame-ancestors, no-referrer, noindex, and no-store', async () => {
    const vercelPath = path.resolve(process.cwd(), '../vercel.json');
    const vercelCfg = JSON.parse(fs.readFileSync(vercelPath, 'utf8')) as {
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };

    const supplierRule = vercelCfg.headers.find((h) => h.source === '/supplier');
    expect(supplierRule).toBeDefined();
    const supHeaders = Object.fromEntries(
      supplierRule!.headers.map((h) => [h.key.toLowerCase(), h.value]),
    );
    expect(supHeaders['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(supHeaders['referrer-policy']).toBe('no-referrer');
    expect(supHeaders['x-robots-tag']).toContain('noindex');
    expect(supHeaders['cache-control']).toBe('no-store');

    const mainRule = vercelCfg.headers.find((h) => h.source === '/(.*)');
    expect(mainRule).toBeDefined();
    const mainHeaders = Object.fromEntries(
      mainRule!.headers.map((h) => [h.key.toLowerCase(), h.value]),
    );
    expect(mainHeaders['content-security-policy']).toContain("frame-ancestors 'none'");

    const viteCfg = fs.readFileSync(
      path.resolve(process.cwd(), '../client/vite.config.ts'),
      'utf8',
    );
    expect(viteCfg).toContain("frame-ancestors 'none'");
    expect(viteCfg).toContain('no-referrer');
    expect(viteCfg).toContain('noindex, nofollow');
    expect(viteCfg).toContain('no-store');

    const supApiRes = await request(app).get('/api/v1/supplier/dispute');
    expect(supApiRes.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(supApiRes.headers['referrer-policy']).toBe('no-referrer');
    expect(supApiRes.headers['x-robots-tag']).toContain('noindex');
    expect(supApiRes.headers['cache-control']).toBe('no-store');
  });

  it('H.1 #3: single root vercel.json proxies /api, /socket.io, and /.well-known to Render with archived single-host copy', () => {
    const vercelPath = path.resolve(process.cwd(), '../vercel.json');
    const vercelCfg = JSON.parse(fs.readFileSync(vercelPath, 'utf8')) as {
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
      rewrites: Array<{ source: string; destination: string }>;
    };

    expect(
      vercelCfg.rewrites.some(
        (r) => r.source === '/api/:path*' && r.destination.includes('.onrender.com/api/:path*'),
      ),
    ).toBe(true);
    expect(
      vercelCfg.rewrites.some(
        (r) =>
          r.source === '/socket.io/:path*' &&
          r.destination.includes('.onrender.com/socket.io/:path*'),
      ),
    ).toBe(true);
    expect(
      vercelCfg.rewrites.some(
        (r) =>
          r.source === '/.well-known/:path*' &&
          r.destination.includes('.onrender.com/.well-known/:path*'),
      ),
    ).toBe(true);

    for (const supRoute of ['/supplier', '/supplier.html', '/portal/:path*']) {
      const rule = vercelCfg.headers.find((h) => h.source === supRoute);
      expect(rule).toBeDefined();
      const map = Object.fromEntries(rule!.headers.map((h) => [h.key.toLowerCase(), h.value]));
      expect(map['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(map['referrer-policy']).toBe('no-referrer');
      expect(map['x-robots-tag']).toContain('noindex');
      expect(map['cache-control']).toContain('no-store');
    }

    const legacyArchive = path.resolve(process.cwd(), '../docs/archive/vercel.single-host.json');
    expect(fs.existsSync(legacyArchive)).toBe(true);
    expect(fs.existsSync(path.resolve(process.cwd(), '../vercel.render.json'))).toBe(false);
  });

  it('H.1 #7a: seed script refuses NODE_ENV=production unless BOTH ALLOW_PROD_SEED=true and DEMO_MODE=true are set', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSeed = process.env.ALLOW_PROD_SEED;
    const prevDemo = process.env.DEMO_MODE;
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_PROD_SEED;
    delete process.env.DEMO_MODE;
    try {
      await expect(runSeed()).rejects.toThrow(/Refusing to run destructive demo seed/i);

      process.env.ALLOW_PROD_SEED = 'true';
      process.env.DEMO_MODE = 'false';
      await expect(runSeed()).rejects.toThrow(/BOTH ALLOW_PROD_SEED=true and DEMO_MODE=true/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSeed !== undefined) process.env.ALLOW_PROD_SEED = prevSeed;
      else delete process.env.ALLOW_PROD_SEED;
      if (prevDemo !== undefined) process.env.DEMO_MODE = prevDemo;
      else delete process.env.DEMO_MODE;
    }
  });

  it('H.1 #7b: production registration blocks DemoPass123! and @proofchain.demo credentials', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevDemo = process.env.DEMO_MODE;
    const prevSeed = process.env.ALLOW_PROD_SEED;
    process.env.NODE_ENV = 'production';
    process.env.DEMO_MODE = 'false';
    delete process.env.ALLOW_PROD_SEED;
    try {
      await expect(
        registerUser({
          orgName: 'Prod Org',
          name: 'Blocked User',
          email: 'realadmin@acme.com',
          password: 'DemoPass123!',
        }),
      ).rejects.toThrow(/Demo credentials/i);

      await expect(
        registerUser({
          orgName: 'Prod Org',
          name: 'Demo Email User',
          email: 'hacker@proofchain.demo',
          password: 'StrongUniquePassword#2026',
        }),
      ).rejects.toThrow(/Demo credentials/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevDemo !== undefined) process.env.DEMO_MODE = prevDemo;
      else delete process.env.DEMO_MODE;
      if (prevSeed !== undefined) process.env.ALLOW_PROD_SEED = prevSeed;
      else delete process.env.ALLOW_PROD_SEED;
    }
  });
});
