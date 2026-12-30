import http from 'http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { createApp } from '../app';
import { Event, MagicLinkToken } from '../models';
import { initSocketIO } from '../sockets';
import { createStructuredNotification } from '../services/notification.service';
import { sha256 } from '../utils/crypto';

describe('ProofChain REST API Integration', () => {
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

  async function setupOrgSupplierUsers() {
    const regRes = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Acme Logistics',
      name: 'Alice Admin',
      email: 'alice@acme.io',
      password: 'Password123!',
    });
    const adminToken = regRes.body.data.token as string;
    const orgId = regRes.body.data.user.orgId as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Apex Components Ltd',
        email: 'claims@apex.io',
        contact: { person: 'Sam Supplier', phone: '+1-555-0100' },
      });
    const supplierId = supRes.body.data._id as string;

    await request(app)
      .post('/api/v1/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Walt Warehouse',
        email: 'walt@acme.io',
        password: 'Password123!',
        role: 'Warehouse',
      });

    await request(app)
      .post('/api/v1/auth/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Mina Manager',
        email: 'mina@acme.io',
        password: 'Password123!',
        role: 'Manager',
      });

    const warehouseLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'walt@acme.io',
      password: 'Password123!',
    });
    const warehouseToken = warehouseLogin.body.data.token as string;

    const managerLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'mina@acme.io',
      password: 'Password123!',
    });
    const managerToken = managerLogin.body.data.token as string;

    return { adminToken, managerToken, warehouseToken, supplierId, orgId };
  }

  async function createBlindPOFixture(
    adminToken: string,
    supplierId: string,
    poNumber = 'PO-BLIND-1',
  ) {
    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber,
        supplierId,
        blindReceiving: true,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-B1', name: 'Blind Item', orderedQty: 500, unitPrice: 200000 }],
      });
    return poRes.body.data._id as string;
  }

  it('enforces RBAC: Warehouse cannot create a PO (403) while Admin can', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();

    const warehouseAttempt = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poNumber: 'PO-RBAC-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Widget', orderedQty: 500, unitPrice: 1000 }],
      });
    expect(warehouseAttempt.status).toBe(403);

    const adminAttempt = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-RBAC-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Widget', orderedQty: 500, unitPrice: 1000 }],
      });
    expect(adminAttempt.status).toBe(201);
  });

  it('executes 500 ordered / 460 received flow with integer INR minor units (40 x 2,000.00 = 80,000.00) and PO ledger verification', async () => {
    const { adminToken, managerToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-9001',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Pump', orderedQty: 500, unitPrice: 200000 }],
      });
    const poId = poRes.body.data._id as string;
    expect(poRes.body.data.totalValue).toBe(100000000); // 500 * 200,000 paise = ₹10,00,000.00

    const shipRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-9001-A',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 460, damagedQty: 0 }],
      });
    expect(shipRes.status).toBe(201);
    expect(shipRes.body.data.shipment.status).toBe('Discrepancy');
    expect(shipRes.body.data.ledgerReceipt.seq).toBe(4);
    expect(shipRes.body.data.ledgerReceipt.hash).toMatch(/^[a-f0-9]{64}$/);

    // Manager sees exact integer minor-unit impact: 40 * 200,000 paise = 8,000,000 paise (₹80,000.00)
    const disputes = await request(app)
      .get('/api/v1/disputes')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(disputes.body.data.items[0].financialImpact).toBe(8000000);

    const verifyRes = await request(app)
      .get(`/api/v1/purchase-orders/${poId}/verify`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data).toMatchObject({
      valid: true,
      brokenAtIndex: null,
      totalEvents: 5,
      acknowledged: false,
    });
  });

  // --- Money precision & Org Price Visibility (warehouseCanSeePrices) ---

  it('rejects non-integer float unitPrice with validation error to prevent floating-point drift', async () => {
    const { adminToken, supplierId } = await setupOrgSupplierUsers();
    const floatAttempt = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-FLOAT-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-F1', name: 'Part', orderedQty: 10, unitPrice: 19.99 }],
      });
    expect(floatAttempt.status).toBe(400);
  });

  it('strips unitPrice, totalValue, and financialImpact for Warehouse when warehouseCanSeePrices is false (default)', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-PRICE-HIDE',
        supplierId,
        blindReceiving: false,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-P1', name: 'Gear', orderedQty: 100, unitPrice: 50000 }],
      });
    const poId = poRes.body.data._id as string;

    const whPo = await request(app)
      .get(`/api/v1/purchase-orders/${poId}`)
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(whPo.status).toBe(200);
    expect(whPo.body.data.lineItems[0].orderedQty).toBe(100);
    expect(whPo.body.data.lineItems[0].unitPrice).toBeUndefined();
    expect(whPo.body.data.totalValue).toBeUndefined();

    const shipRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-PRICE-HIDE',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-P1', receivedQty: 90, damagedQty: 0 }],
      });
    expect(shipRes.body.data.summary.totalFinancialImpact).toBeUndefined();
    expect(shipRes.body.data.dispute.financialImpact).toBeUndefined();

    const whEvents = await request(app)
      .get(`/api/v1/purchase-orders/${poId}/events`)
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(whEvents.status).toBe(200);
    expect(whEvents.body.data[0].payload.totalValue).toBeUndefined();
  });

  it('reveals prices to Warehouse when org setting warehouseCanSeePrices is toggled true', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    await request(app)
      .patch('/api/v1/organization/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ warehouseCanSeePrices: true });

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-PRICE-SHOW',
        supplierId,
        blindReceiving: false,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-P2', name: 'Valve', orderedQty: 50, unitPrice: 100000 }],
      });
    const poId = poRes.body.data._id as string;

    const whPo = await request(app)
      .get(`/api/v1/purchase-orders/${poId}`)
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(whPo.status).toBe(200);
    expect(whPo.body.data.totalValue).toBe(5000000);
    expect(whPo.body.data.lineItems[0].unitPrice).toBe(100000);
  });

  // --- Magic Links & Close Receiving ---

  it('issues opaque magic link (non-JWT, SHA-256 hashed in DB) and never writes raw token to ledger payloads', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();

    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-ML-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Widget', orderedQty: 100, unitPrice: 1000 }],
      });
    const poId = poRes.body.data._id as string;

    const shipRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-ML-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 80, damagedQty: 0 }],
      });
    const disputeId = shipRes.body.data.dispute._id as string;

    const magicRes = await request(app)
      .post(`/api/v1/disputes/${disputeId}/magic-link`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(magicRes.status).toBe(200);
    const rawToken = magicRes.body.data.token as string;
    const tokenId = magicRes.body.data.tokenId as string;

    expect(rawToken.split('.')).toHaveLength(1);
    const stored = await MagicLinkToken.findById(tokenId).lean();
    expect(stored?.tokenHash).toBe(sha256(rawToken));

    const events = await Event.find({ chainId: poId }).lean();
    for (const evt of events) {
      expect(JSON.stringify(evt.payload)).not.toContain(rawToken);
    }
  });

  it('enforces single-dispute and single-shipment scoping on all magic-link routes', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();

    const po1 = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-SC-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Widget', orderedQty: 100, unitPrice: 1000 }],
      });
    const po2 = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-SC-2',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-2', name: 'Gadget', orderedQty: 100, unitPrice: 1000 }],
      });

    const ship1 = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId: po1.body.data._id,
        deliveryNo: 'DEL-SC-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 80, damagedQty: 0 }],
      });
    const ship2 = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId: po2.body.data._id,
        deliveryNo: 'DEL-SC-2',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-2', receivedQty: 80, damagedQty: 0 }],
      });

    const d1Id = ship1.body.data.dispute._id as string;
    const s1Id = ship1.body.data.shipment._id as string;
    const d2Id = ship2.body.data.dispute._id as string;
    const s2Id = ship2.body.data.shipment._id as string;

    const magicRes = await request(app)
      .post(`/api/v1/disputes/${d1Id}/magic-link`)
      .set('Authorization', `Bearer ${adminToken}`);
    const magicToken = magicRes.body.data.token as string;

    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: magicToken });
    expect(sessRes.status).toBe(200);
    const cookiePairs = ((sessRes.headers['set-cookie'] as unknown as string[]) ?? []).map(
      (c) => c.split(';')[0]!,
    );
    const cookieHeader = cookiePairs.join('; ');
    const csrfPair = cookiePairs.find((p) => p.startsWith('proofchain_supplier_csrf='));
    const portalCsrf = csrfPair ? csrfPair.split('=')[1]! : '';

    // Portal session cannot hit internal dispute routes (403) and is scoped strictly to d1/s1
    expect(
      (await request(app).get(`/api/v1/disputes/${d2Id}`).set('Cookie', cookieHeader)).status,
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/disputes/${d1Id}`).set('Cookie', cookieHeader)).status,
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/evidence/shipment/${s2Id}`).set('Cookie', cookieHeader))
        .status,
    ).toBe(403);

    const scopedDispute = await request(app)
      .get('/api/v1/supplier/dispute')
      .set('Cookie', cookieHeader);
    expect(scopedDispute.status).toBe(200);
    expect(scopedDispute.body.data._id).toBe(d1Id);
    expect(d2Id).not.toBe(d1Id);
    expect(s1Id).toBeTruthy();

    const uploadCounter = await request(app)
      .post('/api/v1/supplier/dispute/evidence')
      .set('Cookie', cookieHeader)
      .set('X-Supplier-CSRF', portalCsrf)
      .set('X-Requested-With', 'ProofChainPortal')
      .send({ type: 'document', externalUrl: 'https://example.com/ok.pdf' });
    expect(uploadCounter.status).toBe(201);
  });

  it('revokes magic link and rejects subsequent access with 401', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-REV-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Widget', orderedQty: 100, unitPrice: 1000 }],
      });
    const shipRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId: poRes.body.data._id,
        deliveryNo: 'DEL-REV-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 80, damagedQty: 0 }],
      });
    const disputeId = shipRes.body.data.dispute._id as string;

    const magicRes = await request(app)
      .post(`/api/v1/disputes/${disputeId}/magic-link`)
      .set('Authorization', `Bearer ${adminToken}`);
    const magicToken = magicRes.body.data.token as string;
    const tokenId = magicRes.body.data.tokenId as string;

    const sessRes = await request(app).post('/api/v1/supplier/session').send({ token: magicToken });
    const cookieHeader = ((sessRes.headers['set-cookie'] as unknown as string[]) ?? [])
      .map((c) => c.split(';')[0]!)
      .join('; ');

    const revokeRes = await request(app)
      .post(`/api/v1/disputes/${disputeId}/magic-link/${tokenId}/revoke`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await request(app)
      .get('/api/v1/supplier/dispute')
      .set('Cookie', cookieHeader);
    expect(afterRevoke.status).toBe(401);
  });

  it('rejects expired magic link with 401', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-EXP-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Widget', orderedQty: 100, unitPrice: 1000 }],
      });
    const shipRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId: poRes.body.data._id,
        deliveryNo: 'DEL-EXP-1',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 80, damagedQty: 0 }],
      });
    const disputeId = shipRes.body.data.dispute._id as string;

    const magicRes = await request(app)
      .post(`/api/v1/disputes/${disputeId}/magic-link`)
      .set('Authorization', `Bearer ${adminToken}`);
    const magicToken = magicRes.body.data.token as string;
    const tokenId = magicRes.body.data.tokenId as string;

    await MagicLinkToken.updateOne(
      { _id: tokenId },
      { $set: { expiresAt: new Date(Date.now() - 60 * 1000) } },
    );

    const expiredRes = await request(app)
      .post('/api/v1/supplier/session')
      .send({ token: magicToken });
    expect(expiredRes.status).toBe(401);
  });

  it('closes PO receiving idempotently via API and rejects subsequent shipments with 409', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-CLS-1',
        supplierId,
        expectedDeliveryDate: '2026-12-20T00:00:00.000Z',
        lineItems: [{ sku: 'SKU-1', name: 'Widget', orderedQty: 500, unitPrice: 1000 }],
      });
    const poId = poRes.body.data._id as string;

    const c1 = await request(app)
      .post(`/api/v1/purchase-orders/${poId}/close-receiving`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ notes: 'Closing early' });
    expect(c1.status).toBe(200);
    expect(c1.body.data.po.status).toBe('Closed');
    expect(c1.body.data.dispute.financialImpact).toBe(500000);

    const c2 = await request(app)
      .post(`/api/v1/purchase-orders/${poId}/close-receiving`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(c2.status).toBe(200);
    expect(c2.body.data.alreadyClosed).toBe(true);

    const lateShip = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-CLS-LATE',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-1', receivedQty: 500, damagedQty: 0 }],
      });
    expect(lateShip.status).toBe(409);
  });

  // --- Split Registration Tests (1 named test per scenario) ---

  it('register: rejects client-supplied role with 400 validation error', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Bad Co',
      name: 'Mallory',
      email: 'mallory@bad.io',
      password: 'Password123!',
      role: 'Warehouse',
    });
    expect(res.status).toBe(400);
  });

  it('register: rejects client-supplied orgId with 400 validation error', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Bad Co 2',
      name: 'Mallory',
      email: 'mallory2@bad.io',
      password: 'Password123!',
      orgId: new mongoose.Types.ObjectId().toString(),
    });
    expect(res.status).toBe(400);
  });

  it('register: creating a new org assigns first user as Admin and defaults currency to INR', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Bharat Components',
      name: 'Priya Admin',
      email: 'priya@bharat.io',
      password: 'Password123!',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.role).toBe('Admin');
    expect(reg.body.data.user.currency).toBe('INR');
    expect(reg.body.data.user.warehouseCanSeePrices).toBe(false);
  });

  it('register: joins an existing org ONLY with an admin-issued inviteToken', async () => {
    const { adminToken, orgId } = await setupOrgSupplierUsers();
    const inv = await request(app)
      .post('/api/v1/auth/invite-token')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'ravi@acme.io', role: 'Warehouse' });
    expect(inv.status).toBe(201);

    const joinRes = await request(app).post('/api/v1/auth/register').send({
      inviteToken: inv.body.data.inviteToken,
      name: 'Ravi Receiver',
      email: 'ravi@acme.io',
      password: 'Password123!',
    });
    expect(joinRes.status).toBe(201);
    expect(joinRes.body.data.user.role).toBe('Warehouse');
    expect(joinRes.body.data.user.orgId).toBe(orgId);
  });

  // --- Split Cookie / CSRF / Refresh Tests (1 named test per scenario) ---

  it('auth cookies: sets httpOnly SameSite=Lax refresh cookie and readable CSRF cookie', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Cookie Org 1',
      name: 'Admin',
      email: 'c1@test.io',
      password: 'Password123!',
    });
    const setCookies = reg.headers['set-cookie'] as unknown as string[];
    expect(
      setCookies.some(
        (c) =>
          c.includes('proofchain_refresh=') && c.includes('HttpOnly') && c.includes('SameSite=Lax'),
      ),
    ).toBe(true);
    expect(setCookies.some((c) => c.startsWith('proofchain_csrf='))).toBe(true);
  });

  it('auth refresh: enforces CSRF double-submit header (rejects missing header with 403)', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Cookie Org 2',
      name: 'Admin',
      email: 'c2@test.io',
      password: 'Password123!',
    });
    const setCookies = reg.headers['set-cookie'] as unknown as string[];
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');

    const missingCsrf = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookieHeader);
    expect(missingCsrf.status).toBe(403);
  });

  it('auth refresh: rotates refresh token when valid CSRF header and refresh cookie are provided', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Cookie Org 3',
      name: 'Admin',
      email: 'c3@test.io',
      password: 'Password123!',
    });
    const setCookies = reg.headers['set-cookie'] as unknown as string[];
    const csrfToken = setCookies
      .find((c) => c.startsWith('proofchain_csrf='))!
      .split(';')[0]!
      .split('=')[1]!;
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');

    const refreshed = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.token).toBeTruthy();

    // Replaying the superseded refresh cookie returns 401
    const replayOld = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken);
    expect(replayOld.status).toBe(401);
  });

  it('auth logout: revokes refresh token in DB so subsequent /refresh returns 401', async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Cookie Org 4',
      name: 'Admin',
      email: 'c4@test.io',
      password: 'Password123!',
    });
    const setCookies = reg.headers['set-cookie'] as unknown as string[];
    const csrfToken = setCookies
      .find((c) => c.startsWith('proofchain_csrf='))!
      .split(';')[0]!
      .split('=')[1]!;
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken);
    expect(logoutRes.status).toBe(200);

    const afterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken);
    expect(afterLogout.status).toBe(401);
  });

  // --- Blind-Mode Leak Sweep (1 named test per surface) ---

  it('blind sweep [PO list & search]: strips orderedQty/prices and masks status as In Receiving for Warehouse', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poId = await createBlindPOFixture(adminToken, supplierId, 'PO-BLIND-LIST');

    // Submit a partial delivery so DB PO status becomes 'Partially Received'
    await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-BL-PARTIAL',
        isFinalDelivery: false,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 100, damagedQty: 0 }],
      });

    const whList = await request(app)
      .get('/api/v1/purchase-orders?search=PO-BLIND-LIST')
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(whList.status).toBe(200);
    const po = whList.body.data.items[0];
    expect(po.effectiveBlindReceiving).toBe(true);
    expect(po.status).toBe('In Receiving'); // Never reveals 'Partially Received' or 'Received'
    expect(po.totalValue).toBeUndefined();
    expect(po.lineItems[0].orderedQty).toBeUndefined();
    expect(po.lineItems[0].unitPrice).toBeUndefined();
  });

  it('blind sweep [PO detail]: masks Received status as In Receiving and hides orderedQty & prices for Warehouse', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poId = await createBlindPOFixture(adminToken, supplierId, 'PO-BLIND-DETAIL');

    await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-BL-MATCH',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 500, damagedQty: 0 }],
      });

    const whDetail = await request(app)
      .get(`/api/v1/purchase-orders/${poId}`)
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(whDetail.status).toBe(200);
    expect(whDetail.body.data.status).toBe('In Receiving');
    expect(whDetail.body.data.totalValue).toBeUndefined();
    expect(whDetail.body.data.lineItems[0].orderedQty).toBeUndefined();
  });

  it('blind sweep [shipment submit & list]: strips summary, dispute, and shipment status for Warehouse', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poId = await createBlindPOFixture(adminToken, supplierId, 'PO-BLIND-SHIP');

    const submitRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-BL-SHORT',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 460, damagedQty: 0 }],
      });
    expect(submitRes.status).toBe(201);
    expect(submitRes.body.data.blindSubmitted).toBe(true);
    expect(submitRes.body.data.shipment.status).toBe('Pending Verification');
    expect(submitRes.body.data.summary).toBeUndefined();
    expect(submitRes.body.data.dispute).toBeUndefined();

    const listRes = await request(app)
      .get(`/api/v1/shipments?poId=${poId}`)
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(listRes.body.data.items[0].status).toBe('Pending Verification');
    expect(listRes.body.data.items[0].poId.status).toBe('In Receiving');
    expect(listRes.body.data.items[0].poId.totalValue).toBeUndefined();
  });

  it('blind sweep [409/422 error messages]: never leaks ordered quantities or discrepancy in error responses', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poId = await createBlindPOFixture(adminToken, supplierId, 'PO-BLIND-ERR');

    // Submit with idempotency key, then replay with mismatched payload (422)
    const draftRes = await request(app)
      .post('/api/v1/shipments/draft')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({ poId });
    const draftId = draftRes.body.data.shipment._id as string;

    const validPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const snap100 = { poId, lineItems: [{ sku: 'SKU-B1', receivedQty: 100, damagedQty: 0 }] };
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        shipmentId: draftId,
        role: 'receiver',
        imageBase64: validPng,
        countSnapshot: snap100,
      });
    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({ shipmentId: draftId, role: 'driver', imageBase64: validPng, countSnapshot: snap100 });

    await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        deliveryNo: 'DEL-ERR-1',
        idempotencyKey: 'blind-idem-key-1234',
        isFinalDelivery: false,
        lowPhotoReason: 'Camera charging at receiving bay 2',
        lineItems: [{ sku: 'SKU-B1', receivedQty: 100, damagedQty: 0 }],
      });

    const err422 = await request(app)
      .post(`/api/v1/shipments/${draftId}/submit`)
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        deliveryNo: 'DEL-ERR-1',
        idempotencyKey: 'blind-idem-key-1234',
        isFinalDelivery: false,
        lowPhotoReason: 'Camera charging at receiving bay 2',
        lineItems: [{ sku: 'SKU-B1', receivedQty: 200, damagedQty: 0 }],
      });
    expect(err422.status).toBe(422);
    expect(JSON.stringify(err422.body)).not.toMatch(/500|orderedQty|discrepancy|400 short/i);

    await request(app)
      .post(`/api/v1/purchase-orders/${poId}/close-receiving`)
      .set('Authorization', `Bearer ${adminToken}`);

    const err409 = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-ERR-2',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 100, damagedQty: 0 }],
      });
    expect(err409.status).toBe(409);
    expect(JSON.stringify(err409.body)).not.toMatch(/500|orderedQty|discrepancy/i);
  });

  it('blind sweep [disputes & ledger events]: hides blind disputes and returns 403 on PO & shipment ledger events for Warehouse', async () => {
    const { adminToken, managerToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poId = await createBlindPOFixture(adminToken, supplierId, 'PO-BLIND-DISP');

    const submitRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId,
        deliveryNo: 'DEL-BL-DISP',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 460, damagedQty: 0 }],
      });
    const shipmentId = submitRes.body.data.shipment._id as string;

    const whDisputes = await request(app)
      .get('/api/v1/disputes')
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(whDisputes.status).toBe(403);

    const mgrDisputes = await request(app)
      .get('/api/v1/disputes')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrDisputes.body.data.items).toHaveLength(1);
    const disputeId = mgrDisputes.body.data.items[0]._id as string;

    expect(
      (
        await request(app)
          .get(`/api/v1/disputes/${disputeId}`)
          .set('Authorization', `Bearer ${warehouseToken}`)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/v1/purchase-orders/${poId}/events`)
          .set('Authorization', `Bearer ${warehouseToken}`)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/v1/shipments/${shipmentId}/events`)
          .set('Authorization', `Bearer ${warehouseToken}`)
      ).status,
    ).toBe(403);
  });

  it('blind sweep [Socket.io payloads]: redacts shipment:reconciled and never emits dispute:created to Warehouse sockets', async () => {
    const { adminToken, managerToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poId = await createBlindPOFixture(adminToken, supplierId, 'PO-BLIND-SOCK');

    const server = http.createServer(app);
    initSocketIO(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    let mgrSocket: Socket | null = null;
    let whSocket: Socket | null = null;

    try {
      mgrSocket = ioClient(`http://127.0.0.1:${port}`, {
        auth: { token: managerToken },
        transports: ['websocket'],
      });
      whSocket = ioClient(`http://127.0.0.1:${port}`, {
        auth: { token: warehouseToken },
        transports: ['websocket'],
      });

      await Promise.all([
        new Promise<void>((resolve) => mgrSocket!.on('connect', resolve)),
        new Promise<void>((resolve) => whSocket!.on('connect', resolve)),
      ]);

      const mgrReconciledPromise = new Promise<Record<string, unknown>>((resolve) =>
        mgrSocket!.once('shipment:reconciled', resolve),
      );
      const mgrDisputePromise = new Promise<Record<string, unknown>>((resolve) =>
        mgrSocket!.once('dispute:created', resolve),
      );
      const whReconciledPromise = new Promise<Record<string, unknown>>((resolve) =>
        whSocket!.once('shipment:reconciled', resolve),
      );

      let whDisputeEventReceived = false;
      whSocket.on('dispute:created', () => {
        whDisputeEventReceived = true;
      });
      whSocket.on('dispute:updated', () => {
        whDisputeEventReceived = true;
      });

      await request(app)
        .post('/api/v1/shipments')
        .set('Authorization', `Bearer ${warehouseToken}`)
        .send({
          poId,
          deliveryNo: 'DEL-SOCK-1',
          isFinalDelivery: true,
          lineItems: [{ sku: 'SKU-B1', receivedQty: 460, damagedQty: 0 }],
        });

      const [mgrRec, mgrDisp, whRec] = await Promise.all([
        mgrReconciledPromise,
        mgrDisputePromise,
        whReconciledPromise,
      ]);

      expect(mgrRec.status).toBe('Discrepancy');
      expect(mgrRec.disputeId).toBeTruthy();
      expect(mgrDisp.financialImpact).toBe(8000000);

      // Warehouse receives redacted neutral status and ZERO dispute events
      expect(whRec.status).toBe('Pending Verification');
      expect(whRec.disputeId).toBeUndefined();
      expect(whRec.financialImpact).toBeUndefined();

      await new Promise((r) => setTimeout(r, 150));
      expect(whDisputeEventReceived).toBe(false);
    } finally {
      mgrSocket?.disconnect();
      whSocket?.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('delivers full dispute:created payload to same-org Manager sockets while Warehouse receives nothing', async () => {
    const { adminToken, managerToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-POS-SOCK',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        blindReceiving: false,
        lineItems: [{ sku: 'SKU-P1', name: 'Bearing', orderedQty: 500, unitPrice: 200000 }],
      });
    const poId = poRes.body.data._id as string;

    const server = http.createServer(app);
    initSocketIO(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    let mgrSocket: Socket | null = null;
    let whSocket: Socket | null = null;

    try {
      mgrSocket = ioClient(`http://127.0.0.1:${port}`, {
        auth: { token: managerToken },
        transports: ['websocket'],
      });
      whSocket = ioClient(`http://127.0.0.1:${port}`, {
        auth: { token: warehouseToken },
        transports: ['websocket'],
      });

      await Promise.all([
        new Promise<void>((resolve) => mgrSocket!.on('connect', resolve)),
        new Promise<void>((resolve) => whSocket!.on('connect', resolve)),
      ]);

      const mgrDisputePromise = new Promise<Record<string, unknown>>((resolve) =>
        mgrSocket!.once('dispute:created', resolve),
      );
      let whDisputeCount = 0;
      whSocket.on('dispute:created', () => {
        whDisputeCount += 1;
      });

      await request(app)
        .post('/api/v1/shipments')
        .set('Authorization', `Bearer ${warehouseToken}`)
        .send({
          poId,
          deliveryNo: 'DEL-POS-SOCK-1',
          isFinalDelivery: true,
          lineItems: [{ sku: 'SKU-P1', receivedQty: 460, damagedQty: 0 }],
        });

      const payload = await mgrDisputePromise;
      expect(payload.poId).toBe(poId);
      expect(payload.disputeId).toBeTruthy();
      expect(payload.financialImpact).toBe(8000000);
      expect(payload.status).toBe('Open');

      await new Promise((r) => setTimeout(r, 150));
      expect(whDisputeCount).toBe(0);
    } finally {
      mgrSocket?.disconnect();
      whSocket?.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('ratio leak sweep [PO list]: omits fillRatio, fulfillmentPercentage, fulfillmentSummary, and orderedQty for Warehouse', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const blindPoId = await createBlindPOFixture(adminToken, supplierId, 'PO-RATIO-BLIND');
    await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-RATIO-NORM',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        blindReceiving: false,
        lineItems: [{ sku: 'SKU-R1', name: 'Bolt', orderedQty: 100, unitPrice: 1000 }],
      });
    await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId: blindPoId,
        deliveryNo: 'DEL-R-LIST',
        isFinalDelivery: false,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 50, damagedQty: 0 }],
      });

    const listRes = await request(app)
      .get('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(listRes.status).toBe(200);
    const listJson = JSON.stringify(listRes.body);
    expect(listJson).not.toMatch(/fillRatio|fulfillmentPercentage|fulfillmentSummary/);
    const blindItem = listRes.body.data.items.find(
      (i: { poNumber: string }) => i.poNumber === 'PO-RATIO-BLIND',
    );
    expect(blindItem.lineItems[0].orderedQty).toBeUndefined();
  });

  it('ratio leak sweep [PO detail]: omits fillRatio, fulfillmentPercentage, and fulfillmentSummary on both blind PO and prices-hidden PO for Warehouse', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const blindPoId = await createBlindPOFixture(adminToken, supplierId, 'PO-RATIO-DET-BL');
    const normalRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-RATIO-DET-NORM',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        blindReceiving: false,
        lineItems: [{ sku: 'SKU-R2', name: 'Washer', orderedQty: 100, unitPrice: 1000 }],
      });
    const normalPoId = normalRes.body.data._id as string;

    const blindDetail = await request(app)
      .get(`/api/v1/purchase-orders/${blindPoId}`)
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(blindDetail.status).toBe(200);
    expect(JSON.stringify(blindDetail.body)).not.toMatch(
      /fillRatio|fulfillmentPercentage|fulfillmentSummary|orderedQty|orderedUnits/,
    );

    const normalDetail = await request(app)
      .get(`/api/v1/purchase-orders/${normalPoId}`)
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(normalDetail.status).toBe(200);
    expect(JSON.stringify(normalDetail.body)).not.toMatch(
      /fillRatio|fulfillmentPercentage|fulfillmentSummary/,
    );
  });

  it('ratio leak sweep [Shipments]: omits fillRatio, fulfillmentPercentage, fulfillmentSummary, and orderedQty across submit and list for Warehouse', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const blindPoId = await createBlindPOFixture(adminToken, supplierId, 'PO-RATIO-SHIP');

    const submitRes = await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId: blindPoId,
        deliveryNo: 'DEL-R-SHIP',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 400, damagedQty: 0 }],
      });
    expect(submitRes.status).toBe(201);
    expect(JSON.stringify(submitRes.body)).not.toMatch(
      /fillRatio|fulfillmentPercentage|fulfillmentSummary|orderedQty/,
    );

    const shipId = submitRes.body.data.shipment._id as string;
    const [listRes, detailRes] = await Promise.all([
      request(app)
        .get(`/api/v1/shipments?poId=${blindPoId}`)
        .set('Authorization', `Bearer ${warehouseToken}`),
      request(app)
        .get(`/api/v1/shipments/${shipId}`)
        .set('Authorization', `Bearer ${warehouseToken}`),
    ]);
    expect(JSON.stringify(listRes.body)).not.toMatch(
      /fillRatio|fulfillmentPercentage|fulfillmentSummary|orderedQty/,
    );
    expect(JSON.stringify(detailRes.body)).not.toMatch(
      /fillRatio|fulfillmentPercentage|fulfillmentSummary|orderedQty/,
    );
  });

  it('ratio leak sweep [Dashboard/Analytics]: denies Warehouse analytics overview (403) and keeps dashboard KPI queries free of fillRatio and orderedQty', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    await createBlindPOFixture(adminToken, supplierId, 'PO-RATIO-DASH');

    const analyticsRes = await request(app)
      .get('/api/v1/analytics/overview')
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(analyticsRes.status).toBe(403);

    const [poDashRes, shipDashRes] = await Promise.all([
      request(app)
        .get('/api/v1/purchase-orders?page=1&limit=5')
        .set('Authorization', `Bearer ${warehouseToken}`),
      request(app)
        .get('/api/v1/shipments?page=1&limit=5')
        .set('Authorization', `Bearer ${warehouseToken}`),
    ]);
    expect(JSON.stringify({ po: poDashRes.body, sh: shipDashRes.body })).not.toMatch(
      /fillRatio|fulfillmentPercentage|fulfillmentSummary|orderedQty/,
    );
  });

  it('ratio leak sweep [Notifications]: omits fillRatio, fulfillmentPercentage, and orderedQty from Warehouse notification feed', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const blindPoId = await createBlindPOFixture(adminToken, supplierId, 'PO-RATIO-NTF');
    await request(app)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${warehouseToken}`)
      .send({
        poId: blindPoId,
        deliveryNo: 'DEL-R-NTF',
        isFinalDelivery: true,
        lineItems: [{ sku: 'SKU-B1', receivedQty: 400, damagedQty: 0 }],
      });

    const notifRes = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${warehouseToken}`);
    expect(notifRes.status).toBe(200);
    expect(JSON.stringify(notifRes.body)).not.toMatch(
      /fillRatio|fulfillmentPercentage|fulfillmentSummary|orderedQty/,
    );
  });

  it('ratio leak sweep [Socket.io payloads]: omits fillRatio, fulfillmentPercentage, and orderedQty from Warehouse socket emits', async () => {
    const { adminToken, warehouseToken, supplierId } = await setupOrgSupplierUsers();
    const blindPoId = await createBlindPOFixture(adminToken, supplierId, 'PO-RATIO-SOCK');

    const server = http.createServer(app);
    initSocketIO(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    const whSocket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: warehouseToken },
      transports: ['websocket'],
    });
    const receivedEvents: unknown[] = [];
    whSocket.on('shipment:reconciled', (p) => receivedEvents.push(p));
    whSocket.on('notification:new', (p) => receivedEvents.push(p));

    try {
      await new Promise<void>((resolve) => whSocket.on('connect', resolve));
      await request(app)
        .post('/api/v1/shipments')
        .set('Authorization', `Bearer ${warehouseToken}`)
        .send({
          poId: blindPoId,
          deliveryNo: 'DEL-R-SOCK',
          isFinalDelivery: true,
          lineItems: [{ sku: 'SKU-B1', receivedQty: 420, damagedQty: 0 }],
        });
      await new Promise((r) => setTimeout(r, 120));
      expect(receivedEvents.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(receivedEvents)).not.toMatch(
        /fillRatio|fulfillmentPercentage|fulfillmentSummary|orderedQty/,
      );
    } finally {
      whSocket.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('H.1 #6a: Socket.io handshake rejects unauthenticated clients cleanly', async () => {
    const server = http.createServer(app);
    initSocketIO(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    const unauthSocket = ioClient(`http://127.0.0.1:${port}`, {
      transports: ['polling'],
      reconnection: false,
    });

    try {
      const errMsg = await new Promise<string>((resolve) => {
        unauthSocket.on('connect_error', (err) => resolve(err.message));
        unauthSocket.on('connect', () => resolve('CONNECTED_UNEXPECTEDLY'));
      });
      expect(errMsg).toMatch(/Unauthorized/i);
    } finally {
      unauthSocket.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('H.1 #6b: authenticated Manager socket updates notifications cleanly over HTTP long-polling fallback', async () => {
    const { orgId, managerToken, supplierId } = await setupOrgSupplierUsers();
    const server = http.createServer(app);
    initSocketIO(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;

    const mgrSocket = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: managerToken },
      transports: ['polling'],
      upgrade: false,
      reconnection: false,
    });

    try {
      await new Promise<void>((resolve, reject) => {
        mgrSocket.on('connect', () => resolve());
        mgrSocket.on('connect_error', reject);
      });
      expect(mgrSocket.io.engine.transport.name).toBe('polling');

      const receivedPromise = new Promise<Record<string, unknown>>((resolve) => {
        mgrSocket.on('notification:new', (payload: Record<string, unknown>) => resolve(payload));
      });

      await createStructuredNotification({
        orgId,
        targetRoles: ['Manager'],
        type: 'DISPUTE_OPENED',
        poId: supplierId,
      });

      const received = await receivedPromise;
      expect(received.type).toBe('DISPUTE_OPENED');
    } finally {
      mgrSocket.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
