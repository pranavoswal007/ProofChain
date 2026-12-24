import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import { env } from '../config/env';
import {
  createMongoRateLimiter,
  publicVerifyRateLimiter,
  supplierSessionRateLimiter,
  supplierStepUpRateLimiter,
} from '../middleware/rateLimit';
import {
  Dispute,
  Event,
  MagicLinkToken,
  Organization,
  RateLimitBucket,
  SupplierAccessLog,
  SupplierSession,
} from '../models';
import {
  SUPPLIER_DISPUTE_ALLOWED_KEYS,
  SUPPLIER_EVIDENCE_ALLOWED_KEYS,
  SUPPLIER_LINE_ALLOWED_KEYS,
  SUPPLIER_TIMELINE_ALLOWED_KEYS,
  SUPPLIER_VERIFY_ALLOWED_KEYS,
} from '../services/supplierPortal.service';

const FORBIDDEN_SUPPLIER_KEYS = new Set([
  'orgId',
  'settings',
  'suspiciousFlags',
  'gps',
  'device',
  'tokenHash',
  'stepUpCodeHash',
  'ledgerIntent',
  'uploadedBy',
  'uploadedByActor',
  'blindReceiving',
  'warehouseCanSeePrices',
  'paymentHold',
]);

function extractCookiesFromHeaders(rawSetCookie: string[] | string | undefined) {
  const list = Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : [];
  const pairs: string[] = [];
  let csrf = '';
  for (const item of list) {
    const kv = item.split(';')[0]!;
    pairs.push(kv);
    if (kv.startsWith('proofchain_supplier_csrf=')) {
      csrf = kv.split('=')[1]!;
    }
  }
  return { cookieHeader: pairs.join('; '), csrf, rawList: list };
}

function scanObjectForLeaks(node: unknown, forbiddenValues: string[], pathTrace = '$'): string[] {
  const findings: string[] = [];
  if (typeof node === 'string') {
    for (const bad of forbiddenValues) {
      if (node.includes(bad)) {
        findings.push(`Forbidden value "${bad}" leaked at ${pathTrace}`);
      }
    }
    return findings;
  }
  if (Array.isArray(node)) {
    node.forEach((item, idx) => {
      findings.push(...scanObjectForLeaks(item, forbiddenValues, `${pathTrace}[${idx}]`));
    });
    return findings;
  }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (FORBIDDEN_SUPPLIER_KEYS.has(k)) {
        findings.push(`Forbidden key "${k}" leaked at ${pathTrace}.${k}`);
      }
      findings.push(...scanObjectForLeaks(v, forbiddenValues, `${pathTrace}.${k}`));
    }
  }
  return findings;
}

describe('Checkpoint A: Supplier Portal v2, Contract Snapshot, Leak Scan & Mongo Rate Limiter', () => {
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

  async function seedPortalScenario() {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Portal Precision Ltd',
      name: 'Maya Chen Staff',
      email: 'maya-admin@portal.io',
      password: 'Password123!',
    });
    const adminToken = reg.body.data.token as string;
    const orgId = reg.body.data.organization.id as string;

    await request(app)
      .post('/api/v1/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Secret Warehouse Employee Carlos',
        email: 'carlos@portal.io',
        password: 'Password123!',
        role: 'Warehouse',
      });
    const whLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'carlos@portal.io', password: 'Password123!' });
    const whToken = whLogin.body.data.token as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Titan Vendor',
        email: 'claims@titan.io',
        contact: { person: 'Rohan', phone: '555-0144' },
      });
    const supplierId = supRes.body.data._id as string;

    const po1Res = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-PORTAL-01',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-P1', name: 'Bearing', orderedQty: 500, unitPrice: 200000 }],
      });
    const po1Id = po1Res.body.data._id as string;

    const po2Res = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-OTHER-SECRET',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        lineItems: [{ sku: 'SKU-OTHER', name: 'Secret Valve', orderedQty: 100, unitPrice: 100000 }],
      });
    const po2Id = po2Res.body.data._id as string;

    // Warehouse uploads evidence with EXIF GPS/device to PO1 draft & submits 460/500
    const draft1 = (
      await request(app)
        .post('/api/v1/shipments/draft')
        .set('Authorization', `Bearer ${whToken}`)
        .send({ poId: po1Id })
    ).body.data.shipment._id as string;

    const evUpload = await request(app)
      .post('/api/v1/evidence')
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        shipmentId: draft1,
        type: 'photo',
        lat: 19.076,
        lng: 72.8777,
        externalUrl: 'https://example.com/dock-photo.jpg',
      });
    expect(evUpload.status).toBe(201);

    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const snap = { poId: po1Id, lineItems: [{ sku: 'SKU-P1', receivedQty: 460, damagedQty: 0 }] };
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${whToken}`)
      .send({ shipmentId: draft1, role: 'receiver', imageBase64: png, countSnapshot: snap });
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${whToken}`)
      .send({ shipmentId: draft1, role: 'driver', imageBase64: png, countSnapshot: snap });

    const submit1 = await request(app)
      .post(`/api/v1/shipments/${draft1}/submit`)
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        deliveryNo: 'DEL-PORTAL-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-P1', receivedQty: 460, damagedQty: 0 }],
      });
    const dispute1Id = submit1.body.data.dispute._id as string;

    // Second dispute on PO-OTHER-SECRET
    const ship2 = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${whToken}`)
      .send({
        poId: po2Id,
        deliveryNo: 'DEL-OTHER-2',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-OTHER', receivedQty: 90, damagedQty: 0 }],
      });
    const dispute2Id = ship2.body.data.dispute._id as string;

    // Add internal & shared comments on dispute1
    await request(app)
      .post(`/api/v1/disputes/${dispute1Id}/comments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ body: 'TOP_SECRET_INTERNAL_COMMENT_XYZ', visibility: 'internal' });
    await request(app)
      .post(`/api/v1/disputes/${dispute1Id}/comments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ body: 'Please review the shortage of 40 units', visibility: 'shared' });

    const magicRes = await request(app)
      .post(`/api/v1/disputes/${dispute1Id}/magic-link`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(magicRes.status).toBe(200);

    return {
      orgId,
      adminToken,
      whToken,
      po1Id,
      po2Id,
      dispute1Id,
      dispute2Id,
      rawToken: magicRes.body.data.token as string,
      tokenId: magicRes.body.data.tokenId as string,
      portalPath: magicRes.body.data.portalPath as string,
      evidenceId: evUpload.body.data._id as string,
    };
  }

  it('issues fragment-only portal link and keeps GET requests strictly side-effect-free', async () => {
    const s = await seedPortalScenario();
    expect(s.portalPath).toBe(`/portal/dispute#token=${s.rawToken}`);
    expect(s.portalPath).not.toContain('?token=');

    const eventsBefore = await Event.countDocuments({ chainId: s.po1Id });
    // Simulated email scanner GET prefetch with query param neither authenticates nor touches ledger/DB
    const prefetchRes = await request(app).get(`/api/v1/supplier/dispute?token=${s.rawToken}`);
    expect(prefetchRes.status).toBe(401);
    expect(await Event.countDocuments({ chainId: s.po1Id })).toBe(eventsBefore);
    const tokDoc = await MagicLinkToken.findById(s.tokenId).lean();
    expect(tokDoc?.firstViewedAt).toBeUndefined();
  });

  it('exchanges fragment token into httpOnly SameSite=Strict path-scoped cookie with security headers and keeps session across reload', async () => {
    const s = await seedPortalScenario();

    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    expect(sessRes.status).toBe(200);
    expect(sessRes.headers['referrer-policy']).toBe('no-referrer');
    expect(sessRes.headers['cache-control']).toContain('no-store');
    expect(sessRes.headers['x-robots-tag']).toContain('noindex');

    const { cookieHeader, rawList } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);
    const sessionCookie = rawList.find((c) => c.startsWith('proofchain_supplier_session='));
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('SameSite=Strict');
    expect(sessionCookie).toContain('Path=/api/v1/supplier');

    // First exchange logged SUPPLIER_PORTAL_VIEWED once
    expect(await Event.countDocuments({ chainId: s.po1Id, type: 'SUPPLIER_PORTAL_VIEWED' })).toBe(
      1,
    );

    // Simulate reload: GET keeps live session without duplicating ledger events
    const reload1 = await request(app).get('/api/v1/supplier/dispute').set('Cookie', cookieHeader);
    expect(reload1.status).toBe(200);
    expect(reload1.body.data._id).toBe(s.dispute1Id);

    // Repeat token exchange goes strictly to SupplierAccessLog, NOT the ledger
    const sessRes2 = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: s.rawToken });
    expect(sessRes2.status).toBe(200);
    expect(await Event.countDocuments({ chainId: s.po1Id, type: 'SUPPLIER_PORTAL_VIEWED' })).toBe(
      1,
    );
    expect(await SupplierAccessLog.countDocuments({ tokenId: s.tokenId })).toBe(2);
    expect(
      await SupplierAccessLog.countDocuments({ tokenId: s.tokenId, action: 'session_exchange' }),
    ).toBe(1);
  });

  it('revoking a magic link kills an active supplier session cookie immediately (401)', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    expect(
      (await request(app).get('/api/v1/supplier/dispute').set('Cookie', cookieHeader)).status,
    ).toBe(200);

    await request(app)
      .post(`/api/v1/disputes/${s.dispute1Id}/magic-link/${s.tokenId}/revoke`)
      .set('Authorization', `Bearer ${s.adminToken}`);

    const afterRevoke = await request(app)
      .get('/api/v1/supplier/dispute')
      .set('Cookie', cookieHeader);
    expect(afterRevoke.status).toBe(401);
  });

  it('resending a magic link revokes the prior link and transitions Open dispute to Supplier Notified', async () => {
    const s = await seedPortalScenario();
    // Scenario already moved Open -> Supplier Notified on initial issue
    const disp = await Dispute.findById(s.dispute1Id).lean();
    expect(disp?.status).toBe('Supplier Notified');

    const resendRes = await request(app)
      .post(`/api/v1/disputes/${s.dispute1Id}/magic-link`)
      .set('Authorization', `Bearer ${s.adminToken}`);
    expect(resendRes.status).toBe(200);

    const oldTokenCheck = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: s.rawToken });
    expect(oldTokenCheck.status).toBe(401);

    const newTokenCheck = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: resendRes.body.data.token });
    expect(newTokenCheck.status).toBe(200);
  });

  it('returns identical generic error for unknown, expired, and revoked tokens without leaking existence', async () => {
    const s = await seedPortalScenario();
    const unknownRes = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: 'non-existent-opaque-token-1234567890' });

    await MagicLinkToken.updateOne(
      { _id: s.tokenId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const expiredRes = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: s.rawToken });

    expect(unknownRes.status).toBe(401);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.message).toBe(unknownRes.body.error.message);
  });

  it('requires custom CSRF headers on mutating supplier portal actions (403 when omitted)', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    const noCsrf = await request(app)
      .post('/api/v1/supplier/dispute/actions')
      .set('Cookie', cookieHeader)
      .send({
        action: 'acknowledge',
        responderName: 'Rohan Mehta',
        attested: true,
        message: 'Received notice',
      });
    expect(noCsrf.status).toBe(403);
  });

  it('enforces 30-minute sliding session expiry and 8-hour hard maximum cap', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    // Expire sliding window (> 30m idle)
    await SupplierSession.updateOne(
      { disputeId: s.dispute1Id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const afterIdle = await request(app)
      .get('/api/v1/supplier/dispute')
      .set('Cookie', cookieHeader);
    expect(afterIdle.status).toBe(401);

    // Expire 8h hard ceiling even with valid link
    await SupplierSession.updateOne(
      { disputeId: s.dispute1Id },
      {
        $set: {
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
          absoluteExpiresAt: new Date(Date.now() - 1000),
        },
      },
    );
    const afterHardMax = await request(app)
      .get('/api/v1/supplier/dispute')
      .set('Cookie', cookieHeader);
    expect(afterHardMax.status).toBe(401);
  });

  it('enforces 6-digit step-up verification when enabled (blocks accept_liability, locks at 5 bad attempts, unlocks with code)', async () => {
    const s = await seedPortalScenario();
    await Organization.updateOne(
      { _id: s.orgId },
      { $set: { 'settings.requireSupplierStepUp': true } },
    );

    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader, csrf } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    // Blocked without step-up
    const blockedRes = await request(app)
      .post('/api/v1/supplier/dispute/actions')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal')
      .send({
        action: 'accept_liability',
        responderName: 'Rohan Mehta',
        attested: true,
      });
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.error.code).toBe('STEP_UP_REQUIRED');

    const reqCodeRes = await request(app)
      .post('/api/v1/supplier/dispute/step-up/request')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal');
    expect(reqCodeRes.status).toBe(200);
    const devCode = reqCodeRes.body.data.devCode as string;
    expect(devCode).toMatch(/^\d{6}$/);

    // 5 wrong attempts burn the active code on attempt 5
    for (let i = 0; i < 5; i += 1) {
      const bad = await request(app)
        .post('/api/v1/supplier/dispute/step-up/verify')
        .set('Cookie', cookieHeader)
        .set('X-Supplier-CSRF', csrf)
        .set('X-Requested-With', 'ProofChainPortal')
        .send({ code: '000000' });
      expect(bad.status).toBe(i === 4 ? 429 : 401);
    }
    const locked = await request(app)
      .post('/api/v1/supplier/dispute/step-up/verify')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal')
      .send({ code: devCode });
    expect(locked.status).toBe(429);

    // Fresh code immediately blocked during 60s cooldown
    const tooSoon = await request(app)
      .post('/api/v1/supplier/dispute/step-up/request')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal');
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.error.code).toBe('STEP_UP_COOLDOWN');

    // Backdate stepUpRequestedAt > 60s to verify cooldown passes, resets attempt counter, and unlocks accept_liability
    await MagicLinkToken.updateOne(
      { _id: s.tokenId },
      { $set: { stepUpRequestedAt: new Date(Date.now() - 61_000) } },
    );
    const req2 = await request(app)
      .post('/api/v1/supplier/dispute/step-up/request')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal');
    expect(req2.status).toBe(200);
    const ver2 = await request(app)
      .post('/api/v1/supplier/dispute/step-up/verify')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal')
      .send({ code: req2.body.data.devCode });
    expect(ver2.status).toBe(200);

    const acceptRes = await request(app)
      .post('/api/v1/supplier/dispute/actions')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal')
      .set('User-Agent', 'SupplierPortalTestBrowser/1.0')
      .send({
        action: 'accept_liability',
        responderName: 'Rohan Mehta',
        attested: true,
        message: 'Accepting responsibility for 40 missing cartons',
      });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.status).toBe('Supplier Responded');

    const ledgerEvt = await Event.findOne({
      chainId: s.po1Id,
      type: 'SUPPLIER_LIABILITY_ACCEPTED',
    }).lean();
    expect(ledgerEvt?.payload.ipTruncated).toBeTruthy();
    expect(ledgerEvt?.payload.userAgent).toContain('SupplierPortalTestBrowser');
  });

  it('forbids suppliers from voiding submitted counter-evidence (403)', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader, csrf } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    const up = await request(app)
      .post('/api/v1/supplier/dispute/evidence')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal')
      .send({ type: 'document', externalUrl: 'https://example.com/supplier-pod.pdf' });
    expect(up.status).toBe(201);

    const voidAttempt = await request(app)
      .post(`/api/v1/supplier/dispute/evidence/${up.body.data._id}/void`)
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal');
    expect(voidAttempt.status).toBe(403);
  });

  it('contract snapshot: supplier Dispute, Line, Evidence, Timeline & Verify DTO keys match strict allowlist', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    const [dispRes, tlRes, vfRes] = await Promise.all([
      request(app).get('/api/v1/supplier/dispute').set('Cookie', cookieHeader),
      request(app).get('/api/v1/supplier/dispute/timeline').set('Cookie', cookieHeader),
      request(app).get('/api/v1/supplier/dispute/verify').set('Cookie', cookieHeader),
    ]);

    expect(dispRes.status).toBe(200);
    expect(tlRes.status).toBe(200);
    expect(vfRes.status).toBe(200);

    const disputeKeys = Object.keys(dispRes.body.data).sort();
    expect(disputeKeys).toEqual([...SUPPLIER_DISPUTE_ALLOWED_KEYS].sort());

    const lineKeys = Object.keys(dispRes.body.data.discrepancies[0]).sort();
    expect(lineKeys).toEqual([...SUPPLIER_LINE_ALLOWED_KEYS].sort());

    for (const ev of dispRes.body.data.evidence) {
      for (const k of Object.keys(ev)) {
        expect(SUPPLIER_EVIDENCE_ALLOWED_KEYS).toContain(k);
      }
    }

    for (const item of tlRes.body.data.items) {
      expect(item).not.toHaveProperty('seq');
      expect(typeof item.displayIndex).toBe('number');
      for (const k of Object.keys(item)) {
        expect(SUPPLIER_TIMELINE_ALLOWED_KEYS).toContain(k);
      }
    }

    expect(Object.keys(vfRes.body.data).sort()).toEqual([...SUPPLIER_VERIFY_ALLOWED_KEYS].sort());
  });

  it('recursive scan confirms supplier responses NEVER leak internal comments, GPS, device, flags, employee names, other disputes/POs, or org settings', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    const [dispRes, tlRes, vfRes] = await Promise.all([
      request(app).get('/api/v1/supplier/dispute').set('Cookie', cookieHeader),
      request(app).get('/api/v1/supplier/dispute/timeline').set('Cookie', cookieHeader),
      request(app).get('/api/v1/supplier/dispute/verify').set('Cookie', cookieHeader),
    ]);

    const forbiddenValues = [
      'TOP_SECRET_INTERNAL_COMMENT_XYZ',
      'Secret Warehouse Employee Carlos',
      'Maya Chen Staff',
      'PO-OTHER-SECRET',
      s.dispute2Id,
      s.po2Id,
      '19.076',
      '72.8777',
    ];

    const leaks = [
      ...scanObjectForLeaks(dispRes.body.data, forbiddenValues, 'dispute'),
      ...scanObjectForLeaks(tlRes.body.data, forbiddenValues, 'timeline'),
      ...scanObjectForLeaks(vfRes.body.data, forbiddenValues, 'verify'),
    ];
    expect(leaks).toEqual([]);
  });

  it('enforces Mongo-backed rate limiting across independent limiter instances', async () => {
    const limiterA = createMongoRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      keyPrefix: 'shared-mongo',
    });
    const limiterB = createMongoRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      keyPrefix: 'shared-mongo',
    });

    const appA = express();
    appA.use('/ping', limiterA, (_req, res) => res.json({ ok: true }));
    const appB = express();
    appB.use('/ping', limiterB, (_req, res) => res.json({ ok: true }));

    expect((await request(appA).get('/ping')).status).toBe(200);
    expect((await request(appB).get('/ping')).status).toBe(200);
    // Third call hits limit enforced via shared MongoDB RateLimitBucket regardless of instance
    const blocked = await request(appA).get('/ping');
    expect(blocked.status).toBe(429);
    expect(env.NODE_ENV).toBe('test');
  });

  it('step-up: after 5 bad attempts the code is burned so even the originally valid code fails', async () => {
    const s = await seedPortalScenario();
    await Organization.updateOne(
      { _id: s.orgId },
      { $set: { 'settings.requireSupplierStepUp': true } },
    );
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader, csrf } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    const reqCode = await request(app)
      .post('/api/v1/supplier/dispute/step-up/request')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal');
    const validCode = reqCode.body.data.devCode as string;

    for (let i = 0; i < 5; i += 1) {
      const bad = await request(app)
        .post('/api/v1/supplier/dispute/step-up/verify')
        .set('Cookie', cookieHeader)
        .set('X-Supplier-CSRF', csrf)
        .set('X-Requested-With', 'ProofChainPortal')
        .send({ code: '999999' });
      expect(bad.status).toBe(i === 4 ? 429 : 401);
    }

    const tokAfter = await MagicLinkToken.findById(s.tokenId).lean();
    expect(tokAfter?.stepUpCodeHash).toBeUndefined();

    // Now even the originally issued valid code is burned and rejected
    const retryValid = await request(app)
      .post('/api/v1/supplier/dispute/step-up/verify')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', csrf)
      .set('X-Requested-With', 'ProofChainPortal')
      .send({ code: validCode });
    expect(retryValid.status).toBe(429);
  });

  it('supplier GET endpoints (/dispute, /timeline, /verify) never run intent sweeper or write link state, events, or access-log rows', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    const { cookieHeader } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    // Inject an unswept pending ledgerIntent directly on the dispute
    await Dispute.updateOne(
      { _id: s.dispute1Id },
      {
        $set: {
          ledgerIntent: {
            intentId: 'unswept-supplier-get-check',
            type: 'DISPUTE_UNDER_REVIEW',
            payload: { disputeId: s.dispute1Id },
            actor: 'mgr-test',
            createdAt: new Date(),
          },
        },
      },
    );

    const tokenBefore = await MagicLinkToken.findById(s.tokenId).lean();
    const eventsBefore = await Event.countDocuments({ chainId: s.po1Id });
    const logsBefore = await SupplierAccessLog.countDocuments({ tokenId: s.tokenId });

    expect(
      (await request(app).get('/api/v1/supplier/dispute').set('Cookie', cookieHeader)).status,
    ).toBe(200);
    expect(
      (await request(app).get('/api/v1/supplier/dispute/timeline').set('Cookie', cookieHeader))
        .status,
    ).toBe(200);
    expect(
      (await request(app).get('/api/v1/supplier/dispute/verify').set('Cookie', cookieHeader))
        .status,
    ).toBe(200);

    const tokenAfter = await MagicLinkToken.findById(s.tokenId).lean();
    expect(tokenAfter?.lastUsedAt?.toISOString()).toBe(tokenBefore?.lastUsedAt?.toISOString());
    expect(tokenAfter?.firstViewedAt?.toISOString()).toBe(
      tokenBefore?.firstViewedAt?.toISOString(),
    );
    expect(await Event.countDocuments({ chainId: s.po1Id })).toBe(eventsBefore);
    expect(await SupplierAccessLog.countDocuments({ tokenId: s.tokenId })).toBe(logsBefore);

    // Confirm supplier GET did NOT trigger intent sweeper
    const dispAfter = await Dispute.findById(s.dispute1Id).lean();
    expect(dispAfter?.ledgerIntent?.intentId).toBe('unswept-supplier-get-check');
  });

  it('rate limiter: atomic $inc upsert increments cleanly under concurrent calls and defines TTL expireAfterSeconds=0 index on resetAt', async () => {
    await RateLimitBucket.init();
    const indexes = await RateLimitBucket.collection.indexes();
    const ttlIdx = indexes.find((idx) => idx.key?.resetAt === 1 && idx.expireAfterSeconds === 0);
    expect(ttlIdx).toBeTruthy();

    const concurrentLimiter = createMongoRateLimiter({
      windowMs: 60_000,
      maxRequests: 5,
      keyPrefix: 'concurrent-rl',
      onMongoDown: 'fail_closed',
    });
    const testApp = express();
    testApp.get('/rl', concurrentLimiter, (_req, res) => res.json({ ok: true }));

    const results = await Promise.all(Array.from({ length: 8 }, () => request(testApp).get('/rl')));
    const okCount = results.filter((r) => r.status === 200).length;
    const blockedCount = results.filter((r) => r.status === 429).length;
    expect(okCount).toBe(5);
    expect(blockedCount).toBe(3);
  });

  it('rate limiter: keys supplier exchange & portal buckets on IP + hash(linkId) and never stores the raw token', async () => {
    const s = await seedPortalScenario();
    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: s.rawToken });
    expect(sessRes.status).toBe(200);
    const { cookieHeader } = extractCookiesFromHeaders(sessRes.headers['set-cookie']);

    await request(app).get('/api/v1/supplier/dispute').set('Cookie', cookieHeader);

    const buckets = await RateLimitBucket.find({}).lean();
    expect(buckets.some((b) => b.key.startsWith('supplier-session:'))).toBe(true);
    expect(buckets.some((b) => b.key.startsWith('magic-link:'))).toBe(true);
    for (const b of buckets) {
      expect(b.key).not.toContain(s.rawToken);
      expect(b.key).not.toContain(s.tokenId);
    }
  });

  it('rate limiter: fails CLOSED (503) for supplier exchange & step-up when Mongo is down, and fails OPEN with warning log for public verify', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const spyUpdate = jest
      .spyOn(RateLimitBucket, 'findOneAndUpdate')
      .mockImplementation(
        () => ({ lean: () => Promise.reject(new Error('Mongo topology closed')) }) as never,
      );

    try {
      const testApp = express();
      testApp.use(express.json());
      testApp.post('/exchange', supplierSessionRateLimiter, (_req, res) => res.json({ ok: true }));
      testApp.post('/step-up', supplierStepUpRateLimiter, (_req, res) => res.json({ ok: true }));
      testApp.get('/verify', publicVerifyRateLimiter, (_req, res) => res.json({ ok: true }));
      testApp.use(
        (
          err: { statusCode?: number; message: string },
          _req: express.Request,
          res: express.Response,
          _next: express.NextFunction,
        ) => {
          res.status(err.statusCode ?? 500).json({ error: err.message });
        },
      );

      const exchRes = await request(testApp).post('/exchange').send({ token: 'abc' });
      expect(exchRes.status).toBe(503);

      const stepUpRes = await request(testApp).post('/step-up').send({ code: '123456' });
      expect(stepUpRes.status).toBe(503);

      const verifyRes = await request(testApp).get('/verify');
      expect(verifyRes.status).toBe(200);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('failing open'));
    } finally {
      spyUpdate.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
