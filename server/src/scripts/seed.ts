import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { connectDB, disconnectDB } from '../config/db';
import {
  AnalyticsCache,
  AnchorBatch,
  AnchorKey,
  AnomalyDismissal,
  Dispute,
  DistributedLock,
  EmailOutbox,
  Event,
  Evidence,
  EvidencePack,
  InviteToken,
  MagicLinkToken,
  MutableNote,
  Notification,
  Organization,
  Party,
  PurchaseOrder,
  RateLimitBucket,
  RefreshToken,
  ScheduledJob,
  SecurityEvent,
  Shipment,
  Supplier,
  SupplierAccessLog,
  SupplierSession,
  TamperBackup,
  User,
} from '../models';
import {
  addDisputeComment,
  issueSupplierMagicLink,
  proposeDisputeResolution,
  resolveDispute,
  transitionDispute,
} from '../services/dispute.service';
import { attachEvidence } from '../services/evidence.service';
import { appendEvent, verifyChain } from '../services/ledger.service';
import {
  createExternalParty,
  createMutableNote,
  ensureSupplierParty,
  ensureUserParty,
} from '../services/party.service';
import { createPurchaseOrder } from '../services/po.service';
import { recordIntegrityFailureDetected } from '../services/security.service';
import { createAndReconcileShipment } from '../services/shipment.service';

// Realistic sample JPEG fixture generated for local seed/E2E if present on disk, otherwise valid 32x32 EXIF JPEG
const FALLBACK_SEED_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAgACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAC/9oADAMBAAIRAxEAPwD5rooor/Tg+fCiiigD/9D5rooor/Tg+fCiiigD/9k=';

export function loadSeedPhotoBuffer(): Buffer {
  const candidates = [
    path.resolve(__dirname, '../../../client/e2e/fixtures/dock-pallet.jpg'),
    path.resolve(process.cwd(), '../client/e2e/fixtures/dock-pallet.jpg'),
    path.resolve(process.cwd(), 'client/e2e/fixtures/dock-pallet.jpg'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate);
    }
  }
  return Buffer.from(FALLBACK_SEED_JPEG_B64, 'base64');
}

export async function runSeed() {
  if (
    process.env.NODE_ENV === 'production' &&
    (process.env.ALLOW_PROD_SEED !== 'true' || process.env.DEMO_MODE !== 'true')
  ) {
    throw new Error(
      'Refusing to run destructive demo seed when NODE_ENV=production unless BOTH ALLOW_PROD_SEED=true and DEMO_MODE=true are set',
    );
  }

  await connectDB();
  console.log('[Seed] Connected to MongoDB. Resetting collections...');

  await Promise.all([
    Event.collection.deleteMany({}),
    SecurityEvent.collection.deleteMany({}),
    Party.deleteMany({}),
    MutableNote.deleteMany({}),
    Notification.deleteMany({}),
    EmailOutbox.deleteMany({}),
    MagicLinkToken.deleteMany({}),
    SupplierSession.deleteMany({}),
    SupplierAccessLog.deleteMany({}),
    RateLimitBucket.deleteMany({}),
    DistributedLock.deleteMany({}),
    ScheduledJob.deleteMany({}),
    EvidencePack.deleteMany({}),
    TamperBackup.deleteMany({}),
    AnchorBatch.deleteMany({}),
    AnchorKey.deleteMany({}),
    AnalyticsCache.deleteMany({}),
    AnomalyDismissal.deleteMany({}),
    RefreshToken.deleteMany({}),
    InviteToken.deleteMany({}),
    Evidence.deleteMany({}),
    Dispute.deleteMany({}),
    Shipment.deleteMany({}),
    PurchaseOrder.deleteMany({}),
    Supplier.deleteMany({}),
    User.deleteMany({}),
    Organization.deleteMany({}),
  ]);

  await Promise.all([Event.syncIndexes(), SecurityEvent.syncIndexes()]);

  const org = await Organization.create({
    name: 'Northstar Industrial Supply',
    slug: 'northstar-industrial',
    settings: {
      defaultSlaDays: 5,
      currency: 'INR',
      blindReceiving: false,
      warehouseCanSeePrices: false,
      requireDriverSignatureOrReason: true,
      minDeliveryPhotos: 1,
      timezone: 'Asia/Kolkata',
      magicLinkTtlDays: 7,
      autoCloseReceiving: false,
      requireSupplierStepUp: false,
    },
  });

  const passwordHash = await bcrypt.hash('DemoPass123!', 10);

  const [admin, manager, warehouse] = await User.create([
    {
      name: 'Maya Chen',
      email: 'admin@proofchain.demo',
      passwordHash,
      role: 'Admin',
      orgId: org._id,
    },
    {
      name: 'Devon Brooks',
      email: 'manager@proofchain.demo',
      passwordHash,
      role: 'Manager',
      orgId: org._id,
    },
    {
      name: 'Carlos Rivera',
      email: 'warehouse@proofchain.demo',
      passwordHash,
      role: 'Warehouse',
      orgId: org._id,
    },
  ]);

  // 4 Suppliers
  const [apex, meridian, vanguard, titan] = await Supplier.create([
    {
      orgId: org._id,
      name: 'Apex Precision Components',
      email: 'claims@apexprecision.demo',
      contact: {
        person: 'Elena Vance',
        phone: '+91-98201-55142',
        address: '440 MIDC Industrial Area, Pune',
      },
      ratingMetrics: {
        onTimeRate: 94,
        accuracyRate: 92,
        disputeCount: 2,
        totalOrders: 14,
        totalShipments: 14,
        score: 4.5,
      },
    },
    {
      orgId: org._id,
      name: 'Meridian Packaging & Glass',
      email: 'dispatch@meridianpack.demo',
      contact: {
        person: 'Marcus Thorne',
        phone: '+91-98112-55198',
        address: '890 Logistics Park, Gurugram',
      },
      ratingMetrics: {
        onTimeRate: 88,
        accuracyRate: 85,
        disputeCount: 2,
        totalOrders: 11,
        totalShipments: 11,
        score: 3.9,
      },
    },
    {
      orgId: org._id,
      name: 'Vanguard Fasteners Corp',
      email: 'orders@vanguardfasteners.demo',
      contact: {
        person: 'Hannah Park',
        phone: '+91-98450-55174',
        address: '1200 Peenya Industrial Estate, Bengaluru',
      },
      ratingMetrics: {
        onTimeRate: 99,
        accuracyRate: 99.5,
        disputeCount: 0,
        totalOrders: 18,
        totalShipments: 18,
        score: 4.95,
      },
    },
    {
      orgId: org._id,
      name: 'Titan Hydraulics Pvt Ltd',
      email: 'ar@titanhydraulics.demo',
      contact: {
        person: 'Rohan Mehta',
        phone: '+91-99001-44210',
        address: '215 Ambattur Industrial Estate, Chennai',
      },
      ratingMetrics: {
        onTimeRate: 81,
        accuracyRate: 79,
        disputeCount: 3,
        totalOrders: 9,
        totalShipments: 9,
        score: 3.4,
      },
    },
  ]);

  await User.create({
    name: 'Elena Vance (Apex)',
    email: 'supplier@proofchain.demo',
    passwordHash,
    role: 'Supplier',
    orgId: org._id,
    supplierId: apex!._id,
  });

  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const orgIdStr = org._id.toString();
  const mgrIdStr = manager!._id.toString();
  const admIdStr = admin!._id.toString();
  const whIdStr = warehouse!._id.toString();

  // PO 1: Open dispute (500 ordered / 460 received = 40 short, ₹96,000.00) + internal & shared comments
  const po1 = await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1001',
    supplierId: apex!._id.toString(),
    lineItems: [
      { sku: 'IND-VLV-500', name: 'Stainless Check Valve 2"', orderedQty: 500, unitPrice: 240000 },
      { sku: 'IND-GSK-200', name: 'EPDM Flange Gasket', orderedQty: 200, unitPrice: 60000 },
    ],
    expectedDeliveryDate: new Date(now + 2 * day),
    status: 'Open',
  });
  const rec1 = await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po1._id.toString(),
    deliveryNo: 'DEL-1001-A',
    isFinalDelivery: true,
    lineItems: [
      { sku: 'IND-VLV-500', receivedQty: 460, damagedQty: 0, notes: 'Short 2 cartons (40 units)' },
      { sku: 'IND-GSK-200', receivedQty: 200, damagedQty: 0, notes: 'Count verified' },
    ],
    carrier: 'FreightLine Express',
    trackingNumber: 'FLX-8829104',
  });
  const seedPhotoBuf = loadSeedPhotoBuffer();
  await Promise.all([
    ensureUserParty({
      orgId: org._id,
      userId: admin!._id.toString(),
      name: admin!.name,
      email: admin!.email,
    }),
    ensureUserParty({
      orgId: org._id,
      userId: manager!._id.toString(),
      name: manager!.name,
      email: manager!.email,
    }),
    ensureUserParty({
      orgId: org._id,
      userId: warehouse!._id.toString(),
      name: warehouse!.name,
      email: warehouse!.email,
    }),
    ensureSupplierParty({
      orgId: org._id,
      supplierId: apex!._id,
      name: apex!.name,
      email: apex!.email,
    }),
    ensureSupplierParty({
      orgId: org._id,
      supplierId: meridian!._id,
      name: meridian!.name,
      email: meridian!.email,
    }),
    ensureSupplierParty({
      orgId: org._id,
      supplierId: vanguard!._id,
      name: vanguard!.name,
      email: vanguard!.email,
    }),
    ensureSupplierParty({
      orgId: org._id,
      supplierId: titan!._id,
      name: titan!.name,
      email: titan!.email,
    }),
  ]);

  // Attach genuine stored JPEG file so thumbnails load locally via /api/v1/evidence/:id/file with naturalWidth > 0
  await attachEvidence(orgIdStr, whIdStr, {
    shipmentId: rec1.shipment._id.toString(),
    type: 'photo',
    shareWithSupplier: true,
    uploadedByRole: 'Warehouse',
    file: {
      fieldname: 'file',
      originalname: 'dock-pallet-count.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: seedPhotoBuf,
      size: seedPhotoBuf.length,
    } as Express.Multer.File,
  });
  await addDisputeComment({
    orgId: orgIdStr,
    disputeId: rec1.dispute!._id.toString(),
    actorId: mgrIdStr,
    actorName: manager!.name,
    actorRole: 'Manager',
    body: 'Verified dock CCTV timestamp matches 460 cartons; hold remaining invoice portion.',
    visibility: 'internal',
  });
  await addDisputeComment({
    orgId: orgIdStr,
    disputeId: rec1.dispute!._id.toString(),
    actorId: mgrIdStr,
    actorName: manager!.name,
    actorRole: 'Manager',
    body: 'Please confirm carrier BOL carton tally for IND-VLV-500.',
    visibility: 'shared',
  });

  // PO 2: Partial + damaged final delivery -> Under Review with GST proposal
  const po2 = await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1002',
    supplierId: meridian!._id.toString(),
    lineItems: [
      {
        sku: 'GLS-PNL-09',
        name: 'Tempered Safety Panel 48x24',
        orderedQty: 500,
        unitPrice: 320000,
      },
    ],
    expectedDeliveryDate: new Date(now + 1 * day),
    status: 'Open',
  });
  await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po2._id.toString(),
    deliveryNo: 'DEL-1002-P1',
    isFinalDelivery: false,
    lineItems: [{ sku: 'GLS-PNL-09', receivedQty: 250, damagedQty: 0, notes: 'Split load 1 of 2' }],
    carrier: 'Midwest Freight',
  });
  const rec2 = await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po2._id.toString(),
    deliveryNo: 'DEL-1002-P2',
    isFinalDelivery: true,
    lineItems: [
      {
        sku: 'GLS-PNL-09',
        receivedQty: 250,
        damagedQty: 18,
        notes: 'Corner crate impact; 18 shattered',
      },
    ],
    carrier: 'Midwest Freight',
  });
  await transitionDispute({
    orgId: orgIdStr,
    disputeId: rec2.dispute!._id.toString(),
    actorId: mgrIdStr,
    actorRole: 'Manager',
    to: 'Under Review',
    expectedVersion: 0,
    reasonCode: 'evidence_audit',
    notes: 'Inspecting shattered crate photographs',
  });
  await proposeDisputeResolution({
    orgId: orgIdStr,
    disputeId: rec2.dispute!._id.toString(),
    actorId: mgrIdStr,
    actorRole: 'Manager',
    expectedVersion: 1,
    input: {
      type: 'credit_note',
      taxRateBps: 1800,
      notes: '18% GST credit note for damaged panels',
    },
  });

  // PO 3: Matched clean delivery
  const po3 = await createPurchaseOrder(orgIdStr, admIdStr, {
    poNumber: 'PO-2026-1003',
    supplierId: vanguard!._id.toString(),
    lineItems: [
      {
        sku: 'FST-BLT-M12',
        name: 'Grade-8 Hex Bolt M12 (Box/100)',
        orderedQty: 300,
        unitPrice: 140000,
      },
    ],
    expectedDeliveryDate: new Date(now + 4 * day),
    status: 'Open',
  });
  await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po3._id.toString(),
    deliveryNo: 'DEL-1003-A',
    isFinalDelivery: true,
    lineItems: [{ sku: 'FST-BLT-M12', receivedQty: 300, damagedQty: 0, notes: 'All sealed' }],
    carrier: 'Pacific Parcel',
  });

  // PO 4 & PO 5 & PO 6: Fresh Open POs kept clean for Receive Shipment E2E testing
  await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1004',
    supplierId: apex!._id.toString(),
    lineItems: [
      {
        sku: 'IND-PMP-500',
        name: 'Hydraulic Gear Pump 500 Series',
        orderedQty: 500,
        unitPrice: 200000,
      },
    ],
    expectedDeliveryDate: new Date(now + 3 * day),
    status: 'Open',
  });
  await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1005',
    supplierId: vanguard!._id.toString(),
    lineItems: [
      {
        sku: 'FST-NUT-500',
        name: 'Locking Flange Nut M12 (Pack)',
        orderedQty: 500,
        unitPrice: 120000,
      },
    ],
    expectedDeliveryDate: new Date(now + 5 * day),
    status: 'Open',
  });
  await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1006',
    supplierId: meridian!._id.toString(),
    blindReceiving: true,
    lineItems: [
      {
        sku: 'BLN-VAL-250',
        name: 'Blind Count Control Module',
        orderedQty: 250,
        unitPrice: 150000,
      },
    ],
    expectedDeliveryDate: new Date(now + 6 * day),
    status: 'Open',
  });

  // PO 7: Supplier Notified dispute (with active portal magic link issued & demo flag for live reversible tamper demo)
  const po7 = await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1007',
    supplierId: titan!._id.toString(),
    lineItems: [
      { sku: 'HYD-CYL-80', name: 'Hydraulic Cylinder 80mm', orderedQty: 120, unitPrice: 450000 },
    ],
    expectedDeliveryDate: new Date(now - 1 * day),
    status: 'Open',
  });
  await PurchaseOrder.updateOne({ _id: po7._id }, { $set: { isDemo: true } });
  const rec7 = await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po7._id.toString(),
    deliveryNo: 'DEL-1007-A',
    isFinalDelivery: true,
    lineItems: [
      { sku: 'HYD-CYL-80', receivedQty: 108, damagedQty: 0, notes: 'Short 12 cylinders' },
    ],
    carrier: 'Deccan Logistics',
  });
  const po7Link = await issueSupplierMagicLink(
    orgIdStr,
    rec7.dispute!._id.toString(),
    mgrIdStr,
    undefined,
    'Manager',
  );

  // PO 8: Supplier Responded dispute
  const po8 = await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1008',
    supplierId: apex!._id.toString(),
    lineItems: [
      {
        sku: 'IND-SNS-30',
        name: 'Pressure Transducer 0-400 bar',
        orderedQty: 200,
        unitPrice: 185000,
      },
    ],
    expectedDeliveryDate: new Date(now - 2 * day),
    status: 'Open',
  });
  const rec8 = await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po8._id.toString(),
    deliveryNo: 'DEL-1008-A',
    isFinalDelivery: true,
    lineItems: [
      { sku: 'IND-SNS-30', receivedQty: 190, damagedQty: 4, notes: '10 short + 4 bent pins' },
    ],
    carrier: 'Apex Fleet',
  });
  await issueSupplierMagicLink(
    orgIdStr,
    rec8.dispute!._id.toString(),
    mgrIdStr,
    undefined,
    'Manager',
  );
  await Dispute.updateOne(
    { _id: rec8.dispute!._id },
    {
      $set: {
        status: 'Supplier Responded',
        supplierResponse: {
          action: 'propose_replacement',
          responderName: 'Elena Vance',
          attested: true,
          message: 'Dispatching 14 replacement transducers on Thursday manifest',
          respondedAt: new Date(),
          respondedByEmail: apex!.email,
        },
      },
      $inc: { version: 1 },
    },
  );
  const supParty8 = await createExternalParty({
    orgId: org._id,
    kind: 'supplier',
    name: 'Elena Vance',
    email: apex!.email,
    supplierId: apex!._id,
  });
  const supNote8 = await createMutableNote({
    orgId: org._id,
    poId: po8._id,
    disputeId: rec8.dispute!._id,
    shipmentId: rec8.shipment._id,
    partyId: supParty8._id,
    kind: 'supplier_message',
    visibility: 'shared',
    body: 'Dispatching 14 replacement transducers on Thursday manifest',
  });
  await appendEvent({
    orgId: org._id,
    chainId: po8._id,
    shipmentId: rec8.shipment._id,
    type: 'SUPPLIER_RESPONDED',
    actor: `supplier:${apex!._id.toString()}`,
    payload: {
      disputeId: rec8.dispute!._id.toString(),
      action: 'propose_replacement',
      responderPartyId: supParty8._id.toString(),
      noteId: supNote8._id.toString(),
      contentSha256: supNote8.contentSha256,
    },
  });

  // PO 9: Escalated dispute (SLA breached)
  const po9 = await createPurchaseOrder(orgIdStr, admIdStr, {
    poNumber: 'PO-2026-1009',
    supplierId: titan!._id.toString(),
    lineItems: [
      {
        sku: 'HYD-HOSE-25',
        name: 'Braided High-Pressure Hose 25m',
        orderedQty: 80,
        unitPrice: 275000,
      },
    ],
    expectedDeliveryDate: new Date(now - 6 * day),
    status: 'Open',
  });
  const rec9 = await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po9._id.toString(),
    deliveryNo: 'DEL-1009-A',
    isFinalDelivery: true,
    lineItems: [{ sku: 'HYD-HOSE-25', receivedQty: 65, damagedQty: 0, notes: 'Short 15 coils' }],
    carrier: 'Titan Express',
  });
  await Dispute.updateOne(
    { _id: rec9.dispute!._id },
    { $set: { slaDeadline: new Date(now - 6 * 60 * 60 * 1000) } },
  );
  await transitionDispute({
    orgId: orgIdStr,
    disputeId: rec9.dispute!._id.toString(),
    actorId: 'system:scheduler',
    actorRole: 'system',
    to: 'Escalated',
    expectedVersion: 0,
    notes: 'Automated SLA breach escalation',
  });

  // PO 10: Resolved dispute (credit note settled, payment hold cleared)
  const po10 = await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1010',
    supplierId: meridian!._id.toString(),
    lineItems: [
      { sku: 'PKG-CRT-40', name: 'Heavy-Duty Export Crate', orderedQty: 150, unitPrice: 95000 },
    ],
    expectedDeliveryDate: new Date(now - 5 * day),
    status: 'Open',
  });
  const rec10 = await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po10._id.toString(),
    deliveryNo: 'DEL-1010-A',
    isFinalDelivery: true,
    lineItems: [{ sku: 'PKG-CRT-40', receivedQty: 140, damagedQty: 0, notes: 'Short 10 crates' }],
    carrier: 'Meridian Vans',
  });
  await resolveDispute(orgIdStr, rec10.dispute!._id.toString(), mgrIdStr, 'Manager', {
    type: 'credit_note',
    faultParty: 'supplier',
    amount: 950000,
    supplierAgreed: true,
    closingNote: 'Credit note #CN-402 applied against invoice',
    expectedVersion: 0,
  });

  // PO 11: Partially Received (no dispute yet)
  const po11 = await createPurchaseOrder(orgIdStr, mgrIdStr, {
    poNumber: 'PO-2026-1011',
    supplierId: titan!._id.toString(),
    lineItems: [
      { sku: 'HYD-FIT-12', name: 'Brass Compression Fitting', orderedQty: 1000, unitPrice: 45000 },
    ],
    expectedDeliveryDate: new Date(now + 7 * day),
    status: 'Open',
  });
  await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po11._id.toString(),
    deliveryNo: 'DEL-1011-P1',
    isFinalDelivery: false,
    lineItems: [{ sku: 'HYD-FIT-12', receivedQty: 600, damagedQty: 0, notes: 'First tranche' }],
    carrier: 'Titan Express',
  });

  // PO 12: Clearly labelled TAMPERED DEMO PO (isDemo: true) so integrity tamper states can be demoed immediately
  const po12 = await createPurchaseOrder(orgIdStr, admIdStr, {
    poNumber: 'PO-2026-1012-TAMPERED-DEMO',
    supplierId: apex!._id.toString(),
    lineItems: [
      {
        sku: 'DMO-TMP-100',
        name: 'Demo Tamper Inspection Kit',
        orderedQty: 100,
        unitPrice: 100000,
      },
    ],
    expectedDeliveryDate: new Date(now - 2 * day),
    status: 'Open',
  });
  await PurchaseOrder.updateOne({ _id: po12._id }, { $set: { isDemo: true } });
  await createAndReconcileShipment(orgIdStr, whIdStr, {
    poId: po12._id.toString(),
    deliveryNo: 'DEL-1012-DEMO',
    isFinalDelivery: true,
    lineItems: [
      { sku: 'DMO-TMP-100', receivedQty: 90, damagedQty: 0, notes: '10 missing in demo' },
    ],
    carrier: 'Demo Carrier',
  });
  // Deliberately alter event seq 1 payload directly in raw collection so verifyChain reports brokenAtIndex=1
  await Event.collection.updateOne(
    { chainId: po12._id, seq: 1 },
    { $set: { 'payload.demoTamperedNote': 'TAMPERED_IN_DB_BY_SEED_DEMO' } },
  );

  const [chain1, chain12] = await Promise.all([verifyChain(po1._id), verifyChain(po12._id)]);
  if (!chain12.valid) {
    await recordIntegrityFailureDetected({
      orgId: org._id,
      poId: po12._id,
      brokenAtIndex: chain12.brokenAtIndex,
      reason: chain12.reason ?? 'Demo chain tamper seeded',
    });
  }

  console.log('[Seed] Complete! 12 POs, 4 Suppliers, disputes across all 6 statuses.');
  console.log('[Seed] Demo credentials (password: DemoPass123!):');
  console.log('  Admin:     admin@proofchain.demo');
  console.log('  Manager:   manager@proofchain.demo');
  console.log('  Warehouse: warehouse@proofchain.demo');
  console.log('  Supplier:  supplier@proofchain.demo');
  console.log(`[Seed] PO-2026-1001 valid=${chain1.valid} (events=${chain1.totalEvents})`);
  console.log(
    `[Seed] PO-2026-1012-TAMPERED-DEMO valid=${chain12.valid} brokenAtIndex=${chain12.brokenAtIndex}`,
  );
  console.log(`[Seed] Sample Supplier Portal URL (PO-2026-1007): ${po7Link.portalPath}`);

  await disconnectDB();
}

if (require.main === module) {
  runSeed().catch((err) => {
    console.error('[Seed] Failed:', err);
    process.exit(1);
  });
}
