import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import { env } from '../config/env';
import {
  AnchorBatch,
  AnchorKey,
  Event,
  Organization,
  PurchaseOrder,
  Supplier,
  User,
} from '../models';
import {
  getAnchorSnapshotForPack,
  setTestAnchorKeyOverride,
  setTestRfc3161Provider,
  triggerOrgAnchor,
  verifyAnchorForPO,
} from '../services/anchor.service';
import { appendEvent } from '../services/ledger.service';
import { attachEvidence } from '../services/evidence.service';
import { generateEvidencePackPdf } from '../services/evidencePack.service';
import { loadSeedPhotoBuffer } from '../scripts/seed';
import {
  ANCHOR_TREE_VERSION,
  ZERO_ANCHOR_ROOT,
  buildAnchorMerkleTree,
  computeAnchorLeafHash,
  hashMerkleInternalNode,
  verifyMerkleInclusionProof,
} from '../services/merkle';
import { verifyRfc3161Token } from '../services/rfc3161';
import { verifyPackOffline, type StandalonePackManifest } from '../scripts/verifyPack';
import {
  buildMockTimeStampResp,
  buildStoredZipBuffer,
  createMockTsaAuthority,
  type TsaTestAuthority,
} from './fixtures/rfc3161TestFixture';

describe('Phase 4 Checkpoint A1 — External Merkle Anchoring, Ed25519 Signatures, RFC 3161 & Offline Pack Verification', () => {
  let mongoServer: MongoMemoryServer;
  let app: ReturnType<typeof createApp>;
  let tsa: TsaTestAuthority;

  function makeEd25519Pair() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    return {
      publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    };
  }

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    tsa = createMockTsaAuthority();
    process.env.INTERNAL_TICK_SECRET = 'a1-anchor-internal-tick-secret-32c';
    app = createApp();
  });

  afterAll(async () => {
    setTestRfc3161Provider(null);
    setTestAnchorKeyOverride(null);
    delete process.env.INTERNAL_TICK_SECRET;
    delete process.env.TSA_TRUST_ROOTS_PEM;
    tsa.cleanup();
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  afterEach(async () => {
    setTestRfc3161Provider(null);
    setTestAnchorKeyOverride(null);
    await Promise.all([
      AnchorBatch.deleteMany({}),
      AnchorKey.deleteMany({}),
      Event.collection.deleteMany({}),
      PurchaseOrder.deleteMany({}),
      Supplier.deleteMany({}),
      User.deleteMany({}),
      Organization.deleteMany({}),
    ]);
  });

  async function seedOrgWithPO(suffix: string, count = 1) {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({
        orgName: `Anchor Org ${suffix}`,
        name: `Admin ${suffix}`,
        email: `admin-${suffix}-${Date.now()}@anchor.test`,
        password: 'Password123!',
      });
    expect(reg.status).toBe(201);
    const adminToken = reg.body.data.token as string;
    const orgId = reg.body.data.organization.id as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: `Supplier ${suffix}`,
        email: `sup-${suffix}-${Date.now()}@anchor.test`,
        contact: { person: 'Rep', phone: '555-0100' },
      });
    expect(supRes.status).toBe(201);
    const supplierId = supRes.body.data._id as string;

    const poIds: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const poRes = await request(app)
        .post('/api/v1/purchase-orders')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          poNumber: `PO-${suffix}-${i + 1}`,
          supplierId,
          expectedDeliveryDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          lineItems: [{ sku: `SKU-${i + 1}`, name: 'Pump', orderedQty: 500, unitPrice: 200000 }],
        });
      expect(poRes.status).toBe(201);
      poIds.push(poRes.body.data._id as string);
    }

    return { adminToken, orgId, supplierId, poIds };
  }

  function installValidTsa(genTime = new Date('2026-06-15T12:00:00Z')) {
    setTestRfc3161Provider(
      async ({ rootBytes, nonceBytes }) =>
        buildMockTimeStampResp({
          rootBytes,
          nonceBytes,
          certPem: tsa.validTsaCertPem,
          key: tsa.validTsaKey,
          caCertPem: tsa.rootCaCertPem,
          genTime,
        }),
      [tsa.rootCaCertPem],
    );
  }

  // 1. Known-answer byte vector & domain-separated Merkle tree
  it('A1-1: produces exact known-answer domain-separated leaf encoding (0x00 || version || len || chainId || seq || headHash) and odd-node promotion', () => {
    const hA = '11'.repeat(32);
    const hB = '22'.repeat(32);
    const hC = '33'.repeat(32);

    const expectedLeafA = crypto
      .createHash('sha256')
      .update(
        Buffer.concat([
          Buffer.from([0x00, ANCHOR_TREE_VERSION]),
          Buffer.from([0x00, 0x05]),
          Buffer.from('po-aa', 'utf8'),
          Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03]),
          Buffer.from(hA, 'hex'),
        ]),
      )
      .digest('hex');
    expect(computeAnchorLeafHash({ chainId: 'po-aa', seq: 3, headHash: hA })).toBe(expectedLeafA);

    const leafB = computeAnchorLeafHash({ chainId: 'po-bb', seq: 1, headHash: hB });
    const leafC = computeAnchorLeafHash({ chainId: 'po-cc', seq: 9, headHash: hC });

    // Level 1: H(0x01 || A || B), odd node C promoted unchanged
    const ab = hashMerkleInternalNode(expectedLeafA, leafB);
    // Level 2: H(0x01 || AB || C)
    const expectedRoot = hashMerkleInternalNode(ab, leafC);

    const tree = buildAnchorMerkleTree([
      { chainId: 'po-cc', seq: 9, headHash: hC },
      { chainId: 'po-aa', seq: 3, headHash: hA },
      { chainId: 'po-bb', seq: 1, headHash: hB },
    ]);

    expect(tree.root).toBe(expectedRoot);
    expect(tree.leafCount).toBe(3);
    for (const leaf of tree.leaves) {
      expect(
        verifyMerkleInclusionProof({
          treeVersion: tree.treeVersion,
          chainId: leaf.chainId,
          seq: leaf.seq,
          headHash: leaf.headHash,
          proof: leaf.proof,
          expectedRoot: tree.root,
        }),
      ).toBe(true);
    }
  });

  // 2. Sorted SET deduplication & permutation invariance (Amendment #3)
  it('A1-2: deduplicates leaves into a sorted SET by chainId and produces identical root & proofs from shuffled input', () => {
    const aDup = { chainId: 'chain-alpha', seq: 5, headHash: 'bb'.repeat(32) };
    const b = { chainId: 'chain-beta', seq: 1, headHash: 'cc'.repeat(32) };
    const c = { chainId: 'chain-gamma', seq: 4, headHash: 'dd'.repeat(32) };

    const tree1 = buildAnchorMerkleTree([aDup, b, c, aDup]);
    const tree2 = buildAnchorMerkleTree([c, aDup, b, aDup]);

    expect(tree1.leafCount).toBe(3); // deduplicated SET size = 3
    expect(tree1.root).toBe(tree2.root);
    expect(tree1.leaves.map((l) => l.chainId)).toEqual([
      'chain-alpha',
      'chain-beta',
      'chain-gamma',
    ]);
    expect(tree1.leaves[0]?.proof).toEqual(tree2.leaves[0]?.proof);
  });

  // 3. Per-org isolation (Amendment #1)
  it('A1-3: anchors strictly per organization so Org A tree never includes Org B chains', async () => {
    installValidTsa();
    const orgA = await seedOrgWithPO('orgA', 2);
    const orgB = await seedOrgWithPO('orgB', 2);

    const anchorA = await triggerOrgAnchor({ orgId: orgA.orgId, provider: 'rfc3161' });
    expect(anchorA.anchored).toBe(true);
    expect(anchorA.leafCount).toBe(2);

    const storedA = await AnchorBatch.findOne({ id: anchorA.batchId }).lean();
    expect(storedA?.leaves.map((l) => l.chainId)).not.toContain(orgB.poIds[0]);

    // Org B's PO reports unanchored even though Org A anchored
    const verifyB = await verifyAnchorForPO(orgB.orgId, orgB.poIds[0]!);
    expect(verifyB.anchored).toBe(false);
    expect(verifyB.valid).toBe(false);
  });

  // 4. Deleting a middle anchor breaks prevAnchorRoot linkage (Spec Amendment #3)
  it('A1-4: detects deletion of a middle anchor batch via prevAnchorRoot chain gap', async () => {
    installValidTsa(new Date('2026-06-15T10:00:00Z'));
    const org = await seedOrgWithPO('midgap', 1);
    const poId = org.poIds[0]!;

    // Epoch 0
    const b0 = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(b0.epoch).toBe(0);
    expect(b0.prevAnchorRoot).toBe(ZERO_ANCHOR_ROOT);

    // Append event -> Epoch 1
    await appendEvent({
      orgId: org.orgId,
      chainId: poId,
      type: 'COMMENT_ADDED',
      actor: org.orgId,
      payload: { step: 2 },
    });
    const b1 = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(b1.epoch).toBe(1);
    expect(b1.prevAnchorRoot).toBe(b0.root);

    // Append event -> Epoch 2
    await appendEvent({
      orgId: org.orgId,
      chainId: poId,
      type: 'COMMENT_ADDED',
      actor: org.orgId,
      payload: { step: 3 },
    });
    const b2 = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(b2.epoch).toBe(2);

    // Delete middle batch (epoch 1) directly in Mongo
    await AnchorBatch.collection.deleteOne({ id: b1.batchId });

    const verifyRes = await verifyAnchorForPO(org.orgId, poId);
    expect(verifyRes.valid).toBe(false);
    expect(verifyRes.status).toBe('chain_gap');
    expect(verifyRes.message).toMatch(/gap|mismatch/i);
  });

  // 5. Deleting the LATEST anchor batch is detected via Organization.anchorHead (Amendment #1)
  it('A1-5: detects deletion of the newest anchor batch using Organization.anchorHead', async () => {
    installValidTsa();
    const org = await seedOrgWithPO('headcut', 1);
    const poId = org.poIds[0]!;

    await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' }); // epoch 0
    await appendEvent({
      orgId: org.orgId,
      chainId: poId,
      type: 'COMMENT_ADDED',
      actor: org.orgId,
      payload: { next: true },
    });
    const b1 = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' }); // epoch 1
    expect(b1.epoch).toBe(1);

    const orgDoc = await Organization.findById(org.orgId).lean();
    expect(orgDoc?.anchorHead?.epoch).toBe(1);
    expect(orgDoc?.anchorHead?.root).toBe(b1.root);

    // Attacker deletes newest anchor batch #1 cleanly
    await AnchorBatch.collection.deleteOne({ id: b1.batchId });

    const verifyRes = await verifyAnchorForPO(org.orgId, poId);
    expect(verifyRes.valid).toBe(false);
    expect(verifyRes.status).toBe('chain_gap');
    expect(verifyRes.message).toMatch(/truncation|head/i);
  });

  // 6. Summary wording with M newer unanchored events (Amendment #2)
  it('A1-6: reports "Anchored through event #N at <genTime>; M newer events unanchored" when chain advances after batch', async () => {
    const genTime = new Date('2026-06-15T14:22:10Z');
    installValidTsa(genTime);
    const org = await seedOrgWithPO('newer', 1);
    const poId = org.poIds[0]!;

    await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' }); // covers seq=0
    await appendEvent({
      orgId: org.orgId,
      chainId: poId,
      type: 'COMMENT_ADDED',
      actor: org.orgId,
      payload: { m: 1 },
    });
    await appendEvent({
      orgId: org.orgId,
      chainId: poId,
      type: 'COMMENT_ADDED',
      actor: org.orgId,
      payload: { m: 2 },
    });

    const verifyRes = await verifyAnchorForPO(org.orgId, poId);
    expect(verifyRes.valid).toBe(true);
    expect(verifyRes.anchoredSeq).toBe(0);
    expect(verifyRes.newerUnanchoredCount).toBe(2);
    expect(verifyRes.genTime).toBe('2026-06-15T14:22:10.000Z');
    expect(verifyRes.message).toContain('Anchored through event #0 at 2026-06-15T14:22:10.000Z');
    expect(verifyRes.message).toContain('2 newer events unanchored');
  });

  // 7. Key rotation + /.well-known/proofchain-anchor-key (Amendment #4)
  it('A1-7: publishes all historical public keys at /.well-known/proofchain-anchor-key and still verifies anchors signed under a retired key', async () => {
    installValidTsa();
    const org = await seedOrgWithPO('rotate', 1);
    const poId = org.poIds[0]!;

    const k1 = makeEd25519Pair();
    const k2 = makeEd25519Pair();

    // Anchor epoch 0 under key v1
    setTestAnchorKeyOverride({
      keyId: 'anchor-rot-v1',
      publicKeyPem: k1.publicKeyPem,
      privateKeyPem: k1.privateKeyPem,
    });
    const b0 = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(b0.keyId).toBe('anchor-rot-v1');

    // Retire v1 cleanly & rotate to v2
    await AnchorKey.updateOne(
      { keyId: 'anchor-rot-v1' },
      { $set: { status: 'retired', validUntil: new Date() } },
    );
    setTestAnchorKeyOverride({
      keyId: 'anchor-rot-v2',
      publicKeyPem: k2.publicKeyPem,
      privateKeyPem: k2.privateKeyPem,
    });
    await AnchorKey.create({
      keyId: 'anchor-rot-v2',
      publicKeyPem: k2.publicKeyPem,
      algorithm: 'Ed25519',
      status: 'active',
      validFrom: new Date(),
    });

    // Anchor #0 signed by retired v1 MUST still verify
    const verifyOld = await verifyAnchorForPO(org.orgId, poId);
    expect(verifyOld.valid).toBe(true);
    expect(verifyOld.status).toBe('verified');
    expect(verifyOld.keyId).toBe('anchor-rot-v1');

    const wellKnown = await request(app).get('/.well-known/proofchain-anchor-key');
    expect(wellKnown.status).toBe(200);
    const ids = (wellKnown.body.keys as Array<{ keyId: string }>).map((k) => k.keyId);
    expect(ids).toContain('anchor-rot-v1');
    expect(ids).toContain('anchor-rot-v2');
  });

  // 8. Compromised key registry (Amendment #5)
  it('A1-8: accepts anchors issued before compromisedFrom and rejects anchors issued at/after compromisedFrom with distinct reason', async () => {
    const tBefore = new Date('2026-06-01T10:00:00Z');
    const tCompromise = new Date('2026-06-10T00:00:00Z');
    const tAfter = new Date('2026-06-15T10:00:00Z');

    const kComp = makeEd25519Pair();
    setTestAnchorKeyOverride({
      keyId: 'anchor-comp-v1',
      publicKeyPem: kComp.publicKeyPem,
      privateKeyPem: kComp.privateKeyPem,
    });

    const org1 = await seedOrgWithPO('comp-before', 1);
    installValidTsa(tBefore);
    await triggerOrgAnchor({ orgId: org1.orgId, provider: 'rfc3161', now: tBefore });

    const org2 = await seedOrgWithPO('comp-after', 1);
    installValidTsa(tAfter);
    await triggerOrgAnchor({ orgId: org2.orgId, provider: 'rfc3161', now: tAfter });

    // Mark key compromised as of tCompromise
    await AnchorKey.updateOne(
      { keyId: 'anchor-comp-v1' },
      { $set: { status: 'compromised', compromisedFrom: tCompromise } },
    );

    const beforeRes = await verifyAnchorForPO(org1.orgId, org1.poIds[0]!);
    expect(beforeRes.valid).toBe(true);
    expect(beforeRes.status).toBe('verified');

    const afterRes = await verifyAnchorForPO(org2.orgId, org2.poIds[0]!);
    expect(afterRes.valid).toBe(false);
    expect(afterRes.status).toBe('signed_after_compromise');
    expect(afterRes.message).toContain('signed after key compromise');
  });

  // 9. History rewrite before anchor caught against live chain
  it('A1-9: catches post-anchor tampering of an anchored historical ledger event on live verification', async () => {
    installValidTsa();
    const org = await seedOrgWithPO('rewrite', 1);
    const poId = org.poIds[0]!;

    await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });

    // Tamper historical anchored seq=0 event hash directly in Mongo
    await Event.collection.updateOne(
      { chainId: new mongoose.Types.ObjectId(poId), seq: 0 },
      { $set: { hash: 'f'.repeat(64) } },
    );

    const verifyRes = await verifyAnchorForPO(org.orgId, poId);
    expect(verifyRes.valid).toBe(false);
    expect(verifyRes.status).toBe('ledger_mismatch');
  });

  // 10-14. RFC 3161 mock TSA verification matrix (Amendment #4 & #5)
  it('A1-10: RFC 3161 rejects response when nonce does not match request nonce', () => {
    const rootBytes = crypto.randomBytes(32);
    const nonceSent = crypto.randomBytes(8);
    const wrongNonce = crypto.randomBytes(8);

    const tokenBuffer = buildMockTimeStampResp({
      rootBytes,
      nonceBytes: wrongNonce,
      certPem: tsa.validTsaCertPem,
      key: tsa.validTsaKey,
      caCertPem: tsa.rootCaCertPem,
      genTime: new Date('2026-06-15T12:00:00Z'),
    });

    const res = verifyRfc3161Token({
      tokenBuffer,
      expectedRootBytes: rootBytes,
      expectedNonceBytes: nonceSent,
      trustedRootPems: [tsa.rootCaCertPem],
    });
    expect(res.valid).toBe(false);
    expect(res.reason).toMatch(/nonce/i);
  });

  it('A1-11: RFC 3161 rejects response when messageImprint differs from anchor Merkle root', () => {
    const expectedRoot = crypto.randomBytes(32);
    const wrongRoot = crypto.randomBytes(32);
    const nonce = crypto.randomBytes(8);

    const tokenBuffer = buildMockTimeStampResp({
      rootBytes: wrongRoot,
      nonceBytes: nonce,
      certPem: tsa.validTsaCertPem,
      key: tsa.validTsaKey,
      caCertPem: tsa.rootCaCertPem,
      genTime: new Date('2026-06-15T12:00:00Z'),
    });

    const res = verifyRfc3161Token({
      tokenBuffer,
      expectedRootBytes: expectedRoot,
      expectedNonceBytes: nonce,
      trustedRootPems: [tsa.rootCaCertPem],
    });
    expect(res.valid).toBe(false);
    expect(res.reason).toMatch(/messageImprint/i);
  });

  it('A1-12: RFC 3161 rejects TSA certificate that was expired at TSTInfo.genTime', () => {
    const rootBytes = crypto.randomBytes(32);
    const nonce = crypto.randomBytes(8);

    const tokenBuffer = buildMockTimeStampResp({
      rootBytes,
      nonceBytes: nonce,
      certPem: tsa.expiredTsaCertPem,
      key: tsa.expiredTsaKey,
      caCertPem: tsa.rootCaCertPem,
      genTime: new Date('2026-06-15T12:00:00Z'),
    });

    const res = verifyRfc3161Token({
      tokenBuffer,
      expectedRootBytes: rootBytes,
      expectedNonceBytes: nonce,
      trustedRootPems: [tsa.rootCaCertPem],
    });
    expect(res.valid).toBe(false);
    expect(res.reason).toMatch(/expired or not yet valid at genTime/i);
  });

  it('A1-13: RFC 3161 rejects TSA certificate lacking id-kp-timeStamping EKU (1.3.6.1.5.5.7.3.8)', () => {
    const rootBytes = crypto.randomBytes(32);
    const nonce = crypto.randomBytes(8);

    const tokenBuffer = buildMockTimeStampResp({
      rootBytes,
      nonceBytes: nonce,
      certPem: tsa.wrongEkuTsaCertPem,
      key: tsa.wrongEkuTsaKey,
      caCertPem: tsa.rootCaCertPem,
      genTime: new Date('2026-06-15T12:00:00Z'),
    });

    const res = verifyRfc3161Token({
      tokenBuffer,
      expectedRootBytes: rootBytes,
      expectedNonceBytes: nonce,
      trustedRootPems: [tsa.rootCaCertPem],
    });
    expect(res.valid).toBe(false);
    expect(res.reason).toMatch(/timeStamping EKU/i);
  });

  it('A1-14: RFC 3161 rejects TSA certificate signed by untrusted root CA', () => {
    const rootBytes = crypto.randomBytes(32);
    const nonce = crypto.randomBytes(8);

    const tokenBuffer = buildMockTimeStampResp({
      rootBytes,
      nonceBytes: nonce,
      certPem: tsa.untrustedTsaCertPem,
      key: tsa.untrustedTsaKey,
      genTime: new Date('2026-06-15T12:00:00Z'),
    });

    const res = verifyRfc3161Token({
      tokenBuffer,
      expectedRootBytes: rootBytes,
      expectedNonceBytes: nonce,
      trustedRootPems: [tsa.rootCaCertPem],
    });
    expect(res.valid).toBe(false);
    expect(res.reason).toMatch(/trust root/i);
  });

  // 15. Provider down -> non-blocking pending -> recovery on /internal/tick + double-run idempotency
  it('A1-15: keeps anchor pending without blocking when TSA is down and recovers to confirmed via POST /internal/tick retry', async () => {
    const org = await seedOrgWithPO('retry', 1);

    setTestRfc3161Provider(async () => {
      throw new Error('ECONNREFUSED simulated TSA outage');
    }, [tsa.rootCaCertPem]);
    const outRes = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(outRes.anchored).toBe(true);
    expect(outRes.status).toBe('pending');

    await AnchorBatch.updateOne(
      { id: outRes.batchId },
      { $set: { nextRetryAt: new Date(Date.now() - 1000) } },
    );
    installValidTsa(new Date('2026-06-15T16:00:00Z'));

    const tickRes = await request(app)
      .post('/api/v1/internal/tick')
      .set('X-Internal-Secret', 'a1-anchor-internal-tick-secret-32c');
    expect(tickRes.status).toBe(200);

    const updated = await AnchorBatch.findOne({ id: outRes.batchId }).lean();
    expect(updated?.status).toBe('confirmed');
    expect(updated?.providerReceipt?.genTime).toBe('2026-06-15T16:00:00.000Z');
  });

  it('A1-16: POST /anchors/now twice with unchanged ledger heads does not mint a duplicate anchor batch', async () => {
    installValidTsa();
    const org = await seedOrgWithPO('idemp', 1);

    const first = await request(app)
      .post('/api/v1/anchors/now')
      .set('Authorization', `Bearer ${org.adminToken}`);
    expect(first.status).toBe(200);
    expect(first.body.data.anchored).toBe(true);

    const second = await request(app)
      .post('/api/v1/anchors/now')
      .set('Authorization', `Bearer ${org.adminToken}`);
    expect(second.status).toBe(200);
    expect(second.body.data.anchored).toBe(false);
    expect(await AnchorBatch.countDocuments({ orgId: org.orgId })).toBe(1);
  });

  // 17-22. Standalone offline verify:pack CLI & tampered fixtures (Amendment #6)
  describe('verify:pack offline CLI and tampered pack fixtures', () => {
    let fixtureDir: string;
    let goodZipPath: string;
    let goodManifestPath: string;
    let fileTamperZipPath: string;
    let proofTamperJsonPath: string;
    let sigTamperJsonPath: string;
    let tokenTamperJsonPath: string;

    beforeAll(async () => {
      fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofchain-pack-fixtures-'));
      installValidTsa(new Date('2026-06-15T18:00:00Z'));

      const org = await seedOrgWithPO('packcli', 1);
      const poId = org.poIds[0]!;
      await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });

      const attestation = await getAnchorSnapshotForPack(org.orgId, poId);
      const po = await PurchaseOrder.findById(poId).lean();

      const photoBytes = Buffer.from('authentic-warehouse-photo-bytes-v1');
      const photoSha = crypto.createHash('sha256').update(photoBytes).digest('hex');

      const baseManifest: StandalonePackManifest = {
        packId: 'pack-fixture-001',
        variant: 'shareable',
        generatedAt: new Date().toISOString(),
        attestedValidAtSeq: po!.ledgerHead.seq!,
        attestedHeadHash: po!.ledgerHead.hash!,
        integrityValid: true,
        trustedRootPems: [tsa.rootCaCertPem],
        files: [
          {
            filename: 'evidence/photo-01.jpg',
            sha256: photoSha,
            type: 'photo',
            status: 'present',
          },
        ],
        anchorAttestation: attestation,
      };

      goodManifestPath = path.join(fixtureDir, 'good-manifest.json');
      fs.mkdirSync(path.join(fixtureDir, 'evidence'), { recursive: true });
      fs.writeFileSync(path.join(fixtureDir, 'evidence', 'photo-01.jpg'), photoBytes);
      fs.writeFileSync(goodManifestPath, JSON.stringify(baseManifest, null, 2));

      goodZipPath = path.join(fixtureDir, 'good-pack.zip');
      fs.writeFileSync(
        goodZipPath,
        buildStoredZipBuffer([
          { name: 'manifest.json', data: Buffer.from(JSON.stringify(baseManifest)) },
          { name: 'evidence/photo-01.jpg', data: photoBytes },
        ]),
      );

      // File tampered ZIP (photo modified without updating manifest sha256)
      fileTamperZipPath = path.join(fixtureDir, 'tampered-file.zip');
      fs.writeFileSync(
        fileTamperZipPath,
        buildStoredZipBuffer([
          { name: 'manifest.json', data: Buffer.from(JSON.stringify(baseManifest)) },
          { name: 'evidence/photo-01.jpg', data: Buffer.from('TAMPERED-PHOTO-BYTES') },
        ]),
      );

      // Proof tampered JSON
      const proofTampered: StandalonePackManifest = JSON.parse(JSON.stringify(baseManifest));
      proofTampered.anchorAttestation!.leaf!.headHash = 'e'.repeat(64);
      proofTamperJsonPath = path.join(fixtureDir, 'tampered-proof.json');
      fs.writeFileSync(proofTamperJsonPath, JSON.stringify(proofTampered, null, 2));

      // Signature tampered JSON
      const sigTampered: StandalonePackManifest = JSON.parse(JSON.stringify(baseManifest));
      const badSig = Buffer.from(sigTampered.anchorAttestation!.batch!.signature, 'base64');
      badSig[0] = (badSig[0]! ^ 0xff) & 0xff;
      sigTampered.anchorAttestation!.batch!.signature = badSig.toString('base64');
      sigTamperJsonPath = path.join(fixtureDir, 'tampered-signature.json');
      fs.writeFileSync(sigTamperJsonPath, JSON.stringify(sigTampered, null, 2));

      // TSA token tampered JSON
      const tokenTampered: StandalonePackManifest = JSON.parse(JSON.stringify(baseManifest));
      const rawTok = Buffer.from(
        tokenTampered.anchorAttestation!.batch!.providerReceipt.tsaTokenBase64!,
        'base64',
      );
      rawTok[rawTok.length - 5] = (rawTok[rawTok.length - 5]! ^ 0xff) & 0xff;
      tokenTampered.anchorAttestation!.batch!.providerReceipt.tsaTokenBase64 =
        rawTok.toString('base64');
      tokenTamperJsonPath = path.join(fixtureDir, 'tampered-tsa-token.json');
      fs.writeFileSync(tokenTamperJsonPath, JSON.stringify(tokenTampered, null, 2));
    });

    afterAll(() => {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    });

    it('A1-17: standalone verifyPackOffline succeeds on valid ZIP pack', () => {
      const zipRes = verifyPackOffline(goodZipPath);
      expect(zipRes.valid).toBe(true);
      expect(zipRes.filesVerified).toBe(1);
      expect(zipRes.merkleValid).toBe(true);
      expect(zipRes.signatureValid).toBe(true);
      expect(zipRes.timestampValid).toBe(true);
      expect(zipRes.genTime).toBe('2026-06-15T18:00:00.000Z');
    });

    it('A1-17b: standalone verifyPackOffline succeeds on valid standalone manifest.json', () => {
      const jsonRes = verifyPackOffline(goodManifestPath);
      expect(jsonRes.valid).toBe(true);
      expect(jsonRes.signatureValid).toBe(true);
      expect(jsonRes.timestampValid).toBe(true);
    });

    it('A1-18: standalone verify:pack CLI exits 0 on valid ZIP without needing server secrets', () => {
      const scriptPath = path.resolve(process.cwd(), 'src/scripts/verifyPack.ts');
      const proc = spawnSync('npx', ['tsx', scriptPath, goodZipPath], {
        cwd: process.cwd(),
        env: { PATH: process.env.PATH },
        encoding: 'utf8',
      });
      expect(proc.status).toBe(0);
      const parsedOut = JSON.parse(proc.stdout) as { valid: boolean; timestampValid: boolean };
      expect(parsedOut.valid).toBe(true);
      expect(parsedOut.timestampValid).toBe(true);
    });

    it('A1-19: verifyPackOffline rejects ZIP pack with modified file bytes', () => {
      const res = verifyPackOffline(fileTamperZipPath);
      expect(res.valid).toBe(false);
      expect(res.errors.join(' ')).toContain('File SHA-256 mismatch');
    });

    it('A1-20: verifyPackOffline rejects manifest with altered Merkle leaf/proof', () => {
      const res = verifyPackOffline(proofTamperJsonPath);
      expect(res.valid).toBe(false);
      expect(res.merkleValid).toBe(false);
    });

    it('A1-21: verifyPackOffline rejects manifest with altered Ed25519 signature', () => {
      const res = verifyPackOffline(sigTamperJsonPath);
      expect(res.valid).toBe(false);
      expect(res.signatureValid).toBe(false);
    });

    it('A1-22: verifyPackOffline rejects manifest with tampered RFC 3161 TSA token and CLI exits non-zero', () => {
      const res = verifyPackOffline(tokenTamperJsonPath);
      expect(res.valid).toBe(false);
      expect(res.timestampValid).toBe(false);

      const scriptPath = path.resolve(process.cwd(), 'src/scripts/verifyPack.ts');
      const proc = spawnSync('npx', ['tsx', scriptPath, tokenTamperJsonPath], {
        cwd: process.cwd(),
        env: { PATH: process.env.PATH },
        encoding: 'utf8',
      });
      expect(proc.status).not.toBe(0);
    });

    it('A1-23: Evidence Pack generated before any anchor records anchorStatus="unanchored" and verify:pack exits 0 with unanchored status & warning (distinct from failed)', async () => {
      const org = await seedOrgWithPO('unanchoredpack', 1);
      const poId = org.poIds[0]!;

      const reqRes = await request(app)
        .post(`/api/v1/purchase-orders/${poId}/evidence-pack`)
        .set('Authorization', `Bearer ${org.adminToken}`)
        .send({ variant: 'shareable' });
      expect(reqRes.status).toBe(202);
      const packId = reqRes.body.data.packId as string;

      const { generateEvidencePackPdf } = await import('../services/evidencePack.service');
      await generateEvidencePackPdf(packId);

      const statusRes = await request(app)
        .get(`/api/v1/purchase-orders/${poId}/evidence-packs/${packId}`)
        .set('Authorization', `Bearer ${org.adminToken}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.data.anchorStatus).toBe('unanchored');
      expect(statusRes.body.data.anchorAttestation.status).toBe('unanchored');
      expect(statusRes.body.data.anchorAttestation.anchorHead).toBeNull();

      // Export manifest.json and run verify:pack CLI -> unanchored (exit 0 + warning, valid=true)
      const manifestRes = await request(app)
        .get(`/api/v1/purchase-orders/${poId}/evidence-packs/${packId}/manifest`)
        .set('Authorization', `Bearer ${org.adminToken}`);
      const unanchoredManifestPath = path.join(fixtureDir, 'unanchored-manifest.json');
      fs.writeFileSync(unanchoredManifestPath, JSON.stringify(manifestRes.body.data, null, 2));

      const scriptPath = path.resolve(process.cwd(), 'src/scripts/verifyPack.ts');
      const proc = spawnSync('npx', ['tsx', scriptPath, unanchoredManifestPath], {
        cwd: process.cwd(),
        env: { PATH: process.env.PATH },
        encoding: 'utf8',
      });
      expect(proc.status).toBe(0);
      const parsed = JSON.parse(proc.stdout) as {
        status: string;
        valid: boolean;
        warnings: string[];
      };
      expect(parsed.status).toBe('unanchored');
      expect(parsed.valid).toBe(true);
      expect(parsed.warnings[0]).toMatch(/unanchored/i);
    });

    it('A1-24: POST /evidence-packs/:packId/refresh-anchor attaches later confirmed anchor proof onto an existing unanchored pack', async () => {
      installValidTsa(new Date('2026-06-15T20:00:00Z'));
      const org = await seedOrgWithPO('refreshpack', 1);
      const poId = org.poIds[0]!;

      const reqRes = await request(app)
        .post(`/api/v1/purchase-orders/${poId}/evidence-pack`)
        .set('Authorization', `Bearer ${org.adminToken}`)
        .send({ variant: 'internal' });
      const packId = reqRes.body.data.packId as string;

      const { generateEvidencePackPdf } = await import('../services/evidencePack.service');
      await generateEvidencePackPdf(packId);

      // Now anchor the PO externally
      await request(app)
        .post('/api/v1/anchors/now')
        .set('Authorization', `Bearer ${org.adminToken}`);

      const refreshRes = await request(app)
        .post(`/api/v1/purchase-orders/${poId}/evidence-packs/${packId}/refresh-anchor`)
        .set('Authorization', `Bearer ${org.adminToken}`);
      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.data.anchorStatus).toBe('anchored');
      expect(refreshRes.body.data.anchorAttestation.batch).toBeTruthy();
      expect(refreshRes.body.data.anchorAttestation.leaf).toBeTruthy();
    });

    it('A1-25: verify:pack CLI fails cleanly when explicit --key supplies wrong Ed25519 public key and passes when explicit matching --key + --trust-root are supplied', async () => {
      const wrongKeyPair = makeEd25519Pair();
      const wrongKeyPath = path.join(fixtureDir, 'wrong-ed25519-pub.pem');
      fs.writeFileSync(wrongKeyPath, wrongKeyPair.publicKeyPem, 'utf8');

      const caRootPath = path.join(fixtureDir, 'trusted-root.pem');
      fs.writeFileSync(caRootPath, tsa.rootCaCertPem, 'utf8');

      const goodManifest = JSON.parse(
        fs.readFileSync(goodManifestPath, 'utf8'),
      ) as StandalonePackManifest;
      const rightKeyPath = path.join(fixtureDir, 'right-ed25519-pub.pem');
      fs.writeFileSync(
        rightKeyPath,
        goodManifest.anchorAttestation!.keys![0]!.publicKeyPem,
        'utf8',
      );

      const scriptPath = path.resolve(process.cwd(), 'src/scripts/verifyPack.ts');

      // Wrong explicit key -> MUST fail with signatureValid=false & non-zero exit
      const wrongProc = spawnSync(
        'npx',
        ['tsx', scriptPath, goodManifestPath, '--key', wrongKeyPath, '--trust-root', caRootPath],
        {
          cwd: process.cwd(),
          env: { PATH: process.env.PATH },
          encoding: 'utf8',
        },
      );
      expect(wrongProc.status).not.toBe(0);
      const wrongParsed = JSON.parse(wrongProc.stdout) as {
        status: string;
        valid: boolean;
        signatureValid: boolean;
      };
      expect(wrongParsed.status).toBe('failed');
      expect(wrongParsed.valid).toBe(false);
      expect(wrongParsed.signatureValid).toBe(false);

      // Matching explicit key + trust root -> passes offline with status=verified
      const okProc = spawnSync(
        'npx',
        ['tsx', scriptPath, goodManifestPath, '--key', rightKeyPath, '--trust-root', caRootPath],
        {
          cwd: process.cwd(),
          env: { PATH: process.env.PATH },
          encoding: 'utf8',
        },
      );
      expect(okProc.status).toBe(0);
      const okParsed = JSON.parse(okProc.stdout) as {
        status: string;
        valid: boolean;
        signatureValid: boolean;
      };
      expect(okParsed.status).toBe('verified');
      expect(okParsed.valid).toBe(true);
      expect(okParsed.signatureValid).toBe(true);
    });
  });

  // 26-27. Concurrency & pending-batch leaf eligibility
  it('A1-26: handles two simultaneous POST /anchors/now requests cleanly and creates strictly one AnchorBatch', async () => {
    installValidTsa();
    const org = await seedOrgWithPO('concurrent-anchor', 1);

    const [r1, r2] = await Promise.all([
      request(app).post('/api/v1/anchors/now').set('Authorization', `Bearer ${org.adminToken}`),
      request(app).post('/api/v1/anchors/now').set('Authorization', `Bearer ${org.adminToken}`),
    ]);

    expect([200, 201]).toContain(r1.status);
    expect([200, 201]).toContain(r2.status);
    expect(await AnchorBatch.countDocuments({ orgId: org.orgId })).toBe(1);
  });

  it('A1-27: defines leaf eligibility against last batch CREATED (any status) so pending batch + new events are included in next batch without skipping', async () => {
    const org = await seedOrgWithPO('pending-elig', 1);
    const poId = org.poIds[0]!;

    // Batch 0 stays pending because TSA fails
    setTestRfc3161Provider(async () => {
      throw new Error('TSA down');
    }, [tsa.rootCaCertPem]);
    const b0 = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(b0.anchored).toBe(true);
    expect(b0.status).toBe('pending');
    expect(b0.epoch).toBe(0);

    // Same seq with no new events -> already covered by created batch #0
    const noNew = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(noNew.anchored).toBe(false);

    // Append new event while batch #0 is still pending, then recover TSA
    await appendEvent({
      orgId: org.orgId,
      chainId: poId,
      type: 'COMMENT_ADDED',
      actor: org.orgId,
      payload: { postPending: true },
    });
    installValidTsa(new Date('2026-06-15T21:00:00Z'));

    const b1 = await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });
    expect(b1.anchored).toBe(true);
    expect(b1.epoch).toBe(1);
    expect(b1.status).toBe('confirmed');

    const storedB1 = await AnchorBatch.findOne({ id: b1.batchId }).lean();
    expect(storedB1?.leaves.some((l) => l.chainId === poId && l.seq === 1)).toBe(true);
  });

  it('A1-28: dev anchor fallback is disabled in NODE_ENV=production and never published at /.well-known/proofchain-anchor-key', async () => {
    const org = await seedOrgWithPO('prod-no-anchor-key', 1);
    const prevNodeEnv = env.NODE_ENV;
    const prevSigningKey = env.ANCHOR_SIGNING_KEY;
    setTestAnchorKeyOverride(null);
    env.NODE_ENV = 'production';
    env.ANCHOR_SIGNING_KEY = '';
    try {
      const anchorRes = await request(app)
        .post('/api/v1/anchors/now')
        .set('Authorization', `Bearer ${org.adminToken}`);
      expect(anchorRes.status).toBe(503);

      const wkRes = await request(app).get('/.well-known/proofchain-anchor-key');
      expect(wkRes.status).toBe(200);
      expect(wkRes.body.keys).toEqual([]);
    } finally {
      env.NODE_ENV = prevNodeEnv;
      env.ANCHOR_SIGNING_KEY = prevSigningKey;
    }
  });

  it('H.1 #1a: generates Evidence Pack ZIP bundle from seeded PO-2026-1001 dock photo fixture and verify:pack CLI exits 0 offline', async () => {
    installValidTsa(new Date('2026-06-15T20:00:00Z'));
    const org = await seedOrgWithPO('seed-pack-h1', 1);
    const poId = org.poIds[0]!;
    const photoBuf = loadSeedPhotoBuffer();
    expect(photoBuf.length).toBeGreaterThan(10_000); // real dock-pallet.jpg fixture bytes

    const orgUser = await User.findOne({ orgId: org.orgId }).lean();
    const { createAndReconcileShipment } = await import('../services/shipment.service');
    const rec = await createAndReconcileShipment(org.orgId, orgUser!._id.toString(), {
      poId,
      deliveryNo: 'DEL-1001-SEED-PACK',
      isFinalDelivery: true,
      lineItems: [{ sku: 'SKU-A1', receivedQty: 100, damagedQty: 0 }],
    });
    const shipmentId = rec.shipment._id.toString();

    const attached = await attachEvidence(org.orgId, orgUser!._id.toString(), {
      shipmentId,
      type: 'photo',
      shareWithSupplier: true,
      uploadedByRole: 'Warehouse',
      file: {
        fieldname: 'file',
        originalname: 'dock-pallet-count.jpg',
        encoding: '7bit',
        mimetype: 'image/jpeg',
        buffer: photoBuf,
        size: photoBuf.length,
      } as Express.Multer.File,
    });
    expect(attached.sha256).toBe(crypto.createHash('sha256').update(photoBuf).digest('hex'));

    await triggerOrgAnchor({ orgId: org.orgId, provider: 'rfc3161' });

    const packReq = await request(app)
      .post(`/api/v1/purchase-orders/${poId}/evidence-pack`)
      .set('Authorization', `Bearer ${org.adminToken}`)
      .send({ variant: 'internal' });
    expect(packReq.status).toBe(202);
    const packId = packReq.body.data.packId as string;

    await generateEvidencePackPdf(packId);

    const bundleRes = await request(app)
      .get(`/api/v1/purchase-orders/${poId}/evidence-packs/${packId}/bundle`)
      .set('Authorization', `Bearer ${org.adminToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers['content-type']).toContain('application/zip');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-h1-seed-pack-'));
    try {
      const zipPath = path.join(tmpDir, 'pack.zip');
      const keyPath = path.join(tmpDir, 'pub.pem');
      const caPath = path.join(tmpDir, 'ca.pem');
      fs.writeFileSync(zipPath, bundleRes.body as Buffer);

      const wkRes = await request(app).get('/.well-known/proofchain-anchor-key');
      const keys = wkRes.body.keys as Array<{ publicKeyPem: string }>;
      fs.writeFileSync(keyPath, keys[keys.length - 1]!.publicKeyPem);
      fs.writeFileSync(caPath, tsa.rootCaCertPem);

      const scriptPath = path.resolve(process.cwd(), 'src/scripts/verifyPack.ts');
      const proc = spawnSync(
        'npx',
        ['tsx', scriptPath, zipPath, '--key', keyPath, '--trust-root', caPath],
        {
          cwd: process.cwd(),
          env: { PATH: process.env.PATH },
          encoding: 'utf8',
        },
      );
      expect(proc.status).toBe(0);
      const parsed = JSON.parse(proc.stdout) as {
        status: string;
        valid: boolean;
        filesVerified: number;
      };
      expect(parsed.status).toBe('verified');
      expect(parsed.valid).toBe(true);
      expect(parsed.filesVerified).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('H.1 #1b: verify:pack CLI exits 1 when a manifest entry references a missing file on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-h1-missing-file-'));
    try {
      const manifestPath = path.join(tmpDir, 'manifest.json');
      const missingManifest: StandalonePackManifest = {
        packId: 'missing-file-pack-1',
        variant: 'internal',
        generatedAt: new Date().toISOString(),
        attestedValidAtSeq: 0,
        attestedHeadHash: 'a'.repeat(64),
        files: [
          {
            filename: 'dock-pallet-count.jpg',
            sha256: 'b'.repeat(64),
            type: 'photo',
            status: 'present',
          },
        ],
        anchorAttestation: null,
      };
      fs.writeFileSync(manifestPath, JSON.stringify(missingManifest, null, 2));

      const scriptPath = path.resolve(process.cwd(), 'src/scripts/verifyPack.ts');
      const proc = spawnSync('npx', ['tsx', scriptPath, manifestPath], {
        cwd: process.cwd(),
        env: { PATH: process.env.PATH },
        encoding: 'utf8',
      });
      expect(proc.status).toBe(1);
      const parsed = JSON.parse(proc.stdout) as {
        status: string;
        valid: boolean;
        errors: string[];
      };
      expect(parsed.status).toBe('failed');
      expect(parsed.valid).toBe(false);
      expect(parsed.errors.some((e) => /Missing evidence file/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
