import createClient from 'openapi-fetch';
import { executeSharedRefresh, getInMemoryToken } from '@/context/AuthContext';
import type { components, paths } from './schema';

export type SupplierDTO = components['schemas']['Supplier'];
export type PurchaseOrderDTO = components['schemas']['PurchaseOrder'];
export type POLineItemDTO = components['schemas']['POLineItem'];
export type ShipmentDTO = components['schemas']['Shipment'];
export type ShipmentLineItemDTO = components['schemas']['ShipmentLineItem'];
export type EvidenceDTO = components['schemas']['Evidence'];
export type SuspiciousFlagDTO = components['schemas']['SuspiciousFlag'];
export type DisputeDTO = components['schemas']['Dispute'];
export type TimelineItemDTO = components['schemas']['TimelineItem'];
export type PaginationMetaDTO = components['schemas']['PaginationMeta'];
export type UserPrincipalDTO = components['schemas']['UserPrincipal'];
export type IntegrityStatusDTO = components['schemas']['IntegrityStatus'];
export type EvidencePackDTO = components['schemas']['EvidencePackSummary'];
export type NotificationItemDTO = components['schemas']['NotificationItem'];
export type OutboxRowSummaryDTO = components['schemas']['OutboxRowSummary'];

export interface EvidencePackManifestDTO {
  packId: string;
  variant: 'internal' | 'shareable';
  generatedAt: string;
  attestedValidAtSeq: number;
  attestedHeadHash: string;
  integrityValid: boolean;
  packSha256?: string | null;
  files: Array<{
    evidenceId: string;
    filename: string;
    sha256: string;
    type: string;
  }>;
}

export interface PublicVerifyPackDTO {
  generatedAt: string;
  packHashMatch: boolean | null;
  attestedValidAtSeq: number;
  attestedHeadHash: string;
  chainAdvanced: boolean;
  anchorStatus?: {
    anchored: boolean;
    valid: boolean;
    status: string;
    anchoredSeq: number | null;
    genTime: string | null;
    newerUnanchoredCount: number;
    epoch: number | null;
  } | null;
}

export interface VerifyAnchorResultDTO {
  anchored: boolean;
  valid: boolean;
  status:
    | 'verified'
    | 'unanchored'
    | 'pending'
    | 'failed'
    | 'chain_gap'
    | 'proof_invalid'
    | 'signature_invalid'
    | 'signed_after_compromise'
    | 'timestamp_invalid'
    | 'ledger_mismatch';
  message: string;
  anchoredSeq: number | null;
  genTime: string | null;
  newerUnanchoredCount: number;
  batchId?: string;
  epoch?: number;
  root?: string;
  prevAnchorRoot?: string;
  keyId?: string;
}

export interface AnchorNowResultDTO {
  anchored: boolean;
  reason?: string;
  batchId?: string;
  epoch?: number | null;
  root?: string | null;
  leafCount?: number;
  status?: string;
  genTime?: string | null;
}

export interface AnalyticsOverviewDTO {
  currency: string;
  timezone: string;
  openDisputes: number;
  totalDisputes: number;
  moneyAtRiskMinor: number;
  avgResolutionHours: number | null;
  avgSupplierResponseHours: number | null;
  fulfilmentAccuracyPct: number | null;
  closedPosCount: number;
  slaBreachCount: number;
  disputesOverTime: Array<{ date: string; count: number; totalImpactMinor: number }>;
  topProblematicSkus: Array<{
    sku: string;
    name: string;
    discrepancyQty: number;
    disputeCount: number;
    totalImpactMinor: number;
  }>;
}

export interface ScoreComponentBreakdownDTO {
  key: 'accuracy' | 'disputeRate' | 'responseTime' | 'resolutionTime' | 'evidenceCooperation';
  label: string;
  available: boolean;
  observationCount: number;
  rawScore: number | null;
  shrunkScore: number | null;
  orgMean: number | null;
  baseWeight: number;
  effectiveWeight: number;
  peerCount: number;
  shrinkageApplied: boolean;
}

export interface SupplierScorecardDTO {
  supplierId: string;
  supplierName: string;
  currency: string;
  insufficientData: boolean;
  insufficientReason: string | null;
  score: number | null;
  closedPosCount: number;
  totalOrderedUnits: number;
  supplierFaultDisputedPosCount: number;
  supplierFaultDisputesCount: number;
  pendingAttributionCount: number;
  excludedDisputesCount: number;
  shrinkageK: number;
  minClosedPos: number;
  baselineStatus: 'org_baseline_active' | 'no org baseline yet';
  weightsFallbackUsed: boolean;
  components: Record<ScoreComponentBreakdownDTO['key'], ScoreComponentBreakdownDTO>;
  bounds: {
    worstDisputeRate: number;
    bestResponseHours: number;
    worstResponseHours: number;
    bestResolutionHours: number;
    worstResolutionHours: number;
  };
  disputes: Array<{
    _id: string;
    poNumber: string;
    status: string;
    financialImpact: number;
    faultParty: string;
    resolutionType: string | null;
    countsAgainstScore: boolean;
    createdAt: string;
  }>;
}

export interface AnalyticsAnomalyItemDTO {
  anomalyKey: string;
  type: string;
  severity: 'info' | 'warning';
  supplierId: string | null;
  supplierName: string | null;
  sku: string | null;
  summary: string;
  explanation: string;
  evidenceLinks: string[];
  dismissed: boolean;
  dismissReason: string | null;
  dismissedAt: string | null;
}

export interface AnalyticsAnomaliesResponseDTO {
  anomalies: AnalyticsAnomalyItemDTO[];
  staffPatterns?: Array<{
    patternType: string;
    actorId: string;
    count: number;
    note: string;
  }>;
}

export type SubmitDraftBody =
  paths['/shipments/{id}/submit']['post']['requestBody']['content']['application/json'];
export type CreatePOBody =
  paths['/purchase-orders']['post']['requestBody']['content']['application/json'];
export type UploadSignatureBody =
  paths['/evidence/signatures']['post']['requestBody']['content']['application/json'];
export type RefuseDriverSignatureBody =
  paths['/evidence/signatures/refuse']['post']['requestBody']['content']['application/json'];
export type TransitionDisputeBody =
  paths['/disputes/{id}/transition']['post']['requestBody']['content']['application/json'];
export type ProposeResolutionBody =
  paths['/disputes/{id}/propose-resolution']['post']['requestBody']['content']['application/json'];
export type ResolveDisputeBody =
  paths['/disputes/{id}/resolve']['post']['requestBody']['content']['application/json'];
export type ReopenDisputeBody =
  paths['/disputes/{id}/reopen']['post']['requestBody']['content']['application/json'];
export type AddDisputeCommentBody =
  paths['/disputes/{id}/comments']['post']['requestBody']['content']['application/json'];

export interface LedgerEventDTO {
  _id: string;
  chainId: string;
  shipmentId?: string;
  seq: number;
  keyId: string;
  type: string;
  actor: string;
  payload: Record<string, unknown>;
  timestamp: string;
  prevHash: string;
  hash: string;
}

export interface VerifyChainDTO {
  valid: boolean;
  brokenAtIndex: number | null;
  totalEvents: number;
  reason?: string;
  headSeq?: number | null;
  headHash?: string | null;
}

export interface TimelineResponseDTO {
  items: TimelineItemDTO[];
  nextCursor: number | null;
  hasMore: boolean;
  serverNow: string;
}

export interface MagicLinkIssuedDTO {
  tokenId: string;
  portalPath?: string;
  portalUrl?: string;
  magicLinkUrl?: string;
  expiresAt: string;
  revokedPreviousCount?: number;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(message: string, status: number, code: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type TryRefreshResult =
  { status: 'refreshed'; token: string } | { status: 'unauthorized' } | { status: 'network_error' };

export async function tryRefreshAccessToken(): Promise<TryRefreshResult> {
  const result = await executeSharedRefresh();
  if (result.status === 'refreshed') {
    return { status: 'refreshed', token: result.token };
  }
  return { status: result.status };
}

/**
 * Generated OpenAPI typed fetch transport with single-flight 401 refresh and ApiError normalization.
 */
export const typedApi = createClient<paths>({
  baseUrl: '/api/v1',
  credentials: 'include',
});

async function authFetch(inputUrl: string, allowRetry: boolean): Promise<string | null> {
  if (inputUrl.startsWith('/auth/')) return null;
  let token = getInMemoryToken();
  if (!token && allowRetry) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshed.status === 'refreshed') {
      token = refreshed.token;
    } else if (refreshed.status === 'network_error') {
      throw new ApiError('Offline — unable to reach server', 0, 'NETWORK_ERROR');
    } else {
      throw new ApiError('Session expired', 401, 'UNAUTHORIZED');
    }
  }
  return token;
}

export async function unwrapTypedCall<T>(
  pathKey: string,
  runner: (headers: Record<string, string>) => Promise<{
    data?: unknown;
    error?: unknown;
    response: Response;
  }>,
  allowRetry = true,
): Promise<T> {
  const token = await authFetch(pathKey, allowRetry);
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let result: { data?: unknown; error?: unknown; response: Response };
  try {
    result = await runner(headers);
  } catch {
    throw new ApiError('Network error — offline', 0, 'NETWORK_ERROR');
  }

  if (result.response.status === 401 && allowRetry && !pathKey.startsWith('/auth/')) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshed.status === 'refreshed') {
      return unwrapTypedCall<T>(pathKey, runner, false);
    }
    if (refreshed.status === 'network_error') {
      throw new ApiError('Network unavailable while refreshing session', 0, 'NETWORK_ERROR');
    }
  }

  if (!result.response.ok) {
    const errBody = (result.error ?? {}) as {
      error?: { code?: string; message?: string; details?: unknown };
      message?: string;
    };
    throw new ApiError(
      errBody.error?.message ?? errBody.message ?? `Request failed (${result.response.status})`,
      result.response.status,
      errBody.error?.code ?? 'API_ERROR',
      errBody.error?.details,
    );
  }

  const envelope = result.data as { success?: boolean; data?: T } | undefined;
  return envelope?.data as T;
}

export interface SubmitShipmentResponseDTO {
  shipment: ShipmentDTO;
  dispute?: DisputeDTO | null;
  ledgerReceipt?: { seq: number; hash: string; shortHash: string } | null;
  idempotentReplay: boolean;
  blindSubmitted?: boolean;
  message?: string;
  summary?: {
    overallStatus: 'matched' | 'partial' | 'discrepancy';
    totalFinancialImpact: number;
    hasDiscrepancy: boolean;
    items: Array<{
      sku: string;
      name: string;
      orderedQty: number;
      receivedQty: number;
      damagedQty: number;
      goodQty: number;
      discrepancy: number;
      discrepancyQty: number;
      classification: string;
      financialImpact: number;
    }>;
  };
}

export const apiClient = {
  login: (body: { email: string; password: string }) =>
    unwrapTypedCall<{ token: string; user: UserPrincipalDTO }>('/auth/login', (headers) =>
      typedApi.POST('/auth/login', { headers, body }),
    ),

  register: (body: {
    orgName?: string;
    inviteToken?: string;
    name: string;
    email: string;
    password: string;
  }) =>
    unwrapTypedCall<{ token: string; user: UserPrincipalDTO }>('/auth/register', (headers) =>
      typedApi.POST('/auth/register', { headers, body }),
    ),

  listSuppliers: (params?: { page?: number; limit?: number; search?: string }) =>
    unwrapTypedCall<{ items: SupplierDTO[]; pagination: PaginationMetaDTO }>(
      '/suppliers',
      (headers) => typedApi.GET('/suppliers', { headers, params: { query: params } }),
    ),

  listPOs: (params?: { page?: number; limit?: number; status?: string; search?: string }) =>
    unwrapTypedCall<{ items: PurchaseOrderDTO[]; pagination: PaginationMetaDTO }>(
      '/purchase-orders',
      (headers) => typedApi.GET('/purchase-orders', { headers, params: { query: params } }),
    ),

  getPO: (id: string) =>
    unwrapTypedCall<PurchaseOrderDTO>(`/purchase-orders/${id}`, (headers) =>
      typedApi.GET('/purchase-orders/{id}', { headers, params: { path: { id } } }),
    ),

  createPO: (body: CreatePOBody) =>
    unwrapTypedCall<PurchaseOrderDTO>('/purchase-orders', (headers) =>
      typedApi.POST('/purchase-orders', { headers, body }),
    ),

  closeReceiving: (id: string, notes?: string) =>
    unwrapTypedCall<{
      po: PurchaseOrderDTO;
      dispute: DisputeDTO | null;
      alreadyClosed: boolean;
    }>(`/purchase-orders/${id}/close-receiving`, (headers) =>
      typedApi.POST('/purchase-orders/{id}/close-receiving', {
        headers,
        params: { path: { id } },
        body: { ...(notes ? { notes } : {}) } as never,
      }),
    ),

  getPOEvents: (id: string) =>
    unwrapTypedCall<LedgerEventDTO[]>(`/purchase-orders/${id}/events`, (headers) =>
      typedApi.GET('/purchase-orders/{id}/events', { headers, params: { path: { id } } }),
    ),

  getPOTimeline: (
    id: string,
    params?: { cursor?: number; limit?: number; sortOrder?: 'asc' | 'desc' },
  ) =>
    unwrapTypedCall<TimelineResponseDTO>(`/purchase-orders/${id}/timeline`, (headers) =>
      typedApi.GET('/purchase-orders/{id}/timeline', {
        headers,
        params: { path: { id }, query: params },
      }),
    ),

  verifyPOChain: (id: string) =>
    unwrapTypedCall<VerifyChainDTO>(`/purchase-orders/${id}/verify`, (headers) =>
      typedApi.GET('/purchase-orders/{id}/verify', { headers, params: { path: { id } } }),
    ),

  acknowledgePOIntegrity: (id: string, reason: string) =>
    unwrapTypedCall<IntegrityStatusDTO>(`/purchase-orders/${id}/integrity/acknowledge`, (headers) =>
      typedApi.POST('/purchase-orders/{id}/integrity/acknowledge', {
        headers,
        params: { path: { id } },
        body: { reason },
      }),
    ),

  createEvidencePack: (id: string, variant: 'internal' | 'shareable' = 'internal') =>
    unwrapTypedCall<EvidencePackDTO>(`/purchase-orders/${id}/evidence-pack`, (headers) =>
      typedApi.POST('/purchase-orders/{id}/evidence-pack', {
        headers,
        params: { path: { id } },
        body: { variant },
      }),
    ),

  listEvidencePacks: (id: string) =>
    unwrapTypedCall<EvidencePackDTO[]>(`/purchase-orders/${id}/evidence-packs`, (headers) =>
      typedApi.GET('/purchase-orders/{id}/evidence-packs', {
        headers,
        params: { path: { id } },
      }),
    ),

  getEvidencePack: (poId: string, packId: string) =>
    unwrapTypedCall<EvidencePackDTO>(
      `/purchase-orders/${poId}/evidence-packs/${packId}`,
      (headers) =>
        typedApi.GET('/purchase-orders/{id}/evidence-packs/{packId}', {
          headers,
          params: { path: { id: poId, packId } },
        }),
    ),

  getEvidencePackManifest: (poId: string, packId: string) =>
    unwrapTypedCall<EvidencePackManifestDTO>(
      `/purchase-orders/${poId}/evidence-packs/${packId}/manifest`,
      (headers) =>
        typedApi.GET('/purchase-orders/{id}/evidence-packs/{packId}/manifest', {
          headers,
          params: { path: { id: poId, packId } },
        }),
    ),

  downloadEvidencePackPdf: async (poId: string, packId: string): Promise<Blob> => {
    const token = await authFetch(
      `/purchase-orders/${poId}/evidence-packs/${packId}/download`,
      true,
    );
    const res = await typedApi.GET('/purchase-orders/{id}/evidence-packs/{packId}/download', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      params: { path: { id: poId, packId } },
      parseAs: 'blob',
    });
    if (!res.response.ok || !(res.data instanceof Blob)) {
      throw new ApiError(
        'Failed to download evidence pack PDF',
        res.response.status,
        'PACK_DOWNLOAD_ERROR',
      );
    }
    return res.data;
  },

  listShipments: (params?: { poId?: string; page?: number; limit?: number }) =>
    unwrapTypedCall<{ items: ShipmentDTO[]; pagination: PaginationMetaDTO }>(
      '/shipments',
      (headers) => typedApi.GET('/shipments', { headers, params: { query: params } }),
    ),

  checkDeliveryNo: (params: { poId: string; deliveryNo: string; excludeShipmentId?: string }) =>
    unwrapTypedCall<{ duplicateOnPo: boolean; duplicateInOrg: boolean }>(
      '/shipments/check-delivery-no',
      (headers) =>
        typedApi.GET('/shipments/check-delivery-no', { headers, params: { query: params } }),
    ),

  createDraftShipment: (body: { poId: string; deliveryNo?: string; idempotencyKey?: string }) =>
    unwrapTypedCall<{ shipment: ShipmentDTO; reused: boolean }>('/shipments/draft', (headers) =>
      typedApi.POST('/shipments/draft', { headers, body }),
    ),

  submitDraftShipment: (shipmentId: string, body: SubmitDraftBody) =>
    unwrapTypedCall<SubmitShipmentResponseDTO>(`/shipments/${shipmentId}/submit`, (headers) =>
      typedApi.POST('/shipments/{id}/submit', {
        headers,
        params: { path: { id: shipmentId } },
        body,
      }),
    ),

  listShipmentEvidence: (shipmentId: string) =>
    unwrapTypedCall<EvidenceDTO[]>(`/evidence/shipment/${shipmentId}`, (headers) =>
      typedApi.GET('/evidence/shipment/{shipmentId}', {
        headers,
        params: { path: { shipmentId } },
      }),
    ),

  uploadEvidenceWithProgress: async (
    params: {
      shipmentId: string;
      type: 'photo' | 'invoice' | 'signature' | 'document';
      sku?: string;
      file: File | Blob;
      filename?: string;
    },
    onProgress?: (percent: number) => void,
    allowRetry = true,
  ): Promise<EvidenceDTO> => {
    let token = getInMemoryToken();
    if (!token && allowRetry) {
      const refreshed = await tryRefreshAccessToken();
      if (refreshed.status === 'refreshed') {
        token = refreshed.token;
      } else if (refreshed.status === 'network_error') {
        throw new ApiError('Offline — unable to reach server', 0, 'NETWORK_ERROR');
      } else {
        throw new ApiError('Session expired', 401, 'UNAUTHORIZED');
      }
    }

    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append('shipmentId', params.shipmentId);
      form.append('type', params.type);
      if (params.sku) form.append('sku', params.sku);
      const name =
        params.filename ?? (params.file instanceof File ? params.file.name : 'upload.bin');
      form.append('file', params.file, name);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/v1/evidence');
      xhr.withCredentials = true;
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.round((evt.loaded / evt.total) * 100));
        }
      };

      xhr.onload = async () => {
        if (xhr.status === 401 && allowRetry) {
          const refreshed = await tryRefreshAccessToken();
          if (refreshed.status === 'refreshed') {
            try {
              const retried = await apiClient.uploadEvidenceWithProgress(params, onProgress, false);
              resolve(retried);
              return;
            } catch (retryErr) {
              reject(retryErr);
              return;
            }
          }
          if (refreshed.status === 'network_error') {
            reject(new ApiError('Offline during auth refresh', 0, 'NETWORK_ERROR'));
            return;
          }
        }
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress?.(100);
            resolve(parsed.data as EvidenceDTO);
          } else {
            reject(
              new ApiError(
                parsed.error?.message ?? `Upload failed (${xhr.status})`,
                xhr.status,
                parsed.error?.code ?? 'UPLOAD_ERROR',
                parsed.error?.details,
              ),
            );
          }
        } catch {
          reject(new ApiError('Invalid upload response', xhr.status, 'PARSE_ERROR'));
        }
      };

      xhr.onerror = () => reject(new ApiError('Network error during upload', 0, 'NETWORK_ERROR'));
      xhr.send(form);
    });
  },

  uploadSignature: (body: UploadSignatureBody) =>
    unwrapTypedCall<EvidenceDTO>('/evidence/signatures', (headers) =>
      typedApi.POST('/evidence/signatures', { headers, body }),
    ),

  refuseDriverSignature: (body: RefuseDriverSignatureBody) =>
    unwrapTypedCall<EvidenceDTO>('/evidence/signatures/refuse', (headers) =>
      typedApi.POST('/evidence/signatures/refuse', { headers, body }),
    ),

  voidEvidence: (evidenceId: string, reason: string) =>
    unwrapTypedCall<EvidenceDTO>(`/evidence/${evidenceId}/void`, (headers) =>
      typedApi.POST('/evidence/{id}/void', {
        headers,
        params: { path: { id: evidenceId } },
        body: { reason },
      }),
    ),

  listDisputes: (params?: {
    page?: number;
    limit?: number;
    status?: string;
    supplierId?: string;
    overdueOnly?: boolean;
  }) =>
    unwrapTypedCall<{ items: DisputeDTO[]; pagination: PaginationMetaDTO; serverNow?: string }>(
      '/disputes',
      (headers) =>
        typedApi.GET('/disputes', {
          headers,
          params: {
            query: params as paths['/disputes']['get']['parameters']['query'],
          },
        }),
    ),

  getDispute: (id: string) =>
    unwrapTypedCall<DisputeDTO>(`/disputes/${id}`, (headers) =>
      typedApi.GET('/disputes/{id}', { headers, params: { path: { id } } }),
    ),

  transitionDispute: (id: string, body: TransitionDisputeBody) =>
    unwrapTypedCall<DisputeDTO>(`/disputes/${id}/transition`, (headers) =>
      typedApi.POST('/disputes/{id}/transition', {
        headers,
        params: { path: { id } },
        body,
      }),
    ),

  proposeDisputeResolution: (id: string, body: ProposeResolutionBody) =>
    unwrapTypedCall<DisputeDTO>(`/disputes/${id}/propose-resolution`, (headers) =>
      typedApi.POST('/disputes/{id}/propose-resolution', {
        headers,
        params: { path: { id } },
        body,
      }),
    ),

  resolveDispute: (id: string, body: ResolveDisputeBody) =>
    unwrapTypedCall<DisputeDTO>(`/disputes/${id}/resolve`, (headers) =>
      typedApi.POST('/disputes/{id}/resolve', {
        headers,
        params: { path: { id } },
        body,
      }),
    ),

  reopenDispute: (id: string, body: ReopenDisputeBody) =>
    unwrapTypedCall<DisputeDTO>(`/disputes/${id}/reopen`, (headers) =>
      typedApi.POST('/disputes/{id}/reopen', {
        headers,
        params: { path: { id } },
        body,
      }),
    ),

  addDisputeComment: (id: string, body: AddDisputeCommentBody) =>
    unwrapTypedCall<{ commented: boolean }>(`/disputes/${id}/comments`, (headers) =>
      typedApi.POST('/disputes/{id}/comments', {
        headers,
        params: { path: { id } },
        body,
      }),
    ),

  issueMagicLink: (id: string) =>
    unwrapTypedCall<MagicLinkIssuedDTO>(`/disputes/${id}/magic-link`, (headers) =>
      typedApi.POST('/disputes/{id}/magic-link', { headers, params: { path: { id } } }),
    ),

  revokeMagicLinks: (id: string) =>
    unwrapTypedCall<{ revokedCount: number }>(`/disputes/${id}/magic-link/revoke`, (headers) =>
      typedApi.POST('/disputes/{id}/magic-link/revoke', { headers, params: { path: { id } } }),
    ),

  shareDisputeComment: (disputeId: string, noteId: string) =>
    unwrapTypedCall<{ shared: boolean }>(
      `/disputes/${disputeId}/comments/${noteId}/share`,
      (headers) =>
        typedApi.POST('/disputes/{id}/comments/{noteId}/share', {
          headers,
          params: { path: { id: disputeId, noteId } },
        }),
    ),

  listDisputeOutbox: (disputeId: string) =>
    unwrapTypedCall<OutboxRowSummaryDTO[]>(`/disputes/${disputeId}/outbox`, (headers) =>
      typedApi.GET('/disputes/{id}/outbox', {
        headers,
        params: { path: { id: disputeId } },
      }),
    ),

  resendDisputeOutbox: (disputeId: string) =>
    unwrapTypedCall<MagicLinkIssuedDTO & { outboxId?: string }>(
      `/disputes/${disputeId}/outbox/resend`,
      (headers) =>
        typedApi.POST('/disputes/{id}/outbox/resend', {
          headers,
          params: { path: { id: disputeId } },
        }),
    ),

  listNotifications: () =>
    unwrapTypedCall<{ items: NotificationItemDTO[]; unreadCount: number }>(
      '/notifications',
      (headers) => typedApi.GET('/notifications', { headers }),
    ),

  markNotificationRead: (id: string) =>
    unwrapTypedCall<{ read: boolean }>(`/notifications/${id}/read`, (headers) =>
      typedApi.POST('/notifications/{id}/read', { headers, params: { path: { id } } }),
    ),

  markAllNotificationsRead: () =>
    unwrapTypedCall<{ ok: boolean }>('/notifications/read-all', (headers) =>
      typedApi.POST('/notifications/read-all', { headers }),
    ),

  downloadDiscrepancyReport: async (params: {
    format: 'csv' | 'pdf';
    status?: string;
    supplierId?: string;
    fromDate?: string;
    toDate?: string;
  }): Promise<Blob> => {
    const token = await authFetch('/reports/discrepancies', true);
    const res = await typedApi.GET('/reports/discrepancies', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      params: { query: params },
      parseAs: 'blob',
    });
    if (!res.response.ok || !(res.data instanceof Blob)) {
      throw new ApiError(
        'Failed to download discrepancy report',
        res.response.status,
        'REPORT_ERROR',
      );
    }
    return res.data;
  },

  verifyPublicPack: async (packId: string, hash?: string): Promise<PublicVerifyPackDTO> => {
    const res = await typedApi.GET('/verify/{packId}', {
      params: { path: { packId }, query: hash ? { hash } : undefined },
    });
    if (!res.response.ok) {
      const errBody = (res.error ?? {}) as { error?: { code?: string; message?: string } };
      throw new ApiError(
        errBody.error?.message ?? 'Verification record not found',
        res.response.status,
        errBody.error?.code ?? 'VERIFY_NOT_FOUND',
      );
    }
    const envelope = res.data as { data?: PublicVerifyPackDTO } | undefined;
    return envelope?.data as PublicVerifyPackDTO;
  },

  triggerAnchorNow: () =>
    unwrapTypedCall<AnchorNowResultDTO>('/anchors/now', (headers) =>
      typedApi.POST('/anchors/now', { headers }),
    ),

  verifyPOAnchor: (poId: string) =>
    unwrapTypedCall<VerifyAnchorResultDTO>(`/purchase-orders/${poId}/anchor/verify`, (headers) =>
      typedApi.GET('/purchase-orders/{id}/anchor/verify', {
        headers,
        params: { path: { id: poId } },
      }),
    ),

  refreshEvidencePackAnchor: (poId: string, packId: string) =>
    unwrapTypedCall<{ packId: string; anchorStatus: 'anchored' | 'unanchored' }>(
      `/purchase-orders/${poId}/evidence-packs/${packId}/refresh-anchor`,
      (headers) =>
        typedApi.POST('/purchase-orders/{id}/evidence-packs/{packId}/refresh-anchor', {
          headers,
          params: { path: { id: poId, packId } },
        }),
    ),

  getAnalyticsOverview: (params?: { from?: string; to?: string; supplierId?: string }) =>
    unwrapTypedCall<AnalyticsOverviewDTO>('/analytics/overview', (headers) =>
      typedApi.GET('/analytics/overview', {
        headers,
        params: { query: params },
      }),
    ),

  getAnalyticsSuppliers: (params?: { from?: string; to?: string }) =>
    unwrapTypedCall<SupplierScorecardDTO[]>('/analytics/suppliers', (headers) =>
      typedApi.GET('/analytics/suppliers', {
        headers,
        params: { query: params },
      }),
    ),

  getSupplierScorecard: (supplierId: string, params?: { from?: string; to?: string }) =>
    unwrapTypedCall<SupplierScorecardDTO>(
      `/analytics/suppliers/${supplierId}/scorecard`,
      (headers) =>
        typedApi.GET('/analytics/suppliers/{id}/scorecard', {
          headers,
          params: { path: { id: supplierId }, query: params },
        }),
    ),

  getAnalyticsAnomalies: (params?: { includeDismissed?: boolean }) =>
    unwrapTypedCall<AnalyticsAnomaliesResponseDTO>('/analytics/anomalies', (headers) =>
      typedApi.GET('/analytics/anomalies', {
        headers,
        params: { query: params },
      }),
    ),

  dismissAnalyticsAnomaly: (anomalyKey: string, reason: string) =>
    unwrapTypedCall<{ dismissed: boolean }>(
      `/analytics/anomalies/${encodeURIComponent(anomalyKey)}/dismiss`,
      (headers) =>
        typedApi.POST('/analytics/anomalies/{id}/dismiss', {
          headers,
          params: { path: { id: encodeURIComponent(anomalyKey) } },
          body: { reason },
        }),
    ),
};
