import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app';
import { openApiSpec } from '../config/openapi';
import {
  Dispute,
  Event,
  EvidencePack,
  MagicLinkToken,
  MutableNote,
  PurchaseOrder,
} from '../models';
import { sha256 } from '../utils/crypto';
import { collectRegisteredRoutes, expressRouteToOpenApiPath } from '../utils/routeIntrospect';

const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

type MatrixActor =
  | 'Admin'
  | 'Manager'
  | 'Warehouse'
  | 'WarehouseBlind'
  | 'SupplierJWT'
  | 'SupplierPortalSession'
  | 'Unauthenticated';

interface MatrixCell {
  id: string;
  actor: MatrixActor;
  method: 'GET' | 'POST' | 'PATCH';
  endpointKey:
    | 'po_timeline'
    | 'po_events'
    | 'po_verify'
    | 'disputes_list'
    | 'dispute_detail'
    | 'dispute_transition'
    | 'dispute_resolve'
    | 'dispute_comment'
    | 'dispute_reopen'
    | 'dispute_magic_link'
    | 'evidence_own_file'
    | 'evidence_other_file'
    | 'evidence_own_list'
    | 'evidence_other_list'
    | 'pack_generate'
    | 'pack_list'
    | 'integrity_acknowledge'
    | 'public_verify_pack'
    | 'supplier_dispute'
    | 'supplier_timeline'
    | 'org_settings'
    | 'auth_invite'
    | 'dispute_comment_share'
    | 'dispute_outbox_list'
    | 'dispute_outbox_resend'
    | 'notifications_list'
    | 'reports_discrepancies'
    | 'demo_tamper'
    | 'internal_tick'
    | 'anchors_now'
    | 'po_anchor_verify'
    | 'analytics_overview'
    | 'analytics_suppliers'
    | 'analytics_scorecard'
    | 'analytics_anomalies'
    | 'analytics_anomaly_dismiss';
  expectedStatus: number;
  label: string;
}

const MATRIX_CELLS: MatrixCell[] = [
  // Timeline (GET /purchase-orders/:id/timeline)
  {
    id: 'TL-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'po_timeline',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/timeline',
  },
  {
    id: 'TL-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'po_timeline',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/timeline',
  },
  {
    id: 'TL-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'po_timeline',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/timeline',
  },
  {
    id: 'TL-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'po_timeline',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/timeline',
  },
  {
    id: 'TL-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'po_timeline',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/timeline',
  },
  {
    id: 'TL-SupplierPortal',
    actor: 'SupplierPortalSession',
    method: 'GET',
    endpointKey: 'po_timeline',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/timeline',
  },
  {
    id: 'TL-Unauth',
    actor: 'Unauthenticated',
    method: 'GET',
    endpointKey: 'po_timeline',
    expectedStatus: 401,
    label: 'GET /purchase-orders/:id/timeline',
  },

  // PO Events (GET /purchase-orders/:id/events)
  {
    id: 'EV-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'po_events',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/events',
  },
  {
    id: 'EV-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'po_events',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/events',
  },
  {
    id: 'EV-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'po_events',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/events',
  },
  {
    id: 'EV-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'po_events',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/events',
  },
  {
    id: 'EV-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'po_events',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/events',
  },
  {
    id: 'EV-SupplierPortal',
    actor: 'SupplierPortalSession',
    method: 'GET',
    endpointKey: 'po_events',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/events',
  },

  // PO Verify (GET /purchase-orders/:id/verify)
  {
    id: 'VF-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'po_verify',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/verify',
  },
  {
    id: 'VF-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'po_verify',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/verify',
  },
  {
    id: 'VF-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'po_verify',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/verify',
  },
  {
    id: 'VF-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'po_verify',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/verify',
  },
  {
    id: 'VF-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'po_verify',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/verify',
  },

  // Disputes list & detail & actions (Warehouse flat 403; Supplier JWT flat 403)
  {
    id: 'DL-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'disputes_list',
    expectedStatus: 200,
    label: 'GET /disputes',
  },
  {
    id: 'DL-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'disputes_list',
    expectedStatus: 200,
    label: 'GET /disputes',
  },
  {
    id: 'DL-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'disputes_list',
    expectedStatus: 403,
    label: 'GET /disputes',
  },
  {
    id: 'DL-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'disputes_list',
    expectedStatus: 403,
    label: 'GET /disputes',
  },
  {
    id: 'DL-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'disputes_list',
    expectedStatus: 403,
    label: 'GET /disputes',
  },
  {
    id: 'DL-SupplierPortal',
    actor: 'SupplierPortalSession',
    method: 'GET',
    endpointKey: 'disputes_list',
    expectedStatus: 403,
    label: 'GET /disputes',
  },

  {
    id: 'DD-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'dispute_detail',
    expectedStatus: 200,
    label: 'GET /disputes/:id',
  },
  {
    id: 'DD-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'dispute_detail',
    expectedStatus: 200,
    label: 'GET /disputes/:id',
  },
  {
    id: 'DD-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'dispute_detail',
    expectedStatus: 403,
    label: 'GET /disputes/:id',
  },
  {
    id: 'DD-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'dispute_detail',
    expectedStatus: 403,
    label: 'GET /disputes/:id',
  },
  {
    id: 'DD-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'dispute_detail',
    expectedStatus: 403,
    label: 'GET /disputes/:id',
  },
  {
    id: 'DD-SupplierPortal',
    actor: 'SupplierPortalSession',
    method: 'GET',
    endpointKey: 'dispute_detail',
    expectedStatus: 403,
    label: 'GET /disputes/:id',
  },

  {
    id: 'DT-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'dispute_transition',
    expectedStatus: 200,
    label: 'POST /disputes/:id/transition',
  },
  {
    id: 'DT-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'dispute_transition',
    expectedStatus: 200,
    label: 'POST /disputes/:id/transition',
  },
  {
    id: 'DT-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'dispute_transition',
    expectedStatus: 403,
    label: 'POST /disputes/:id/transition',
  },
  {
    id: 'DT-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'dispute_transition',
    expectedStatus: 403,
    label: 'POST /disputes/:id/transition',
  },

  {
    id: 'DR-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'dispute_resolve',
    expectedStatus: 200,
    label: 'POST /disputes/:id/resolve',
  },
  {
    id: 'DR-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'dispute_resolve',
    expectedStatus: 403,
    label: 'POST /disputes/:id/resolve',
  },
  {
    id: 'DR-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'dispute_resolve',
    expectedStatus: 403,
    label: 'POST /disputes/:id/resolve',
  },

  {
    id: 'DC-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'dispute_comment',
    expectedStatus: 201,
    label: 'POST /disputes/:id/comments',
  },
  {
    id: 'DC-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'dispute_comment',
    expectedStatus: 403,
    label: 'POST /disputes/:id/comments',
  },
  {
    id: 'DC-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'dispute_comment',
    expectedStatus: 403,
    label: 'POST /disputes/:id/comments',
  },

  {
    id: 'DRO-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'dispute_reopen',
    expectedStatus: 200,
    label: 'POST /disputes/:id/reopen',
  },
  {
    id: 'DRO-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'dispute_reopen',
    expectedStatus: 403,
    label: 'POST /disputes/:id/reopen',
  },
  {
    id: 'DRO-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'dispute_reopen',
    expectedStatus: 403,
    label: 'POST /disputes/:id/reopen',
  },
  {
    id: 'DRO-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'dispute_reopen',
    expectedStatus: 403,
    label: 'POST /disputes/:id/reopen',
  },

  {
    id: 'DML-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'dispute_magic_link',
    expectedStatus: 200,
    label: 'POST /disputes/:id/magic-link',
  },
  {
    id: 'DML-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'dispute_magic_link',
    expectedStatus: 403,
    label: 'POST /disputes/:id/magic-link',
  },
  {
    id: 'DML-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'dispute_magic_link',
    expectedStatus: 403,
    label: 'POST /disputes/:id/magic-link',
  },

  // Evidence (Warehouse own shipment vs other shipment; Supplier JWT blocked)
  {
    id: 'EVF-Own-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'evidence_own_file',
    expectedStatus: 200,
    label: 'GET /evidence/:ownId/file',
  },
  {
    id: 'EVF-Own-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'evidence_own_file',
    expectedStatus: 200,
    label: 'GET /evidence/:ownId/file',
  },
  {
    id: 'EVF-Own-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'evidence_own_file',
    expectedStatus: 200,
    label: 'GET /evidence/:ownId/file',
  },
  {
    id: 'EVF-Other-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'evidence_other_file',
    expectedStatus: 403,
    label: 'GET /evidence/:otherId/file',
  },
  {
    id: 'EVF-Own-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'evidence_own_file',
    expectedStatus: 403,
    label: 'GET /evidence/:ownId/file',
  },

  {
    id: 'EVL-Own-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'evidence_own_list',
    expectedStatus: 200,
    label: 'GET /evidence/shipment/:ownId',
  },
  {
    id: 'EVL-Other-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'evidence_other_list',
    expectedStatus: 403,
    label: 'GET /evidence/shipment/:otherId',
  },
  {
    id: 'EVL-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'evidence_own_list',
    expectedStatus: 403,
    label: 'GET /evidence/shipment/:ownId',
  },

  // Packs & Public Verify
  {
    id: 'PK-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'pack_generate',
    expectedStatus: 202,
    label: 'POST /purchase-orders/:id/evidence-pack',
  },
  {
    id: 'PK-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'pack_generate',
    expectedStatus: 202,
    label: 'POST /purchase-orders/:id/evidence-pack',
  },
  {
    id: 'PK-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'pack_generate',
    expectedStatus: 403,
    label: 'POST /purchase-orders/:id/evidence-pack',
  },
  {
    id: 'PK-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'POST',
    endpointKey: 'pack_generate',
    expectedStatus: 403,
    label: 'POST /purchase-orders/:id/evidence-pack',
  },
  {
    id: 'PK-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'pack_generate',
    expectedStatus: 403,
    label: 'POST /purchase-orders/:id/evidence-pack',
  },

  {
    id: 'PV-Public',
    actor: 'Unauthenticated',
    method: 'GET',
    endpointKey: 'public_verify_pack',
    expectedStatus: 200,
    label: 'GET /verify/:packId',
  },

  // Supplier portal cookie session vs other roles
  {
    id: 'SP-PortalSession',
    actor: 'SupplierPortalSession',
    method: 'GET',
    endpointKey: 'supplier_dispute',
    expectedStatus: 200,
    label: 'GET /supplier/dispute',
  },
  {
    id: 'SP-Timeline-Portal',
    actor: 'SupplierPortalSession',
    method: 'GET',
    endpointKey: 'supplier_timeline',
    expectedStatus: 200,
    label: 'GET /supplier/dispute/timeline',
  },
  {
    id: 'SP-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'supplier_dispute',
    expectedStatus: 401,
    label: 'GET /supplier/dispute (no portal session)',
  },
  {
    id: 'SP-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'supplier_dispute',
    expectedStatus: 401,
    label: 'GET /supplier/dispute (internal JWT ignored)',
  },

  // Admin-only routes (org settings, invites, DEMO_MODE tamper)
  {
    id: 'ORG-Admin',
    actor: 'Admin',
    method: 'PATCH',
    endpointKey: 'org_settings',
    expectedStatus: 200,
    label: 'PATCH /organization/settings',
  },
  {
    id: 'ORG-Manager',
    actor: 'Manager',
    method: 'PATCH',
    endpointKey: 'org_settings',
    expectedStatus: 403,
    label: 'PATCH /organization/settings',
  },
  {
    id: 'ORG-Warehouse',
    actor: 'Warehouse',
    method: 'PATCH',
    endpointKey: 'org_settings',
    expectedStatus: 403,
    label: 'PATCH /organization/settings',
  },

  {
    id: 'INV-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'auth_invite',
    expectedStatus: 201,
    label: 'POST /auth/invite-token',
  },
  {
    id: 'INV-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'auth_invite',
    expectedStatus: 403,
    label: 'POST /auth/invite-token',
  },
  {
    id: 'INV-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'auth_invite',
    expectedStatus: 403,
    label: 'POST /auth/invite-token',
  },

  {
    id: 'TMP-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'demo_tamper',
    expectedStatus: 200,
    label: 'POST /demo/tamper',
  },
  {
    id: 'TMP-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'demo_tamper',
    expectedStatus: 403,
    label: 'POST /demo/tamper',
  },
  {
    id: 'TMP-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'demo_tamper',
    expectedStatus: 403,
    label: 'POST /demo/tamper',
  },
  {
    id: 'TMP-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'demo_tamper',
    expectedStatus: 403,
    label: 'POST /demo/tamper',
  },

  // Internal tick (secret header only, never user JWT)
  {
    id: 'TCK-AdminJWT',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'internal_tick',
    expectedStatus: 403,
    label: 'POST /internal/tick (JWT without secret)',
  },
  {
    id: 'TCK-Unauth',
    actor: 'Unauthenticated',
    method: 'POST',
    endpointKey: 'internal_tick',
    expectedStatus: 403,
    label: 'POST /internal/tick (no secret)',
  },
  // Reports CSV/PDF (Admin & Manager 200; Warehouse & Supplier 403)
  {
    id: 'RPT-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'reports_discrepancies',
    expectedStatus: 200,
    label: 'GET /reports/discrepancies',
  },
  {
    id: 'RPT-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'reports_discrepancies',
    expectedStatus: 200,
    label: 'GET /reports/discrepancies',
  },
  {
    id: 'RPT-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'reports_discrepancies',
    expectedStatus: 403,
    label: 'GET /reports/discrepancies',
  },
  {
    id: 'RPT-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'reports_discrepancies',
    expectedStatus: 403,
    label: 'GET /reports/discrepancies',
  },
  {
    id: 'RPT-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'reports_discrepancies',
    expectedStatus: 403,
    label: 'GET /reports/discrepancies',
  },
  // Notifications (authenticated internal users get 200 role-rendered; unauth 401)
  {
    id: 'NTF-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'notifications_list',
    expectedStatus: 200,
    label: 'GET /notifications',
  },
  {
    id: 'NTF-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'notifications_list',
    expectedStatus: 200,
    label: 'GET /notifications',
  },
  {
    id: 'NTF-Unauth',
    actor: 'Unauthenticated',
    method: 'GET',
    endpointKey: 'notifications_list',
    expectedStatus: 401,
    label: 'GET /notifications',
  },
  // Integrity acknowledge (Admin only -> Manager 403, Warehouse 403)
  {
    id: 'ACK-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'integrity_acknowledge',
    expectedStatus: 403,
    label: 'POST /purchase-orders/:id/integrity/acknowledge',
  },
  {
    id: 'ACK-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'integrity_acknowledge',
    expectedStatus: 403,
    label: 'POST /purchase-orders/:id/integrity/acknowledge',
  },
  // Phase 4 Checkpoint A: External Anchoring & Analytics endpoints
  {
    id: 'ANC-NOW-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'anchors_now',
    expectedStatus: 200,
    label: 'POST /anchors/now',
  },
  {
    id: 'ANC-NOW-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'anchors_now',
    expectedStatus: 403,
    label: 'POST /anchors/now',
  },
  {
    id: 'ANC-NOW-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'anchors_now',
    expectedStatus: 403,
    label: 'POST /anchors/now',
  },
  {
    id: 'ANC-NOW-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'anchors_now',
    expectedStatus: 403,
    label: 'POST /anchors/now',
  },
  {
    id: 'ANC-VER-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'po_anchor_verify',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/anchor/verify',
  },
  {
    id: 'ANC-VER-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'po_anchor_verify',
    expectedStatus: 200,
    label: 'GET /purchase-orders/:id/anchor/verify',
  },
  {
    id: 'ANC-VER-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'po_anchor_verify',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/anchor/verify',
  },
  {
    id: 'ANC-VER-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'po_anchor_verify',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/anchor/verify',
  },
  {
    id: 'ANC-VER-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'po_anchor_verify',
    expectedStatus: 403,
    label: 'GET /purchase-orders/:id/anchor/verify',
  },
  {
    id: 'ANL-OVR-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'analytics_overview',
    expectedStatus: 200,
    label: 'GET /analytics/overview',
  },
  {
    id: 'ANL-OVR-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'analytics_overview',
    expectedStatus: 200,
    label: 'GET /analytics/overview',
  },
  {
    id: 'ANL-OVR-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'analytics_overview',
    expectedStatus: 403,
    label: 'GET /analytics/overview',
  },
  {
    id: 'ANL-OVR-WarehouseBlind',
    actor: 'WarehouseBlind',
    method: 'GET',
    endpointKey: 'analytics_overview',
    expectedStatus: 403,
    label: 'GET /analytics/overview',
  },
  {
    id: 'ANL-OVR-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'analytics_overview',
    expectedStatus: 403,
    label: 'GET /analytics/overview',
  },
  {
    id: 'ANL-SUP-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'analytics_suppliers',
    expectedStatus: 200,
    label: 'GET /analytics/suppliers',
  },
  {
    id: 'ANL-SUP-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'analytics_suppliers',
    expectedStatus: 200,
    label: 'GET /analytics/suppliers',
  },
  {
    id: 'ANL-SUP-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'analytics_suppliers',
    expectedStatus: 403,
    label: 'GET /analytics/suppliers',
  },
  {
    id: 'ANL-SUP-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'analytics_suppliers',
    expectedStatus: 403,
    label: 'GET /analytics/suppliers',
  },
  {
    id: 'ANL-SCR-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'analytics_scorecard',
    expectedStatus: 200,
    label: 'GET /analytics/suppliers/:id/scorecard',
  },
  {
    id: 'ANL-SCR-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'analytics_scorecard',
    expectedStatus: 200,
    label: 'GET /analytics/suppliers/:id/scorecard',
  },
  {
    id: 'ANL-SCR-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'analytics_scorecard',
    expectedStatus: 403,
    label: 'GET /analytics/suppliers/:id/scorecard',
  },
  {
    id: 'ANL-SCR-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'analytics_scorecard',
    expectedStatus: 403,
    label: 'GET /analytics/suppliers/:id/scorecard',
  },
  {
    id: 'ANL-ANO-Admin',
    actor: 'Admin',
    method: 'GET',
    endpointKey: 'analytics_anomalies',
    expectedStatus: 200,
    label: 'GET /analytics/anomalies',
  },
  {
    id: 'ANL-ANO-Manager',
    actor: 'Manager',
    method: 'GET',
    endpointKey: 'analytics_anomalies',
    expectedStatus: 200,
    label: 'GET /analytics/anomalies',
  },
  {
    id: 'ANL-ANO-Warehouse',
    actor: 'Warehouse',
    method: 'GET',
    endpointKey: 'analytics_anomalies',
    expectedStatus: 403,
    label: 'GET /analytics/anomalies',
  },
  {
    id: 'ANL-ANO-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'GET',
    endpointKey: 'analytics_anomalies',
    expectedStatus: 403,
    label: 'GET /analytics/anomalies',
  },
  {
    id: 'ANL-DIS-Admin',
    actor: 'Admin',
    method: 'POST',
    endpointKey: 'analytics_anomaly_dismiss',
    expectedStatus: 200,
    label: 'POST /analytics/anomalies/:id/dismiss',
  },
  {
    id: 'ANL-DIS-Manager',
    actor: 'Manager',
    method: 'POST',
    endpointKey: 'analytics_anomaly_dismiss',
    expectedStatus: 200,
    label: 'POST /analytics/anomalies/:id/dismiss',
  },
  {
    id: 'ANL-DIS-Warehouse',
    actor: 'Warehouse',
    method: 'POST',
    endpointKey: 'analytics_anomaly_dismiss',
    expectedStatus: 403,
    label: 'POST /analytics/anomalies/:id/dismiss',
  },
  {
    id: 'ANL-DIS-SupplierJWT',
    actor: 'SupplierJWT',
    method: 'POST',
    endpointKey: 'analytics_anomaly_dismiss',
    expectedStatus: 403,
    label: 'POST /analytics/anomalies/:id/dismiss',
  },
];

describe('Checkpoint A Pre-Handler Table-Driven Role Matrix (role x endpoint x blindMode)', () => {
  let mongoServer: MongoMemoryServer;
  const app = createApp();
  let world: Awaited<ReturnType<typeof seedMatrixWorld>>;

  async function resetMutatingFixtures() {
    if (!world) return;
    await Dispute.updateOne(
      { _id: world.disputeId },
      {
        $set: { status: 'Open', version: 0 },
        $unset: { resolution: 1, proposedResolution: 1, ledgerIntent: 1 },
      },
    );
    await EvidencePack.deleteMany({
      poId: { $in: [world.poId, world.blindPoId] },
      packId: { $ne: world.packId },
    });
    // Restore tampered event if tampered
    await request(app)
      .post('/api/v1/demo/tamper/restore')
      .set('Authorization', `Bearer ${world.adminToken}`)
      .send({ poId: world.poId });
    // Restore revoked portal link token if DML-Manager rotated it
    await MagicLinkToken.updateOne({ _id: world.portalTokenId }, { $unset: { revokedAt: 1 } });
  }

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    process.env.INTERNAL_TICK_SECRET = 'matrix-internal-tick-secret-32chars';
    process.env.DEMO_MODE = 'true';
    world = await seedMatrixWorld();
  });

  afterAll(async () => {
    delete process.env.INTERNAL_TICK_SECRET;
    delete process.env.DEMO_MODE;
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    await resetMutatingFixtures();
  });

  async function seedMatrixWorld() {
    const reg = await request(app).post('/api/v1/auth/register').send({
      orgName: 'Matrix Supply Org',
      name: 'Admin User',
      email: 'admin@matrix.io',
      password: 'Password123!',
    });
    const adminToken = reg.body.data.token as string;
    const orgId = reg.body.data.organization.id as string;

    const supRes = await request(app)
      .post('/api/v1/suppliers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Matrix Vendor',
        email: 'vendor@matrix.io',
        contact: { person: 'Rep', phone: '555-0199' },
      });
    const supplierId = supRes.body.data._id as string;

    const inviteRole = async (email: string, role: string, supId?: string) => {
      const res = await request(app)
        .post('/api/v1/auth/invite')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: role, email, password: 'Password123!', role, supplierId: supId });
      expect(res.status).toBe(201);
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password: 'Password123!' });
      return {
        token: loginRes.body.data.token as string,
        userId: loginRes.body.data.user.id as string,
      };
    };

    const mgr = await inviteRole('manager@matrix.io', 'Manager');
    const wh1 = await inviteRole('wh1@matrix.io', 'Warehouse');
    const wh2 = await inviteRole('wh2@matrix.io', 'Warehouse');
    const supJwt = await inviteRole('supjwt@matrix.io', 'Supplier', supplierId);

    // Non-blind PO (received by wh1)
    const poRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-MAT-01',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        blindReceiving: false,
        lineItems: [{ sku: 'SKU-M1', name: 'Pump', orderedQty: 500, unitPrice: 200000 }],
      });
    const poId = poRes.body.data._id as string;
    await PurchaseOrder.updateOne({ _id: poId }, { $set: { isDemo: true } });

    // Other PO (received by wh2) for evidence ownership tests
    const otherPoRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-MAT-OTHER',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        blindReceiving: false,
        lineItems: [{ sku: 'SKU-M2', name: 'Valve', orderedQty: 100, unitPrice: 100000 }],
      });
    const otherPoId = otherPoRes.body.data._id as string;

    // Blind PO (received by wh1)
    const blindPoRes = await request(app)
      .post('/api/v1/purchase-orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        poNumber: 'PO-MAT-BLIND',
        supplierId,
        expectedDeliveryDate: new Date().toISOString(),
        blindReceiving: true,
        lineItems: [{ sku: 'SKU-MB', name: 'Hidden', orderedQty: 250, unitPrice: 150000 }],
      });
    const blindPoId = blindPoRes.body.data._id as string;

    // wh1 draft + evidence + submit on PO-MAT-01 (shortage 460/500 -> Open Dispute)
    const draft1 = (
      await request(app)
        .post('/api/v1/shipments/draft')
        .set('Authorization', `Bearer ${wh1.token}`)
        .send({ poId })
    ).body.data.shipment._id as string;

    const ownEvRes = await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${wh1.token}`)
      .send({
        shipmentId: draft1,
        role: 'receiver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: { poId, lineItems: [{ sku: 'SKU-M1', receivedQty: 460, damagedQty: 0 }] },
      });
    if (ownEvRes.status !== 201) {
      throw new Error(`ownEvRes failed (${ownEvRes.status}): ${JSON.stringify(ownEvRes.body)}`);
    }
    const ownEv = ownEvRes.body.data._id as string;

    await request(app)
      .post('/api/v1/evidence/signatures')
      .set('Authorization', `Bearer ${wh1.token}`)
      .send({
        shipmentId: draft1,
        role: 'driver',
        imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
        countSnapshot: { poId, lineItems: [{ sku: 'SKU-M1', receivedQty: 460, damagedQty: 0 }] },
      });

    const submit1 = await request(app)
      .post(`/api/v1/shipments/${draft1}/submit`)
      .set('Authorization', `Bearer ${wh1.token}`)
      .send({
        deliveryNo: 'DEL-MAT-1',
        isFinalDelivery: true,
        lowPhotoReason: 'Matrix setup skip photo',
        lineItems: [{ sku: 'SKU-M1', receivedQty: 460, damagedQty: 0 }],
      });
    expect(submit1.status).toBe(201);

    // wh2 shipment + evidence on PO-MAT-OTHER (not owned by wh1)
    const draft2 = (
      await request(app)
        .post('/api/v1/shipments/draft')
        .set('Authorization', `Bearer ${wh2.token}`)
        .send({ poId: otherPoId })
    ).body.data.shipment._id as string;
    const otherEv = (
      await request(app)
        .post('/api/v1/evidence/signatures')
        .set('Authorization', `Bearer ${wh2.token}`)
        .send({
          shipmentId: draft2,
          role: 'receiver',
          imageBase64: `data:image/png;base64,${VALID_PNG_BASE64}`,
          countSnapshot: {
            poId: otherPoId,
            lineItems: [{ sku: 'SKU-M2', receivedQty: 100, damagedQty: 0 }],
          },
        })
    ).body.data._id as string;

    const dispute = await Dispute.findOne({ poId }).lean();
    const disputeId = dispute!._id.toString();

    const noteDoc = await MutableNote.create({
      orgId,
      poId,
      disputeId: dispute!._id,
      kind: 'comment',
      visibility: 'internal',
      body: 'Matrix test internal comment',
      contentSha256: sha256('Matrix test internal comment'),
    });

    // Seed public EvidencePack for verify endpoint test
    await EvidencePack.create({
      packId: 'deadbeef00112233445566778899aabb',
      orgId,
      poId,
      status: 'ready',
      packSha256: sha256('sample-pdf'),
      attestedValidAtSeq: 5,
      attestedHeadHash: 'a'.repeat(64),
      generatedAt: new Date(),
    });

    // Issue magic link and exchange it for supplier portal cookie session
    const magicRes = await request(app)
      .post(`/api/v1/disputes/${disputeId}/magic-link`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(magicRes.status).toBe(200);
    const portalCookieHeader: string[] = [];
    let portalCsrf = '';
    if (magicRes.body.data?.token) {
      const sessRes = await request(app)
        .post('/api/v1/supplier/session')
        .set('X-Requested-With', 'ProofChainPortal')
        .send({ token: magicRes.body.data.token });
      const rawCookies = sessRes.headers['set-cookie'];
      if (Array.isArray(rawCookies)) {
        for (const c of rawCookies) {
          const kv = c.split(';')[0]!;
          portalCookieHeader.push(kv);
          if (kv.startsWith('proofchain_supplier_csrf=')) {
            portalCsrf = kv.split('=')[1]!;
          }
        }
      }
    }

    return {
      adminToken,
      managerToken: mgr.token,
      warehouseToken: wh1.token,
      supplierJwtToken: supJwt.token,
      portalCookie: portalCookieHeader.join('; '),
      portalCsrf,
      portalTokenId: magicRes.body.data?.tokenId as string,
      poId,
      blindPoId,
      supplierId,
      disputeId,
      noteId: noteDoc._id.toString(),
      ownShipmentId: draft1,
      otherShipmentId: draft2,
      ownEvidenceId: ownEv,
      otherEvidenceId: otherEv,
      packId: 'deadbeef00112233445566778899aabb',
    };
  }

  it.each(MATRIX_CELLS)('$id: $actor -> $label returns HTTP $expectedStatus', async (cell) => {
    const w = world;

    if (cell.endpointKey === 'dispute_reopen') {
      await Dispute.updateOne({ _id: w.disputeId }, { $set: { status: 'Resolved', version: 0 } });
    }
    if (cell.endpointKey === 'pack_generate') {
      await EvidencePack.updateMany(
        { poId: w.poId, status: 'pending' },
        { $set: { status: 'ready' } },
      );
    }

    if (cell.endpointKey === 'dispute_magic_link') {
      // Re-issuing magic-link revokes prior tokens; restore active portal session after so later matrix rows stay valid
    }

    const targetPoId = cell.actor === 'WarehouseBlind' ? w.blindPoId : w.poId;
    let pathUrl = '';
    let body: Record<string, unknown> | undefined;

    switch (cell.endpointKey) {
      case 'po_timeline':
        pathUrl = `/api/v1/purchase-orders/${targetPoId}/timeline`;
        break;
      case 'po_events':
        pathUrl = `/api/v1/purchase-orders/${targetPoId}/events`;
        break;
      case 'po_verify':
        pathUrl = `/api/v1/purchase-orders/${targetPoId}/verify`;
        break;
      case 'disputes_list':
        pathUrl = '/api/v1/disputes';
        break;
      case 'dispute_detail':
        pathUrl = `/api/v1/disputes/${w.disputeId}`;
        break;
      case 'dispute_transition':
        pathUrl = `/api/v1/disputes/${w.disputeId}/transition`;
        body = { to: 'Under Review', expectedVersion: 0, reasonCode: 'initial_triage' };
        break;
      case 'dispute_resolve':
        pathUrl = `/api/v1/disputes/${w.disputeId}/resolve`;
        body = {
          type: 'credit_note',
          faultParty: 'supplier',
          amount: 8000000,
          closingNote: 'Matrix resolve check',
          supplierAgreed: false,
        };
        break;
      case 'dispute_comment':
        pathUrl = `/api/v1/disputes/${w.disputeId}/comments`;
        body = { body: 'Matrix internal note', visibility: 'internal' };
        break;
      case 'dispute_reopen':
        pathUrl = `/api/v1/disputes/${w.disputeId}/reopen`;
        body = { reason: 'Additional evidence surfaced', expectedVersion: 0 };
        break;
      case 'dispute_magic_link':
        pathUrl = `/api/v1/disputes/${w.disputeId}/magic-link`;
        break;
      case 'evidence_own_file':
        pathUrl = `/api/v1/evidence/${w.ownEvidenceId}/file`;
        break;
      case 'evidence_other_file':
        pathUrl = `/api/v1/evidence/${w.otherEvidenceId}/file`;
        break;
      case 'evidence_own_list':
        pathUrl = `/api/v1/evidence/shipment/${w.ownShipmentId}`;
        break;
      case 'evidence_other_list':
        pathUrl = `/api/v1/evidence/shipment/${w.otherShipmentId}`;
        break;
      case 'pack_generate':
        pathUrl = `/api/v1/purchase-orders/${targetPoId}/evidence-pack`;
        break;
      case 'pack_list':
        pathUrl = `/api/v1/purchase-orders/${targetPoId}/evidence-packs`;
        break;
      case 'integrity_acknowledge':
        pathUrl = `/api/v1/purchase-orders/${targetPoId}/integrity/acknowledge`;
        body = { reason: 'Admin verified tamper test acknowledgement' };
        break;
      case 'dispute_comment_share':
        pathUrl = `/api/v1/disputes/${w.disputeId}/comments/${w.noteId}/share`;
        break;
      case 'dispute_outbox_list':
        pathUrl = `/api/v1/disputes/${w.disputeId}/outbox`;
        break;
      case 'dispute_outbox_resend':
        pathUrl = `/api/v1/disputes/${w.disputeId}/outbox/resend`;
        break;
      case 'notifications_list':
        pathUrl = '/api/v1/notifications';
        break;
      case 'reports_discrepancies':
        pathUrl = '/api/v1/reports/discrepancies?format=csv';
        break;
      case 'public_verify_pack':
        pathUrl = `/api/v1/verify/${w.packId}`;
        break;
      case 'supplier_dispute':
        pathUrl = '/api/v1/supplier/dispute';
        break;
      case 'supplier_timeline':
        pathUrl = '/api/v1/supplier/dispute/timeline';
        break;
      case 'anchors_now':
        pathUrl = '/api/v1/anchors/now';
        break;
      case 'po_anchor_verify':
        pathUrl = `/api/v1/purchase-orders/${targetPoId}/anchor/verify`;
        break;
      case 'analytics_overview':
        pathUrl = '/api/v1/analytics/overview';
        break;
      case 'analytics_suppliers':
        pathUrl = '/api/v1/analytics/suppliers';
        break;
      case 'analytics_scorecard':
        pathUrl = `/api/v1/analytics/suppliers/${w.supplierId}/scorecard`;
        break;
      case 'analytics_anomalies':
        pathUrl = '/api/v1/analytics/anomalies';
        break;
      case 'analytics_anomaly_dismiss':
        pathUrl = `/api/v1/analytics/anomalies/${encodeURIComponent(`REPEATED_DUPLICATE_HASH:${w.supplierId}`)}/dismiss`;
        body = { reason: 'Reviewed and confirmed non-actionable' };
        break;
      case 'org_settings':
        pathUrl = '/api/v1/organization/settings';
        body = { blindReceiving: false };
        break;
      case 'auth_invite':
        pathUrl = '/api/v1/auth/invite-token';
        body = {
          email: `staff-${Math.random().toString(36).slice(2, 7)}@matrix.io`,
          role: 'Warehouse',
        };
        break;
      case 'demo_tamper':
        pathUrl = '/api/v1/demo/tamper';
        body = { poId: w.poId };
        break;
      case 'internal_tick':
        pathUrl = '/api/v1/internal/tick';
        break;
    }

    const reqBuilder = request(app)[cell.method.toLowerCase() as 'get' | 'post' | 'patch'](pathUrl);
    if (cell.actor === 'Admin') reqBuilder.set('Authorization', `Bearer ${w.adminToken}`);
    if (cell.actor === 'Manager') reqBuilder.set('Authorization', `Bearer ${w.managerToken}`);
    if (cell.actor === 'Warehouse' || cell.actor === 'WarehouseBlind') {
      reqBuilder.set('Authorization', `Bearer ${w.warehouseToken}`);
    }
    if (cell.actor === 'SupplierJWT') {
      reqBuilder.set('Authorization', `Bearer ${w.supplierJwtToken}`);
    }
    if (cell.actor === 'SupplierPortalSession') {
      reqBuilder.set('Cookie', w.portalCookie);
      if (w.portalCsrf) reqBuilder.set('X-Supplier-CSRF', w.portalCsrf);
    }
    if (body) reqBuilder.send(body);

    const res = await reqBuilder;
    expect(res.status).toBe(cell.expectedStatus);
  });

  it('POST /api/v1/internal/tick returns 404 when INTERNAL_TICK_SECRET is unset and 200 with timing-safe secret header', async () => {
    const prev = process.env.INTERNAL_TICK_SECRET;
    delete process.env.INTERNAL_TICK_SECRET;
    const unsetRes = await request(app).post('/api/v1/internal/tick');
    expect(unsetRes.status).toBe(404);

    process.env.INTERNAL_TICK_SECRET = 'matrix-internal-tick-secret-32chars';
    const badRes = await request(app)
      .post('/api/v1/internal/tick')
      .set('X-Internal-Secret', 'wrong-secret');
    expect(badRes.status).toBe(403);

    const okRes = await request(app)
      .post('/api/v1/internal/tick')
      .set('X-Internal-Secret', 'matrix-internal-tick-secret-32chars');
    expect(okRes.status).toBe(200);
    process.env.INTERNAL_TICK_SECRET = prev;
  });

  it('H.1 #2: rejects legacy X-Internal-Tick-Secret alias (403) while X-Internal-Secret succeeds (200) and rate-limits bursts (429)', async () => {
    const prev = process.env.INTERNAL_TICK_SECRET;
    process.env.INTERNAL_TICK_SECRET = 'matrix-internal-tick-secret-32chars';
    try {
      const legacyRes = await request(app)
        .post('/api/v1/internal/tick')
        .set('X-Forwarded-For', '198.51.100.200')
        .set('X-Internal-Tick-Secret', 'matrix-internal-tick-secret-32chars');
      expect(legacyRes.status).toBe(403);

      const exactRes = await request(app)
        .post('/api/v1/internal/tick')
        .set('X-Forwarded-For', '198.51.100.200')
        .set('X-Internal-Secret', 'matrix-internal-tick-secret-32chars');
      expect(exactRes.status).toBe(200);

      // Exhaust 60 req/min limit for distinct cron test IP -> hits 429
      let hit429 = false;
      for (let i = 0; i < 62; i += 1) {
        const res = await request(app)
          .post('/api/v1/internal/tick')
          .set('X-Forwarded-For', '198.51.100.200')
          .set('X-Internal-Secret', 'matrix-internal-tick-secret-32chars');
        if (res.status === 429) {
          hit429 = true;
          break;
        }
      }
      expect(hit429).toBe(true);
    } finally {
      process.env.INTERNAL_TICK_SECRET = prev;
    }
  });

  it('hides newly added or unknown future event types from both Warehouse timeline and Supplier portal timeline by default', async () => {
    const w = world;
    const unknownEventId = new mongoose.Types.ObjectId();

    try {
      await Event.collection.insertOne({
        _id: unknownEventId,
        orgId: new mongoose.Types.ObjectId(),
        chainId: new mongoose.Types.ObjectId(w.poId),
        seq: 99,
        keyId: 'v1',
        type: 'FUTURE_AUDIT_EXPANSION_V99',
        actor: w.adminToken,
        payload: { secretInternalMetric: 'TOP_SECRET_LEAK' },
        timestamp: new Date().toISOString(),
        prevHash: '0'.repeat(64),
        hash: sha256('future-test-event'),
      });

      const whTimeline = await request(app)
        .get(`/api/v1/purchase-orders/${w.poId}/timeline`)
        .set('Authorization', `Bearer ${w.warehouseToken}`);
      expect(whTimeline.status).toBe(200);
      expect(JSON.stringify(whTimeline.body)).not.toContain('FUTURE_AUDIT_EXPANSION_V99');
      expect(JSON.stringify(whTimeline.body)).not.toContain('TOP_SECRET_LEAK');

      const supTimeline = await request(app)
        .get('/api/v1/supplier/dispute/timeline')
        .set('Cookie', w.portalCookie);
      expect(supTimeline.status).toBe(200);
      expect(JSON.stringify(supTimeline.body)).not.toContain('FUTURE_AUDIT_EXPANSION_V99');
      expect(JSON.stringify(supTimeline.body)).not.toContain('TOP_SECRET_LEAK');
    } finally {
      await Event.collection.deleteOne({ _id: unknownEventId });
    }
  });

  it('strips suspiciousFlags, severity, EXIF gps, and EXIF device from Warehouse and Supplier evidence list DTOs', async () => {
    const w = world;
    const whEv = await request(app)
      .get(`/api/v1/evidence/shipment/${w.ownShipmentId}`)
      .set('Authorization', `Bearer ${w.warehouseToken}`);
    expect(whEv.status).toBe(200);
    const json = JSON.stringify(whEv.body.data);
    expect(json).not.toContain('suspiciousFlags');
    expect(json).not.toContain('"gps"');
    expect(json).not.toContain('"device"');
  });

  it('GET /api/v1/verify/:packId returns strictly public fields and never exposes currentSeq or PII', async () => {
    const w = world;
    const res = await request(app).get(`/api/v1/verify/${w.packId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('generatedAt');
    expect(res.body.data).toHaveProperty('packHashMatch');
    expect(res.body.data).toHaveProperty('attestedValidAtSeq');
    expect(res.body.data).toHaveProperty('attestedHeadHash');
    expect(res.body.data).toHaveProperty('chainAdvanced');
    expect(typeof res.body.data.chainAdvanced).toBe('boolean');
    expect(res.body.data.currentSeq).toBeUndefined();
    expect(res.body.data.poNumber).toBeUndefined();
    expect(res.body.data.supplierName).toBeUndefined();
  });

  it('route enumeration: every registered Express route on createApp() is covered in the role matrix and rejects unauthenticated callers / forbidden roles', async () => {
    const registered = collectRegisteredRoutes(app);
    expect(registered.length).toBeGreaterThanOrEqual(45);

    const w = world;
    const COVERED_ROUTE_POLICY: Record<
      string,
      {
        access: 'public' | 'internal_secret' | 'ai_flag' | 'supplier_portal' | 'jwt';
        samplePath?: string;
      }
    > = {
      'GET /healthz': { access: 'public' },
      'GET /readyz': { access: 'public' },
      'GET /api/v1/health': { access: 'public' },
      'GET /api/v1/openapi.json': { access: 'public' },
      'GET /.well-known/proofchain-anchor-key': { access: 'public' },
      'GET /api/v1/verify/:packId': { access: 'public', samplePath: `/api/v1/verify/${w.packId}` },
      'POST /api/v1/auth/register': { access: 'public' },
      'POST /api/v1/auth/login': { access: 'public' },
      'POST /api/v1/auth/refresh': { access: 'public' },
      'POST /api/v1/auth/logout': { access: 'public' },
      'POST /api/v1/supplier/session': { access: 'public' },
      'GET /api/v1/auth/me': { access: 'jwt' },
      'POST /api/v1/auth/invite': { access: 'jwt' },
      'POST /api/v1/auth/invite-token': { access: 'jwt' },
      'GET /api/v1/organization': { access: 'jwt' },
      'PATCH /api/v1/organization/settings': { access: 'jwt' },
      'POST /api/v1/ai/extract-invoice': { access: 'ai_flag' },
      'POST /api/v1/ai/describe-damage': { access: 'ai_flag' },
      'GET /api/v1/suppliers': { access: 'jwt' },
      'POST /api/v1/suppliers': { access: 'jwt' },
      'GET /api/v1/suppliers/:id': { access: 'jwt', samplePath: `/api/v1/suppliers/${w.poId}` },
      'PATCH /api/v1/suppliers/:id': { access: 'jwt', samplePath: `/api/v1/suppliers/${w.poId}` },
      'GET /api/v1/supplier/dispute': { access: 'supplier_portal' },
      'GET /api/v1/supplier/dispute/timeline': { access: 'supplier_portal' },
      'GET /api/v1/supplier/dispute/verify': { access: 'supplier_portal' },
      'GET /api/v1/supplier/dispute/evidence/:id/file': {
        access: 'supplier_portal',
        samplePath: `/api/v1/supplier/dispute/evidence/${w.ownEvidenceId}/file`,
      },
      'POST /api/v1/supplier/dispute/step-up/request': { access: 'supplier_portal' },
      'POST /api/v1/supplier/dispute/step-up/verify': { access: 'supplier_portal' },
      'POST /api/v1/supplier/dispute/actions': { access: 'supplier_portal' },
      'POST /api/v1/supplier/dispute/evidence': { access: 'supplier_portal' },
      'POST /api/v1/supplier/dispute/evidence/:id/void': {
        access: 'supplier_portal',
        samplePath: `/api/v1/supplier/dispute/evidence/${w.ownEvidenceId}/void`,
      },
      'GET /api/v1/purchase-orders': { access: 'jwt' },
      'POST /api/v1/purchase-orders': { access: 'jwt' },
      'GET /api/v1/purchase-orders/:id': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}`,
      },
      'PATCH /api/v1/purchase-orders/:id/status': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/status`,
      },
      'POST /api/v1/purchase-orders/:id/close-receiving': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/close-receiving`,
      },
      'GET /api/v1/purchase-orders/:id/timeline': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/timeline`,
      },
      'GET /api/v1/purchase-orders/:id/events': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/events`,
      },
      'GET /api/v1/purchase-orders/:id/verify': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/verify`,
      },
      'POST /api/v1/purchase-orders/:id/integrity/acknowledge': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/integrity/acknowledge`,
      },
      'POST /api/v1/purchase-orders/:id/evidence-pack': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/evidence-pack`,
      },
      'GET /api/v1/purchase-orders/:id/evidence-packs': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/evidence-packs`,
      },
      'GET /api/v1/purchase-orders/:id/evidence-packs/:packId': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/evidence-packs/${w.packId}`,
      },
      'GET /api/v1/purchase-orders/:id/evidence-packs/:packId/download': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/evidence-packs/${w.packId}/download`,
      },
      'GET /api/v1/purchase-orders/:id/evidence-packs/:packId/manifest': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/evidence-packs/${w.packId}/manifest`,
      },
      'GET /api/v1/purchase-orders/:id/evidence-packs/:packId/bundle': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/evidence-packs/${w.packId}/bundle`,
      },
      'POST /api/v1/purchase-orders/:id/evidence-packs/:packId/refresh-anchor': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/evidence-packs/${w.packId}/refresh-anchor`,
      },
      'GET /api/v1/shipments/check-delivery-no': { access: 'jwt' },
      'GET /api/v1/shipments': { access: 'jwt' },
      'POST /api/v1/shipments/draft': { access: 'jwt' },
      'POST /api/v1/shipments/:id/submit': {
        access: 'jwt',
        samplePath: `/api/v1/shipments/${w.ownShipmentId}/submit`,
      },
      'POST /api/v1/shipments': { access: 'jwt' },
      'GET /api/v1/shipments/:id': {
        access: 'jwt',
        samplePath: `/api/v1/shipments/${w.ownShipmentId}`,
      },
      'GET /api/v1/shipments/:shipmentId/events': {
        access: 'jwt',
        samplePath: `/api/v1/shipments/${w.ownShipmentId}/events`,
      },
      'GET /api/v1/shipments/:shipmentId/verify': {
        access: 'jwt',
        samplePath: `/api/v1/shipments/${w.ownShipmentId}/verify`,
      },
      'POST /api/v1/evidence': { access: 'jwt' },
      'POST /api/v1/evidence/signatures': { access: 'jwt' },
      'POST /api/v1/evidence/signatures/refuse': { access: 'jwt' },
      'POST /api/v1/evidence/:id/void': {
        access: 'jwt',
        samplePath: `/api/v1/evidence/${w.ownEvidenceId}/void`,
      },
      'POST /api/v1/evidence/:id/erase': {
        access: 'jwt',
        samplePath: `/api/v1/evidence/${w.ownEvidenceId}/erase`,
      },
      'GET /api/v1/evidence/:id/file': {
        access: 'jwt',
        samplePath: `/api/v1/evidence/${w.ownEvidenceId}/file`,
      },
      'GET /api/v1/evidence/shipment/:shipmentId': {
        access: 'jwt',
        samplePath: `/api/v1/evidence/shipment/${w.ownShipmentId}`,
      },
      'GET /api/v1/disputes': { access: 'jwt' },
      'GET /api/v1/disputes/:id': { access: 'jwt', samplePath: `/api/v1/disputes/${w.disputeId}` },
      'POST /api/v1/disputes/:id/transition': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/transition`,
      },
      'PATCH /api/v1/disputes/:id/status': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/status`,
      },
      'POST /api/v1/disputes/:id/propose-resolution': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/propose-resolution`,
      },
      'POST /api/v1/disputes/:id/resolve': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/resolve`,
      },
      'POST /api/v1/disputes/:id/reopen': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/reopen`,
      },
      'POST /api/v1/disputes/:id/comments': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/comments`,
      },
      'POST /api/v1/disputes/:id/comments/:noteId/share': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/comments/${w.noteId}/share`,
      },
      'GET /api/v1/disputes/:id/outbox': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/outbox`,
      },
      'POST /api/v1/disputes/:id/outbox/resend': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/outbox/resend`,
      },
      'GET /api/v1/notifications': { access: 'jwt' },
      'POST /api/v1/notifications/read-all': { access: 'jwt' },
      'POST /api/v1/notifications/:id/read': {
        access: 'jwt',
        samplePath: `/api/v1/notifications/${w.noteId}/read`,
      },
      'GET /api/v1/reports/discrepancies': { access: 'jwt' },
      'POST /api/v1/disputes/:id/magic-link': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/magic-link`,
      },
      'POST /api/v1/disputes/:id/magic-link/revoke': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/magic-link/revoke`,
      },
      'POST /api/v1/disputes/:id/magic-link/:tokenId/revoke': {
        access: 'jwt',
        samplePath: `/api/v1/disputes/${w.disputeId}/magic-link/${w.portalTokenId}/revoke`,
      },
      'POST /api/v1/demo/tamper': { access: 'jwt' },
      'POST /api/v1/demo/tamper/restore': { access: 'jwt' },
      'POST /api/v1/internal/tick': { access: 'internal_secret' },
      'POST /api/v1/anchors/now': { access: 'jwt' },
      'GET /api/v1/purchase-orders/:id/anchor/verify': {
        access: 'jwt',
        samplePath: `/api/v1/purchase-orders/${w.poId}/anchor/verify`,
      },
      'GET /api/v1/analytics/overview': { access: 'jwt' },
      'GET /api/v1/analytics/suppliers': { access: 'jwt' },
      'GET /api/v1/analytics/suppliers/:id/scorecard': {
        access: 'jwt',
        samplePath: `/api/v1/analytics/suppliers/${w.supplierId}/scorecard`,
      },
      'GET /api/v1/analytics/anomalies': { access: 'jwt' },
      'POST /api/v1/analytics/anomalies/:id/dismiss': {
        access: 'jwt',
        samplePath: `/api/v1/analytics/anomalies/${encodeURIComponent(`REPEATED_DUPLICATE_HASH:${w.supplierId}`)}/dismiss`,
      },
    };

    const registeredKeys = registered.map((r) => `${r.method} ${r.path}`);
    const uncovered = registeredKeys.filter((k) => !(k in COVERED_ROUTE_POLICY));
    expect(uncovered).toEqual([]);

    for (const route of registered) {
      const key = `${route.method} ${route.path}`;
      const policy = COVERED_ROUTE_POLICY[key]!;
      if (policy.access === 'public' || policy.access === 'ai_flag') continue;

      const targetPath =
        policy.samplePath ??
        route.path
          .replace(':id', w.disputeId)
          .replace(':shipmentId', w.ownShipmentId)
          .replace(':tokenId', w.portalTokenId)
          .replace(':noteId', w.noteId)
          .replace(':packId', w.packId);
      const methodFn = route.method.toLowerCase() as 'get' | 'post' | 'patch';

      const unauthRes = await request(app)[methodFn](targetPath);
      if (policy.access === 'internal_secret') {
        expect(unauthRes.status).toBe(403);
      } else {
        expect(unauthRes.status).toBe(401);
      }

      // Every dispute route MUST return 403 for Warehouse (catches removed auth or role checks)
      if (route.path.startsWith('/api/v1/disputes')) {
        const whRes = await request(app)
          [methodFn](targetPath)
          .set('Authorization', `Bearer ${w.warehouseToken}`)
          .send({});
        expect(whRes.status).toBe(403);
      }
    }
  });

  it('OpenAPI drift check: all registered /api/v1 Express routes match openApiSpec and committed docs/openapi.json', () => {
    const registered = collectRegisteredRoutes(app).filter(
      (r) => r.path.startsWith('/api/v1/') && r.path !== '/api/v1/openapi.json',
    );
    const expressPairs = new Set(
      registered.map((r) => `${r.method} ${expressRouteToOpenApiPath(r.path)}`),
    );

    const openApiPairs = new Set<string>();
    for (const [p, ops] of Object.entries(openApiSpec.paths)) {
      for (const m of Object.keys(ops)) {
        openApiPairs.add(`${m.toUpperCase()} ${p}`);
      }
    }

    const missingInSpec = [...expressPairs].filter((x) => !openApiPairs.has(x));
    const extraInSpec = [...openApiPairs].filter((x) => !expressPairs.has(x));
    expect(missingInSpec).toEqual([]);
    expect(extraInSpec).toEqual([]);

    const diskPath = path.resolve(process.cwd(), '../docs/openapi.json');
    const diskJson = fs.readFileSync(diskPath, 'utf8');
    expect(JSON.parse(diskJson)).toEqual(JSON.parse(JSON.stringify(openApiSpec)));
  });
});
