import crypto from 'crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Writable } from 'stream';
import request from 'supertest';
import { createApp } from '../app';
import { env } from '../config/env';
import { reportTrackedError, setTestErrorTrackerHook } from '../config/logger';
import { MIGRATIONS, runMigrations } from '../migrations/runner';
import {
  Dispute,
  DistributedLock,
  Migration,
  Organization,
  PurchaseOrder,
  Supplier,
  User,
} from '../models';
import { bootstrapInitialAdmin } from '../scripts/bootstrapAdmin';
import { runRestoreDrill } from '../scripts/restoreDrill';
import {
  setTestAnchorKeyOverride,
  setTestRfc3161Provider,
  triggerOrgAnchor,
} from '../services/anchor.service';
import { appendEvent } from '../services/ledger.service';
import { releaseProcessLeasesOnShutdown } from '../services/scheduler.service';
import { recordIntegrityFailureDetected } from '../services/security.service';
import { buildMockTimeStampResp, createMockTsaAuthority } from './fixtures/rfc3161TestFixture';

describe('Checkpoint C2 & C3: Operations Logging, Migrations, Health/Readiness, Graceful Lock Release & Restore Drill', () => {
  let mongoServer: MongoMemoryServer;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });

  afterAll(async () => {
    setTestErrorTrackerHook(null);
    setTestAnchorKeyOverride(null);
    setTestRfc3161Provider(null);
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(async () => {
    setTestErrorTrackerHook(null);
    const cols = await mongoose.connection.db!.listCollections().toArray();
    for (const c of cols) {
      await mongoose.connection.db!.collection(c.name).deleteMany({});
    }
  });

  it('C2: pino JSON logger attaches X-Request-Id and redacts authorization tokens, cookies, emails, and query tokens', async () => {
    const lines: string[] = [];
    const memStream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const loggedApp = createApp({ httpLoggerDestination: memStream });

    const secretToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.topsecret.payloadsig';
    const secretCookie = 'proofchain_refresh=super_secret_cookie_value_987';
    const res = await request(loggedApp)
      .get('/api/v1/auth/me?token=magic_raw_token_should_redact&email=leak@example.com')
      .set('Authorization', `Bearer ${secretToken}`)
      .set('Cookie', secretCookie)
      .set('X-Request-Id', 'req-trace-abc-12345');

    expect(res.headers['x-request-id']).toBe('req-trace-abc-12345');
    await new Promise((r) => setTimeout(r, 30));

    const joinedLogs = lines.join('\n');
    expect(joinedLogs.length).toBeGreaterThan(20);
    expect(joinedLogs).toContain('req-trace-abc-12345');
    expect(joinedLogs).not.toContain(secretToken);
    expect(joinedLogs).not.toContain('super_secret_cookie_value_987');
    expect(joinedLogs).not.toContain('magic_raw_token_should_redact');
  });

  it('C2: optional error tracking reporter scrubs Bearer tokens, cookies, emails, and magic tokens identically to Pino', () => {
    const captured: Array<Record<string, unknown>> = [];
    setTestErrorTrackerHook((payload) => captured.push(payload));

    const prevFlag = env.ERROR_TRACKING_ENABLED;
    env.ERROR_TRACKING_ENABLED = true;
    try {
      reportTrackedError(
        new Error(
          'Auth failed for user alice@vendor.com with Bearer jwt.abc.xyz and #token=raw123',
        ),
        {
          authorization: 'Bearer secret-token',
          cookie: 'proofchain_refresh=cookieval',
          email: 'bob@buyer.com',
          nested: { magicToken: 'raw-magic-token' },
        },
      );
      expect(captured).toHaveLength(1);
      const serialized = JSON.stringify(captured[0]);
      expect(serialized).not.toContain('alice@vendor.com');
      expect(serialized).not.toContain('bob@buyer.com');
      expect(serialized).not.toContain('jwt.abc.xyz');
      expect(serialized).not.toContain('raw123');
      expect(serialized).not.toContain('secret-token');
      expect(serialized).not.toContain('cookieval');
      expect(serialized).not.toContain('raw-magic-token');
    } finally {
      env.ERROR_TRACKING_ENABLED = prevFlag;
    }
  });

  it('C2: versioned migrations runner supports --dry-run (non-mutating), persists applied versions, and is idempotent on re-run', async () => {
    const org = await Organization.create({ name: 'MigOrg', slug: `mig-${Date.now()}` });
    const sup = await Supplier.create({
      orgId: org._id,
      name: 'MigSup',
      email: 'mig@sup.test',
      contact: { person: 'Mig Contact', phone: '+91-9999999999' },
    });
    const po = await PurchaseOrder.create({
      orgId: org._id,
      poNumber: 'PO-MIG-1',
      supplierId: sup._id,
      createdBy: new mongoose.Types.ObjectId(),
      expectedDeliveryDate: new Date(),
      lineItems: [{ sku: 'SKU-M', name: 'Seal', orderedQty: 10, unitPrice: 500 }],
      totalValue: 5000,
    });
    await Dispute.collection.insertOne({
      orgId: org._id,
      poId: po._id,
      shipmentId: new mongoose.Types.ObjectId(),
      status: 'Resolved',
      reason: 'Shortage',
      financialImpact: 500,
      slaDeadline: new Date(),
      resolution: { type: 'credit_note', amount: 500, resolvedAt: new Date() },
      discrepancies: [],
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 1. Dry-run previews both migrations without modifying Dispute or inserting into migrations collection
    const dryRes = await runMigrations({ dryRun: true });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.applied.map((m) => m.version)).toEqual(MIGRATIONS.map((m) => m.version));
    expect(await Migration.countDocuments()).toBe(0);
    const untouchedDispute = await Dispute.collection.findOne({ poId: po._id });
    expect((untouchedDispute?.resolution as Record<string, unknown>)?.faultParty).toBeUndefined();

    // 2. Real run applies migrations and backfills faultParty='unattributed'
    const firstRun = await runMigrations({ dryRun: false });
    expect(firstRun.dryRun).toBe(false);
    expect(firstRun.applied).toHaveLength(MIGRATIONS.length);
    expect(await Migration.countDocuments()).toBe(MIGRATIONS.length);
    const migratedDispute = await Dispute.collection.findOne({ poId: po._id });
    expect((migratedDispute?.resolution as Record<string, unknown>)?.faultParty).toBe(
      'unattributed',
    );

    // 3. Re-run skips already-applied versions idempotently
    const secondRun = await runMigrations({ dryRun: false });
    expect(secondRun.applied).toHaveLength(0);
    expect(secondRun.skipped).toHaveLength(MIGRATIONS.length);
  });

  it('C2: /healthz and /readyz return clean probe payloads without leaking versions, secrets, or internal hostnames', async () => {
    const app = createApp();
    await DistributedLock.create({
      name: 'sla-scheduler',
      owner: 'worker-internal-host-01',
      fence: 3,
      expiresAt: new Date(Date.now() + 30_000),
    });

    const healthz = await request(app).get('/healthz');
    expect(healthz.status).toBe(200);
    expect(healthz.body).toEqual({ status: 'ok', service: 'proofchain-api' });

    const readyz = await request(app).get('/readyz');
    expect(readyz.status).toBe(200);
    expect(readyz.body.status).toBe('ready');
    expect(readyz.body.checks.mongodb).toBe('ok');
    expect(readyz.body.checks.schedulerLease).toEqual({ active: true });
    expect(typeof readyz.body.checks.anchorProvider.signingKeyConfigured).toBe('boolean');

    const serialized = JSON.stringify({ h: healthz.body, r: readyz.body });
    expect(serialized).not.toContain('worker-internal-host-01');
    expect(serialized).not.toContain(env.LEDGER_SECRET);
    expect(serialized).not.toContain(env.JWT_SECRET);
    expect(serialized).not.toContain('mongodb://');
  });

  it('C3: restore drill dumps collections, restores into fresh DB, and verifies PO chains, anchors & security_events', async () => {
    const tsa = createMockTsaAuthority();
    const { publicKey: publicKeyPem, privateKey: privateKeyPem } = crypto.generateKeyPairSync(
      'ed25519',
      {
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      },
    );
    setTestAnchorKeyOverride({ keyId: 'drill-k1', privateKeyPem, publicKeyPem });
    setTestRfc3161Provider(
      async ({ rootBytes, nonceBytes }) =>
        buildMockTimeStampResp({
          rootBytes,
          nonceBytes,
          certPem: tsa.validTsaCertPem,
          key: tsa.validTsaKey,
          caCertPem: tsa.rootCaCertPem,
          genTime: new Date('2026-06-15T12:00:00Z'),
        }),
      [tsa.rootCaCertPem],
    );

    try {
      const org = await Organization.create({ name: 'DrillOrg', slug: `drill-${Date.now()}` });
      const user = await User.create({
        orgId: org._id,
        name: 'Drill Admin',
        email: 'drill@org.test',
        passwordHash: 'hash',
        role: 'Admin',
      });
      const sup = await Supplier.create({
        orgId: org._id,
        name: 'DrillSup',
        email: 'sup@drill.test',
        contact: { person: 'Drill Contact', phone: '+91-9000000000' },
      });
      const po = await PurchaseOrder.create({
        orgId: org._id,
        poNumber: 'PO-DRILL-1',
        supplierId: sup._id,
        createdBy: user._id,
        expectedDeliveryDate: new Date(),
        lineItems: [{ sku: 'SKU-D', name: 'Pipe', orderedQty: 50, unitPrice: 1000 }],
        totalValue: 50000,
      });
      await appendEvent({
        orgId: org._id.toString(),
        chainId: po._id.toString(),
        type: 'PO_CREATED',
        actor: user._id.toString(),
        payload: { poNumber: 'PO-DRILL-1' },
      });
      await triggerOrgAnchor({ orgId: org._id.toString(), provider: 'rfc3161' });
      await recordIntegrityFailureDetected({
        orgId: org._id.toString(),
        poId: po._id.toString(),
        brokenAtIndex: 99,
        reason: 'Synthetic drill test record',
      });

      // Clean restore drill passes
      const passDrill = await runRestoreDrill({
        sourceUri: mongoServer.getUri(),
        tamperMode: 'none',
      });
      expect(passDrill.failures).toEqual([]);
      expect(passDrill.ok).toBe(true);
      expect(passDrill.verifiedPoCount).toBe(1);
      expect(passDrill.verifiedAnchorCount).toBe(1);
      expect(passDrill.securityEventsValid).toBe(true);
      expect(passDrill.failures).toEqual([]);

      // Reconnect after drill & assert tampered event dump fails restore drill explicitly
      await mongoose.connect(mongoServer.getUri());
      const failEventDrill = await runRestoreDrill({
        sourceUri: mongoServer.getUri(),
        tamperMode: 'ledger_event',
      });
      expect(failEventDrill.ok).toBe(false);
      expect(failEventDrill.failures.some((f) => f.includes('verifyChain failed'))).toBe(true);

      // Tampered security_events dump also fails restore drill
      await mongoose.connect(mongoServer.getUri());
      const failSecDrill = await runRestoreDrill({
        sourceUri: mongoServer.getUri(),
        tamperMode: 'security_event',
      });
      expect(failSecDrill.ok).toBe(false);
      expect(failSecDrill.securityEventsValid).toBe(false);

      // Tampered anchor_batch dump also fails restore drill
      await mongoose.connect(mongoServer.getUri());
      const failAnchorDrill = await runRestoreDrill({
        sourceUri: mongoServer.getUri(),
        tamperMode: 'anchor_batch',
      });
      expect(failAnchorDrill.ok).toBe(false);
      expect(failAnchorDrill.failures.some((f) => f.includes('verifyAnchorForPO failed'))).toBe(
        true,
      );
      await mongoose.connect(mongoServer.getUri());
    } finally {
      tsa.cleanup();
    }
  });

  it('C2: graceful shutdown helper releases distributed scheduler locks owned by this process', async () => {
    await DistributedLock.create({
      name: 'sla-scheduler',
      owner: `boot-${process.pid}`,
      fence: 5,
      expiresAt: new Date(Date.now() + 30_000),
    });
    const released = await releaseProcessLeasesOnShutdown();
    expect(released).toBe(1);
    const after = await DistributedLock.findOne({ name: 'sla-scheduler' }).lean();
    expect(after?.owner).toBeNull();
    expect(after?.expiresAt.getTime()).toBe(0);
  });

  it('H.1 #7c: bootstrapInitialAdmin creates initial Org and Admin without printing password and rejects demo passwords', async () => {
    await expect(
      bootstrapInitialAdmin({
        orgName: 'Acme Logistics',
        name: 'First Admin',
        email: 'admin@acme.test',
        password: 'DemoPass123!',
      }),
    ).rejects.toThrow(/demo default password/i);

    const secretPw = 'Acme-Prod-Bootstrap#2026!';
    const result = await bootstrapInitialAdmin({
      orgName: 'Acme Logistics',
      name: 'First Admin',
      email: 'admin@acme.test',
      password: secretPw,
      currency: 'INR',
    });

    expect(result.ok).toBe(true);
    expect(result.role).toBe('Admin');
    expect(result.email).toBe('admin@acme.test');
    expect(JSON.stringify(result)).not.toContain(secretPw);

    const dbUser = await User.findById(result.adminId).lean();
    expect(dbUser?.role).toBe('Admin');
    expect(dbUser?.passwordHash).not.toBe(secretPw);
  });
});
