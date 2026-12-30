import express from 'express';
import fs from 'fs';
import fsPromises from 'fs/promises';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import path from 'path';
import request from 'supertest';
import { createApp } from '../app';
import { env } from '../config/env';
import { createRateLimiter } from '../middleware/rateLimit';
import { Event, Evidence, MutableNote, PurchaseOrder, Shipment } from '../models';
import { verifyChain } from '../services/ledger.service';
import { cleanupStaleDrafts } from '../services/shipment.service';
import { canonicalJson, sha256 } from '../utils/crypto';
import {
  buildDecodableJpegNoExif,
  buildDecodableJpegWithExif,
  formatExifWallClock,
} from './fixtures/jpegFixtures';

// Minimal valid 1x1 PNG buffer (no EXIF)
const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const VALID_PNG_BUFFER = Buffer.from(VALID_PNG_BASE64, 'base64');

// Genuine decodable 32x32 JFIF JPEG with EXIF stripped
const VALID_JPEG_NO_EXIF = buildDecodableJpegNoExif();
const buildJpegWithExif = buildDecodableJpegWithExif;

// Minimal valid PDF header
const VALID_PDF_BUFFER = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

// Minimal valid ISO BMFF HEIC container (`ftypheic`)
const VALID_HEIC_BUFFER = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypheic', 'ascii'),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
  Buffer.from('mif1heic', 'ascii'),
]);

describe('Phase 2 Evidence, Signatures, Draft Shipments & AI Assist', () => {
  let mongoServer: MongoMemoryServer;
  const app = createApp();
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Shipment.init();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
    for (const id of createdOrgIds) {
      await fsPromises.rm(path.resolve(process.cwd(), 'uploads', id), {
        recursive: true,
        force: true,
      });
    }
  });

  afterEach(async () => {
    const collections = await mongoose.connection.db?.collections();
    if (collections) {
      await Promise.all(collections.map((c) => c.deleteMany({})));
    }
  });

  async function attachRequiredDraftSignatures(
    token: string,
    shipmentId: string,
    poId: string,
    receivedQty: number,
    damagedQty = 0,
  ) {
    const countSnapshot = {
      poId,
      lineItems: [{ sku: 'SKU-1', receivedQty, damagedQty }],
    };
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId,
        role: 'receiver',
        signerName: 'Test Receiver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot,
      });
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId,
        role: 'driver',
        signerName: 'Test Driver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot,
      });
    await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', shipmentId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'dock-default.jpg');
  }

  async function seedFixture(
    email = 'admin@prooftest.io',
    poCreatedAt?: Date,
    expectedDeliveryDate?: Date,
  ) {
    const regRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        orgName: `Org-${email}`,
        name: 'Admin User',
        email,
        password: 'Password123!',
      });
    const token = regRes.body.data.token as string;
    const orgId = regRes.body.data.organization.id as string;
    createdOrgIds.push(orgId);

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name: 'Test Vendor',
        email: `vendor-${email}`,
        contact: { person: 'Rep', phone: '555-0100' },
      });

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        poNumber: `PO-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
        supplierId: supRes.body.data._id,
        expectedDeliveryDate: (expectedDeliveryDate ?? new Date()).toISOString(),
        lineItems: [{ sku: 'SKU-1', name: 'Valve', orderedQty: 500, unitPrice: 10 }],
      });

    const poId = poRes.body.data._id as string;
    if (poCreatedAt) {
      await PurchaseOrder.collection.updateOne(
        { _id: new mongoose.Types.ObjectId(poId) },
        { $set: { createdAt: poCreatedAt } },
      );
    }

    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${token}`)
      .send({ poId });

    return {
      token,
      orgId,
      poId,
      draftId: draftRes.body.data.shipment._id as string,
    };
  }

  it('rejects disguised SVG and invalid magic bytes even with image/png filename', async () => {
    const { token, draftId } = await seedFixture();

    const svgUpload = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', Buffer.from('<svg onload="alert(1)"></svg>'), 'evil.png');
    expect(svgUpload.status).toBe(400);

    const fakePdf = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'invoice')
      .attach('file', Buffer.from('not a pdf file'), 'fake.pdf');
    expect(fakePdf.status).toBe(400);
  });

  it('stops serving /uploads statically and streams via authenticated GET /api/v1/evidence/:id/file with nosniff', async () => {
    const { token, draftId } = await seedFixture();
    const expectedHash = sha256(VALID_PDF_BUFFER);

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'invoice')
      .attach('file', VALID_PDF_BUFFER, 'original-user-filename.pdf');

    expect(res.status).toBe(201);
    expect(res.body.data.sha256).toBe(expectedHash);
    expect(res.body.data.url).toBe(`/api/v1/evidence/${res.body.data._id}/file`);
    // MISSING_EXIF never applies to PDFs
    expect(res.body.data.suspiciousFlags).toHaveLength(0);

    // Static /uploads path must NOT be served
    const evRecord = await Evidence.findById(res.body.data._id).lean();
    const staticAttempt = await request(app).get(`/uploads/${evRecord!.storageKey}`);
    expect(staticAttempt.status).toBe(404);

    // Authenticated file access succeeds with Content-Type, nosniff, and Content-Disposition
    const fileFetch = await request(app)
      .get(res.body.data.url as string)
      .set('Authorization', `Bearer ${token}`);
    expect(fileFetch.status).toBe(200);
    expect(fileFetch.headers['x-content-type-options']).toBe('nosniff');
    expect(fileFetch.headers['content-type']).toContain('application/pdf');
    expect(fileFetch.headers['content-disposition']).toContain('inline; filename=');
  });

  it('enforces auth & scoping on GET /api/v1/evidence/:id/file (401 unauth, 403 other org, 403 wrong magic link, 401 revoked/expired)', async () => {
    const orgA = await seedFixture('orgA@prooftest.io');
    const orgB = await seedFixture('orgB@prooftest.io');

    // Upload invoice on Org A draft and finalize Org A shipment with shortage so a dispute is created
    const evRes = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${orgA.token}`)
      .field('shipmentId', orgA.draftId)
      .field('type', 'invoice')
      .attach('file', VALID_PDF_BUFFER, 'orgA.pdf');
    const fileUrl = evRes.body.data.url as string;

    await attachRequiredDraftSignatures(orgA.token, orgA.draftId, orgA.poId, 400, 0);

    await request(app)
      .post(`/api/v1/shipments/${orgA.draftId}/submit`)
      .set('Authorization', `Bearer ${orgA.token}`)
      .send({
        deliveryNo: 'DEL-AUTH-A',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 400, damagedQty: 0 }],
      });

    // Create a second PO + dispute in Org A for magic-link cross-dispute test
    const disputesRes = await request(app)
      .get('/api/v1/disputes')
      .set('Authorization', `Bearer ${orgA.token}`);
    const dispute1Id = disputesRes.body.data.items[0]._id as string;

    const po2Res = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${orgA.token}`)
      .send({
        poNumber: 'PO-OTHER-A',
        supplierId: disputesRes.body.data.items[0].supplierId._id,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-1', name: 'Valve', orderedQty: 100, unitPrice: 10 }],
      });
    const ship2Res = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${orgA.token}`)
      .send({
        poId: po2Res.body.data._id,
        deliveryNo: 'DEL-AUTH-A2',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 50, damagedQty: 0 }],
      });
    const dispute2Id = ship2Res.body.data.dispute._id as string;

    // 1. Unauthenticated -> 401
    expect((await request(app).get(fileUrl)).status).toBe(401);

    // 2. Other organization -> 403
    expect(
      (await request(app).get(fileUrl).set('Authorization', `Bearer ${orgB.token}`)).status,
    ).toBe(403);

    // 3. Supplier portal session for dispute 2 accessing dispute 1 file -> 403
    const magic2 = await request(app)
      .post(`/api/v1/disputes/${dispute2Id}/magic-link`)
      .set('Authorization', `Bearer ${orgA.token}`);
    const sess2 = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: magic2.body.data.token as string });
    const cookie2 = ((sess2.headers['set-cookie'] as unknown as string[]) ?? [])
      .map((c) => c.split(';')[0]!)
      .join('; ');
    const fileId = fileUrl.split('/')[4]!;
    expect(
      (
        await request(app)
          .get(`/api/v1/supplier/dispute/evidence/${fileId}/file`)
          .set('Cookie', cookie2)
      ).status,
    ).toBe(403);

    // 4. Valid portal session for dispute 1 -> 200, then revoked -> 401
    const magic1 = await request(app)
      .post(`/api/v1/disputes/${dispute1Id}/magic-link`)
      .set('Authorization', `Bearer ${orgA.token}`);
    const token1 = magic1.body.data.token as string;
    const token1Id = magic1.body.data.tokenId as string;
    const sess1 = await request(app).post('/api/v1/supplier/session').send({ token: token1 });
    const cookie1 = ((sess1.headers['set-cookie'] as unknown as string[]) ?? [])
      .map((c) => c.split(';')[0]!)
      .join('; ');

    expect(
      (
        await request(app)
          .get(`/api/v1/supplier/dispute/evidence/${fileId}/file`)
          .set('Cookie', cookie1)
      ).status,
    ).toBe(200);

    await request(app)
      .post(`/api/v1/disputes/${dispute1Id}/magic-link/${token1Id}/revoke`)
      .set('Authorization', `Bearer ${orgA.token}`);
    expect(
      (
        await request(app)
          .get(`/api/v1/supplier/dispute/evidence/${fileId}/file`)
          .set('Cookie', cookie1)
      ).status,
    ).toBe(401);
  });

  it('handles EXIF OffsetTimeOriginal (+05:30 IST) without false flags and stores tzKnown=true', async () => {
    const { token, draftId } = await seedFixture();
    // Convert current UTC instant into IST (+05:30) wall clock
    const nowUtc = new Date();
    const istWallClock = new Date(nowUtc.getTime() + 5.5 * 60 * 60 * 1000);
    const jpegIst = buildJpegWithExif(formatExifWallClock(istWallClock), '+05:30');

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', jpegIst, 'ist-photo.jpg');

    expect(res.status).toBe(201);
    expect(res.body.data.exif?.tzKnown).toBe(true);
    expect(res.body.data.exif?.device).toBe('ProofCam Dock-1');
    expect(res.body.data.suspiciousFlags).toHaveLength(0);
    expect(res.body.data.severity).toBe('info');
  });

  it('sets tzKnown=false when OffsetTimeOriginal is absent and still flags a photo 3 days in the future', async () => {
    const { token, draftId } = await seedFixture();
    const threeDaysFuture = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const futureNoOffset = buildJpegWithExif(formatExifWallClock(threeDaysFuture));

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', futureNoOffset, 'future.jpg');

    expect(res.status).toBe(201);
    expect(res.body.data.exif?.tzKnown).toBe(false);
    expect(res.body.data.severity).toBe('critical');
    expect(res.body.data.suspiciousFlags[0].code).toBe('TAKEN_IN_FUTURE');
  });

  it('accepts HEIC/HEIF by ftyp magic bytes, hashes raw original, and serves a JPEG preview', async () => {
    const { token, draftId } = await seedFixture();
    const rawHash = sha256(VALID_HEIC_BUFFER);

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_HEIC_BUFFER, 'iphone-dock.heic');

    expect(res.status).toBe(201);
    expect(res.body.data.mimeType).toBe('image/heic');
    expect(res.body.data.sha256).toBe(rawHash);
    expect(res.body.data.previewUrl).toBe(
      `/api/v1/evidence/${res.body.data._id}/file?variant=preview`,
    );

    const previewFetch = await request(app)
      .get(res.body.data.previewUrl as string)
      .set('Authorization', `Bearer ${token}`);
    expect(previewFetch.status).toBe(200);
    expect(previewFetch.headers['content-type']).toContain('image/jpeg');
  });

  it('flags MISSING_EXIF with warning severity only and does not block photo upload', async () => {
    const { token, draftId } = await seedFixture();

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'no-exif.jpg');

    expect(res.status).toBe(201);
    expect(res.body.data.severity).toBe('warning');
    expect(res.body.data.suspiciousFlags).toEqual([
      expect.objectContaining({ code: 'MISSING_EXIF', severity: 'warning' }),
    ]);
  });

  it('flags TAKEN_BEFORE_PO (critical) when photo EXIF date precedes PO creation beyond tz tolerance', async () => {
    const { token, draftId } = await seedFixture(
      'prepo@test.io',
      new Date('2026-12-01T00:00:00.000Z'),
    );
    const oldJpeg = buildJpegWithExif('2025:01:15 12:00:00', '+00:00');

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', oldJpeg, 'old.jpg');

    expect(res.status).toBe(201);
    expect(res.body.data.severity).toBe('critical');
    expect(res.body.data.suspiciousFlags[0].code).toBe('TAKEN_BEFORE_PO');
  });

  it('re-evaluates OUTSIDE_DELIVERY_WINDOW on shipment submit using final receivedAt', async () => {
    const poCreated = new Date('2026-01-01T00:00:00.000Z');
    const expectedDelivery = new Date('2026-12-13T00:00:00.000Z');
    const { token, poId, draftId } = await seedFixture(
      'reeval@test.io',
      poCreated,
      expectedDelivery,
    );

    // Photo taken 2026-12-10 with +00:00 offset:
    // Against draft's initial receivedAt (2026-12-13) and expectedDelivery (2026-12-13),
    // windowStart is Dec 12 -> OUTSIDE_DELIVERY_WINDOW initially!
    const dec10Jpeg = buildJpegWithExif('2026:12:10 12:00:00', '+00:00');
    const uploadRes = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', dec10Jpeg, 'dec10.jpg');
    expect(uploadRes.body.data.suspiciousFlags[0].code).toBe('OUTSIDE_DELIVERY_WINDOW');

    await attachRequiredDraftSignatures(token, draftId, poId, 500, 0);

    // Submit with final receivedAt = 2026-12-10 -> now photo IS inside the window!
    await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-REEVAL-1',
        receivedAt: '2026-12-10T14:00:00.000Z',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
      });

    const refreshed = await Evidence.findById(uploadRes.body.data._id).lean();
    expect(refreshed?.suspiciousFlags).toHaveLength(0);
    expect(refreshed?.severity).toBe('info');
  });

  it('scopes DUPLICATE_HASH_OTHER_SHIPMENT to same orgId (no cross-org flag or leak) and deduplicates same-shipment uploads', async () => {
    const orgA = await seedFixture('dupA@test.io');
    const orgB = await seedFixture('dupB@test.io');

    // Upload to Org A shipment 1
    const firstA = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${orgA.token}`)
      .field('shipmentId', orgA.draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'pallet.jpg');
    expect(firstA.status).toBe(201);

    // Same file on Org B -> NO DUPLICATE_HASH_OTHER_SHIPMENT flag and NO Org A info leak!
    const orgBUpload = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${orgB.token}`)
      .field('shipmentId', orgB.draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'pallet.jpg');
    expect(orgBUpload.status).toBe(201);
    expect(
      orgBUpload.body.data.suspiciousFlags.some(
        (f: { code: string }) => f.code === 'DUPLICATE_HASH_OTHER_SHIPMENT',
      ),
    ).toBe(false);

    // Same file re-uploaded to SAME shipment in Org A -> dedupe notice
    const sameShipment = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${orgA.token}`)
      .field('shipmentId', orgA.draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'pallet-copy.jpg');
    expect(sameShipment.body.data.deduplicated).toBe(true);

    // Same file uploaded to SECOND shipment in Org A -> DUPLICATE_HASH_OTHER_SHIPMENT (critical)
    const draftA2 = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${orgA.token}`)
      .send({ poId: orgA.poId });
    const otherShipmentA = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${orgA.token}`)
      .field('shipmentId', draftA2.body.data.shipment._id)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'reused.jpg');
    expect(otherShipmentA.body.data.severity).toBe('critical');
    expect(otherShipmentA.body.data.suspiciousFlags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'DUPLICATE_HASH_OTHER_SHIPMENT', severity: 'critical' }),
      ]),
    );
  });

  it('accepts PNG base64 receiver/driver signatures and rejects SVG signatures', async () => {
    const { token, poId, draftId } = await seedFixture();

    const svgSig = await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        imageBase64: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      });
    expect(svgSig.status).toBe(400);

    const receiverSig = await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        signerName: 'Carlos Rivera',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
      });
    expect(receiverSig.status).toBe(201);
    expect(receiverSig.body.data.sha256).toBe(sha256(VALID_PNG_BUFFER));

    const chain = await verifyChain(poId);
    expect(chain.valid).toBe(true);
  });

  it('returns 422 when idempotencyKey is reused with a different payload, and handles two PARALLEL submits with same key cleanly', async () => {
    const { token, poId, draftId } = await seedFixture();
    const idempotencyKey = 'parallel-idem-key-0001';
    const payload = {
      deliveryNo: 'DEL-PAR-1',
      isFinalDelivery: true,
      idempotencyKey,
      lineItems: [{ sku: 'SKU-1', receivedQty: 460, damagedQty: 0 }],
    };

    await attachRequiredDraftSignatures(token, draftId, poId, 460, 0);

    // Fire two parallel submits with the exact same idempotencyKey
    const [res1, res2] = await Promise.all([
      request(app)
        .post(`/api/v1/shipments/${draftId}/submit`)
        .set('Authorization', `Bearer ${token}`)
        .send(payload),
      request(app)
        .post(`/api/v1/shipments/${draftId}/submit`)
        .set('Authorization', `Bearer ${token}`)
        .send(payload),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 201]);
    expect(await Shipment.countDocuments({ poId })).toBe(1);
    // PO_CREATED + 2 signature EVIDENCE_UPLOADED + 1 photo EVIDENCE_UPLOADED + SHIPMENT_RECORDED + RECONCILIATION_COMPLETED + DISPUTE_OPENED + PAYMENT_HOLD_SET = 8 events
    expect(await Event.countDocuments({ chainId: poId })).toBe(8);
    expect((await verifyChain(poId)).valid).toBe(true);

    // Same key with DIFFERENT payload -> 422
    const mismatchRes = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        ...payload,
        lineItems: [{ sku: 'SKU-1', receivedQty: 400, damagedQty: 0 }],
      });
    expect(mismatchRes.status).toBe(422);
  });

  it('deletes stored files of Draft shipments older than 7 days during cleanup while preserving ledger events', async () => {
    const { token, orgId, poId, draftId } = await seedFixture();

    // Upload an evidence file to the draft
    const upRes = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'invoice')
      .attach('file', VALID_PDF_BUFFER, 'old-draft-inv.pdf');
    const evId = upRes.body.data._id as string;
    const evRecord = await Evidence.findById(evId).lean();
    const storedPath = path.resolve(process.cwd(), 'uploads', evRecord!.storageKey!);
    expect(fs.existsSync(storedPath)).toBe(true);

    // Backdate draft updatedAt to 8 days ago
    await Shipment.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(draftId) },
      { $set: { updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) } },
    );

    const eventsBefore = await Event.countDocuments({ chainId: poId });
    const deletedCount = await cleanupStaleDrafts(orgId);
    expect(deletedCount).toBe(1);
    expect(fs.existsSync(storedPath)).toBe(false);
    expect(await Shipment.findById(draftId)).toBeNull();
    expect(await Evidence.findById(evId)).toBeNull();
    // Ledger events are NEVER touched
    expect(await Event.countDocuments({ chainId: poId })).toBe(eventsBefore);
  });

  it('gates AI assist routes behind ENABLE_AI_ASSIST flag (404 when false, advisory mock when true)', async () => {
    const { token } = await seedFixture();
    const prevFlag = env.ENABLE_AI_ASSIST;
    try {
      (env as { ENABLE_AI_ASSIST: boolean }).ENABLE_AI_ASSIST = false;
      const disabledRes = await request(app)
        .post('/api/v1/ai/extract-invoice')
        .set('Authorization', `Bearer ${token}`)
        .attach('file', VALID_PDF_BUFFER, 'inv.pdf');
      expect(disabledRes.status).toBe(404);

      (env as { ENABLE_AI_ASSIST: boolean }).ENABLE_AI_ASSIST = true;
      const enabledInvoice = await request(app)
        .post('/api/v1/ai/extract-invoice')
        .set('Authorization', `Bearer ${token}`)
        .attach('file', VALID_PDF_BUFFER, 'inv.pdf');
      expect(enabledInvoice.status).toBe(200);
      expect(enabledInvoice.body.data.advisoryLabel).toBe('AI-suggested, needs human confirmation');
      expect(enabledInvoice.body.data.provider).toBe('mock');
    } finally {
      (env as { ENABLE_AI_ASSIST: boolean }).ENABLE_AI_ASSIST = prevFlag;
    }
  });

  it('stores canonical countAttestationHash on signature Evidence and ledger event', async () => {
    const { token, poId, draftId } = await seedFixture();
    const countSnapshot = {
      poId,
      deliveryNo: 'DEL-ATTEST-1',
      lineItems: [{ sku: 'SKU-1', receivedQty: 460, damagedQty: 5 }],
    };

    const sigRes = await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        signerName: 'Carlos Rivera',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot,
      });

    expect(sigRes.status).toBe(201);
    const expectedHash = sha256(
      canonicalJson({
        poId,
        totalReceived: 460,
        totalDamaged: 5,
        lineItems: [{ sku: 'SKU-1', receivedQty: 460, damagedQty: 5 }],
      }),
    );
    expect(sigRes.body.data.countAttestationHash).toBe(expectedHash);

    const events = await Event.find({ chainId: poId, type: 'EVIDENCE_UPLOADED' }).lean();
    expect(events[0]?.payload.countAttestationHash).toBe(expectedHash);
  });

  it('records driver unavailable / refused to sign with required reason and DRIVER_SIGNATURE_REFUSED ledger event', async () => {
    const { token, poId, draftId } = await seedFixture();

    const missingReason = await request(app)
      .post('/api/v1/evidence/signatures/refuse')
      .set('Authorization', `Bearer ${token}`)
      .send({ shipmentId: draftId, refusalReason: 'no' });
    expect(missingReason.status).toBe(400);

    const refuseRes = await request(app)
      .post('/api/v1/evidence/signatures/refuse')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        driverName: 'J. Gomez',
        refusalReason: 'Driver departed dock before final tally',
        countSnapshot: {
          poId,
          deliveryNo: 'DEL-REFUSE-1',
          lineItems: [{ sku: 'SKU-1', receivedQty: 460, damagedQty: 0 }],
        },
      });

    expect(refuseRes.status).toBe(201);
    expect(refuseRes.body.data.signatureRefused).toBe(true);
    expect(refuseRes.body.data.countAttestationHash).toMatch(/^[a-f0-9]{64}$/);

    const refusalEvents = await Event.find({
      chainId: poId,
      type: 'DRIVER_SIGNATURE_REFUSED',
    }).lean();
    expect(refusalEvents).toHaveLength(1);
    expect(refusalEvents[0]?.payload.refusalReason).toBeUndefined();
    const refNote = await MutableNote.findById(refusalEvents[0]?.payload.noteId).lean();
    expect(refNote?.body).toBe('Driver departed dock before final tally');
  });

  it('voids draft evidence without physical deletion, logs EVIDENCE_VOIDED, retains duplicate-hash detection, and rejects void after submit', async () => {
    const { token, poId, draftId } = await seedFixture();

    const up1 = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'draft-photo.jpg');
    expect(up1.status).toBe(201);
    const ev1Id = up1.body.data._id as string;
    const ev1Record = await Evidence.findById(ev1Id).lean();
    const storedPath = path.resolve(process.cwd(), 'uploads', ev1Record!.storageKey!);

    const voidRes = await request(app)
      .post(`/api/v1/evidence/${ev1Id}/void`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Wrong box photographed' });
    expect(voidRes.status).toBe(200);
    expect(voidRes.body.data.voidedAt).toBeTruthy();
    expect(voidRes.body.data.voidReason).toBe('Wrong box photographed');

    // Never physically deletes DB row or file
    expect(await Evidence.findById(ev1Id)).not.toBeNull();
    expect(fs.existsSync(storedPath)).toBe(true);

    // Excluded from default active list
    const activeList = await request(app)
      .get(`/api/v1/evidence/shipment/${draftId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(activeList.body.data).toHaveLength(0);

    // Ledger recorded EVIDENCE_VOIDED (with noteId referencing MutableNote, never raw free text in ledger payload)
    const voidEvents = await Event.find({ chainId: poId, type: 'EVIDENCE_VOIDED' }).lean();
    expect(voidEvents).toHaveLength(1);
    expect(voidEvents[0]?.payload.reason).toBeUndefined();
    const voidNote = await MutableNote.findById(voidEvents[0]?.payload.noteId).lean();
    expect(voidNote?.body).toBe('Wrong box photographed');

    // Voided evidence STILL counts toward DUPLICATE_HASH_OTHER_SHIPMENT detection
    const draft2Res = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${token}`)
      .send({ poId });
    const draft2Id = draft2Res.body.data.shipment._id as string;

    const up2 = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draft2Id)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'reused-voided.jpg');
    expect(up2.status).toBe(201);
    expect(
      up2.body.data.suspiciousFlags.some(
        (f: { code: string }) => f.code === 'DUPLICATE_HASH_OTHER_SHIPMENT',
      ),
    ).toBe(true);

    // Attach active evidence to draft2, submit it, then verify void returns 409 Conflict
    const upActive = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draft2Id)
      .field('type', 'invoice')
      .attach('file', VALID_PDF_BUFFER, 'final-inv.pdf');
    const activeEvId = upActive.body.data._id as string;

    await attachRequiredDraftSignatures(token, draft2Id, poId, 500, 0);

    const submitRes = await request(app)
      .post(`/api/v1/shipments/${draft2Id}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-VOID-TEST',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
      });
    expect(submitRes.status).toBe(201);

    const postSubmitVoid = await request(app)
      .post(`/api/v1/evidence/${activeEvId}/void`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Attempt post-submit removal' });
    expect(postSubmitVoid.status).toBe(409);
  });

  it('keys rate limiting on real client IP from X-Forwarded-For with trust proxy enabled', async () => {
    const proxyApp = express();
    proxyApp.set('trust proxy', 1);
    proxyApp.get(
      '/limited',
      createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'proxy-ip-test' }),
      (req, res) => res.json({ ip: req.ip }),
    );

    const a1 = await request(proxyApp).get('/limited').set('X-Forwarded-For', '203.0.113.10');
    const a2 = await request(proxyApp).get('/limited').set('X-Forwarded-For', '203.0.113.10');
    const a3 = await request(proxyApp).get('/limited').set('X-Forwarded-For', '203.0.113.10');
    // Different real client IP behind same proxy is NOT throttled by IP A's bucket
    const b1 = await request(proxyApp).get('/limited').set('X-Forwarded-For', '198.51.100.77');

    expect(a1.status).toBe(200);
    expect(a1.body.ip).toBe('203.0.113.10');
    expect(a2.status).toBe(200);
    expect(a3.status).toBe(429);
    expect(b1.status).toBe(200);
    expect(b1.body.ip).toBe('198.51.100.77');
  });

  it('voiding then re-uploading the same file in the same shipment creates a new active evidence record without deduplication', async () => {
    const { token, draftId } = await seedFixture('void-reupload@test.io');

    const up1 = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'first.jpg');
    expect(up1.status).toBe(201);
    const ev1Id = up1.body.data._id as string;

    const voidRes = await request(app)
      .post(`/api/v1/evidence/${ev1Id}/void`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Wrong angle' });
    expect(voidRes.status).toBe(200);

    const up2 = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'retake.jpg');
    expect(up2.status).toBe(201);
    expect(up2.body.data._id).not.toBe(ev1Id);
    expect(up2.body.data.deduplicated).toBeFalsy();
  });

  it('voided evidence in the same shipment never raises DUPLICATE_HASH_OTHER_SHIPMENT against itself', async () => {
    const { token, draftId } = await seedFixture('void-self-dup@test.io');

    const up1 = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'attempt1.jpg');
    await request(app)
      .post(`/api/v1/evidence/${up1.body.data._id}/void`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'Retake clearer photo' });

    const up2 = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', VALID_JPEG_NO_EXIF, 'attempt2.jpg');
    expect(up2.status).toBe(201);
    expect(
      up2.body.data.suspiciousFlags.some(
        (f: { code: string }) => f.code === 'DUPLICATE_HASH_OTHER_SHIPMENT',
      ),
    ).toBe(false);
  });

  it('recomputes countAttestationHash at submit and returns 422 when counts change after signing', async () => {
    const { token, poId, draftId } = await seedFixture('attest-stale@test.io');
    await attachRequiredDraftSignatures(token, draftId, poId, 460, 0);

    const staleSubmit = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-STALE-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 450, damagedQty: 0 }],
      });

    expect(staleSubmit.status).toBe(422);
    expect(staleSubmit.body.error.code).toBe('COUNT_ATTESTATION_MISMATCH');
  });

  it('allows submit after re-signing updated counts by superseding the stale draft signature', async () => {
    const { token, poId, draftId } = await seedFixture('attest-resign@test.io');
    await attachRequiredDraftSignatures(token, draftId, poId, 460, 0);
    await attachRequiredDraftSignatures(token, draftId, poId, 450, 5);

    const okSubmit = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-RESIGN-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 450, damagedQty: 5 }],
      });

    expect(okSubmit.status).toBe(201);
  });

  it('requires receiver signature before draft shipment submit (422)', async () => {
    const { token, draftId } = await seedFixture('req-recv-sig@test.io');

    const res = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-NOSIG-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
      });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('RECEIVER_SIGNATURE_REQUIRED');
  });

  it('requires driver status when org requireDriverSignatureOrReason is true', async () => {
    const { token, poId, draftId } = await seedFixture('req-drv@test.io');
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        signerName: 'Receiver Only',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: { poId, lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }] },
      });

    const res = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-NODRV-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
      });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DRIVER_STATUS_REQUIRED');
  });

  it('accepts driver absent status with reason and logs DRIVER_SIGNATURE_REFUSED', async () => {
    const { token, poId, draftId } = await seedFixture('drv-absent@test.io');
    const countSnapshot = { poId, lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }] };
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        signerName: 'Receiver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot,
      });

    const absentRes = await request(app)
      .post('/api/v1/evidence/signatures/refuse')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        status: 'absent',
        refusalReason: 'Unattended dock drop after hours',
        countSnapshot,
      });
    expect(absentRes.status).toBe(201);
    expect(absentRes.body.data.signatureStatus).toBe('absent');

    const submitRes = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-ABSENT-1',
        isFinalDelivery: true,
        lowPhotoReason: 'After hours dock drop without camera',
        lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
      });
    expect(submitRes.status).toBe(201);
  });

  it('allows omitting driver status when org setting requireDriverSignatureOrReason is false', async () => {
    const { token, poId, draftId } = await seedFixture('drv-opt@test.io');
    await request(app)
      .patch('/api/v1/organization/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({ requireDriverSignatureOrReason: false });

    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${token}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        signerName: 'Receiver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: { poId, lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }] },
      });

    const submitRes = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        deliveryNo: 'DEL-DRVOPT-1',
        isFinalDelivery: true,
        lowPhotoReason: 'Driver exempt, camera unavailable',
        lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
      });
    expect(submitRes.status).toBe(201);
  });

  it('H.1 #5a: accepts a 24 MB image upload under the 25 MB limit with unchanged original bytes and SHA-256', async () => {
    const { token, draftId } = await seedFixture('upload-24mb@test.io');
    const targetBytes = 24 * 1024 * 1024;
    const padSize = targetBytes - VALID_JPEG_NO_EXIF.length;
    const bigJpeg = Buffer.concat([VALID_JPEG_NO_EXIF, Buffer.alloc(padSize, 0x2a)]);
    const expectedSha = sha256(bigJpeg);

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', bigJpeg, 'dock-24mb.jpg');

    expect(res.status).toBe(201);
    expect(res.body.data.sha256).toBe(expectedSha);

    const dlRes = await request(app)
      .get(`/api/v1/evidence/${res.body.data._id}/file`)
      .set('Authorization', `Bearer ${token}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(dlRes.status).toBe(200);
    expect((dlRes.body as Buffer).length).toBe(bigJpeg.length);
    expect(sha256(dlRes.body as Buffer)).toBe(expectedSha);
  });

  it('H.1 #5b: rejects a 26 MB upload cleanly with HTTP 413 PAYLOAD_TOO_LARGE and friendly 25 MB limit message', async () => {
    const { token, draftId } = await seedFixture('upload-26mb@test.io');
    const targetBytes = 26 * 1024 * 1024;
    const padSize = targetBytes - VALID_JPEG_NO_EXIF.length;
    const oversizedJpeg = Buffer.concat([VALID_JPEG_NO_EXIF, Buffer.alloc(padSize, 0x2b)]);

    const res = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${token}`)
      .field('shipmentId', draftId)
      .field('type', 'photo')
      .attach('file', oversizedJpeg, 'dock-26mb.jpg');

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(res.body.error.message).toMatch(/25 MB/i);
  });
});
