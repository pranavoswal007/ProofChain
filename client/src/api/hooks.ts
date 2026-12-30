import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  apiClient,
  type AddDisputeCommentBody,
  type CreatePOBody,
  type DisputeDTO,
  type IntegrityStatusDTO,
  type ProposeResolutionBody,
  type PurchaseOrderDTO,
  type RefuseDriverSignatureBody,
  type ReopenDisputeBody,
  type ResolveDisputeBody,
  type SubmitDraftBody,
  type TransitionDisputeBody,
  type UploadSignatureBody,
} from './client';

export const queryKeys = {
  suppliers: (params?: object) => ['suppliers', params] as const,
  pos: (params?: object) => ['purchase-orders', params] as const,
  po: (id: string) => ['purchase-order', id] as const,
  poEvents: (id: string) => ['purchase-order-events', id] as const,
  poTimeline: (id: string, params?: object) => ['purchase-order-timeline', id, params] as const,
  poVerify: (id: string) => ['purchase-order-verify', id] as const,
  shipments: (params?: object) => ['shipments', params] as const,
  evidence: (shipmentId: string) => ['evidence', shipmentId] as const,
  disputes: (params?: object) => ['disputes', params] as const,
  dispute: (id: string) => ['dispute', id] as const,
  disputeOutbox: (id: string) => ['dispute-outbox', id] as const,
  poEvidencePacks: (id: string) => ['po-evidence-packs', id] as const,
  poAnchorVerify: (id: string) => ['po-anchor-verify', id] as const,
  analyticsOverview: (params?: object) => ['analytics-overview', params] as const,
  analyticsSuppliers: (params?: object) => ['analytics-suppliers', params] as const,
  analyticsScorecard: (id: string, params?: object) => ['analytics-scorecard', id, params] as const,
  analyticsAnomalies: (params?: object) => ['analytics-anomalies', params] as const,
  notifications: () => ['notifications'] as const,
};

export function useSuppliers(params?: { page?: number; limit?: number; search?: string }) {
  return useQuery({
    queryKey: queryKeys.suppliers(params),
    queryFn: () => apiClient.listSuppliers(params),
  });
}

export function usePurchaseOrders(params?: {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
}) {
  return useQuery({
    queryKey: queryKeys.pos(params),
    queryFn: () => apiClient.listPOs(params),
  });
}

export function usePurchaseOrder(id: string | undefined) {
  return useQuery({
    queryKey: queryKeys.po(id ?? ''),
    queryFn: () => apiClient.getPO(id!),
    enabled: Boolean(id),
  });
}

export function usePOEvents(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.poEvents(id ?? ''),
    queryFn: () => apiClient.getPOEvents(id!),
    enabled: Boolean(id) && enabled,
  });
}

export function usePOTimeline(
  poId: string | undefined,
  params?: { cursor?: number; limit?: number; sortOrder?: 'asc' | 'desc' },
) {
  return useQuery({
    queryKey: queryKeys.poTimeline(poId ?? '', params),
    queryFn: () => apiClient.getPOTimeline(poId!, params),
    enabled: Boolean(poId),
  });
}

export function usePOVerify(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.poVerify(id ?? ''),
    queryFn: () => apiClient.verifyPOChain(id!),
    enabled: Boolean(id) && enabled,
  });
}

export function useCreatePO() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreatePOBody) => apiClient.createPO(body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['purchase-orders'] });
    },
  });
}

export function useCloseReceiving(poId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (notes?: string) => apiClient.closeReceiving(poId, notes),
    // Optimistic UI update: immediately show PO as Closed while server reconciles
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: queryKeys.po(poId) });
      const prev = qc.getQueryData<PurchaseOrderDTO>(queryKeys.po(poId));
      if (prev) {
        qc.setQueryData<PurchaseOrderDTO>(queryKeys.po(poId), { ...prev, status: 'Closed' });
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(queryKeys.po(poId), ctx.prev);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.po(poId) });
      void qc.invalidateQueries({ queryKey: queryKeys.poEvents(poId) });
      void qc.invalidateQueries({ queryKey: ['purchase-order-timeline', poId] });
      void qc.invalidateQueries({ queryKey: queryKeys.poVerify(poId) });
      void qc.invalidateQueries({ queryKey: ['purchase-orders'] });
      void qc.invalidateQueries({ queryKey: ['disputes'] });
    },
  });
}

export function useShipments(params?: { poId?: string; page?: number; limit?: number }) {
  return useQuery({
    queryKey: queryKeys.shipments(params),
    queryFn: () => apiClient.listShipments(params),
  });
}

export function useShipmentEvidence(shipmentId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.evidence(shipmentId ?? ''),
    queryFn: () => apiClient.listShipmentEvidence(shipmentId!),
    enabled: Boolean(shipmentId),
  });
}

export function useSubmitDraftShipment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ shipmentId, body }: { shipmentId: string; body: SubmitDraftBody }) =>
      apiClient.submitDraftShipment(shipmentId, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['purchase-orders'] });
      void qc.invalidateQueries({ queryKey: ['shipments'] });
      void qc.invalidateQueries({ queryKey: ['disputes'] });
    },
  });
}

export function useUploadSignature() {
  return useMutation({
    mutationFn: (body: UploadSignatureBody) => apiClient.uploadSignature(body),
  });
}

export function useRefuseDriverSignature() {
  return useMutation({
    mutationFn: (body: RefuseDriverSignatureBody) => apiClient.refuseDriverSignature(body),
  });
}

export function useVoidEvidence() {
  return useMutation({
    mutationFn: ({ evidenceId, reason }: { evidenceId: string; reason: string }) =>
      apiClient.voidEvidence(evidenceId, reason),
  });
}

export function useDisputes(
  params?: {
    page?: number;
    limit?: number;
    status?: string;
    supplierId?: string;
    overdueOnly?: boolean;
  },
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.disputes(params),
    queryFn: () => apiClient.listDisputes(params),
    enabled,
  });
}

export function useDispute(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.dispute(id ?? ''),
    queryFn: () => apiClient.getDispute(id!),
    enabled: Boolean(id) && enabled,
  });
}

function invalidateDisputeRelated(
  qc: ReturnType<typeof useQueryClient>,
  disputeId: string,
  poId?: string,
) {
  void qc.invalidateQueries({ queryKey: queryKeys.dispute(disputeId) });
  void qc.invalidateQueries({ queryKey: ['disputes'] });
  if (poId) {
    void qc.invalidateQueries({ queryKey: queryKeys.po(poId) });
    void qc.invalidateQueries({ queryKey: ['purchase-order-timeline', poId] });
    void qc.invalidateQueries({ queryKey: queryKeys.poVerify(poId) });
    void qc.invalidateQueries({ queryKey: ['purchase-orders'] });
  }
}

export function useDisputeTransition(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TransitionDisputeBody) => apiClient.transitionDispute(disputeId, body),
    onSuccess: (updated: DisputeDTO) => {
      qc.setQueryData(queryKeys.dispute(disputeId), updated);
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useProposeResolution(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProposeResolutionBody) =>
      apiClient.proposeDisputeResolution(disputeId, body),
    onSuccess: (updated: DisputeDTO) => {
      qc.setQueryData(queryKeys.dispute(disputeId), updated);
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useResolveDispute(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ResolveDisputeBody) => apiClient.resolveDispute(disputeId, body),
    onSuccess: (updated: DisputeDTO) => {
      qc.setQueryData(queryKeys.dispute(disputeId), updated);
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useReopenDispute(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ReopenDisputeBody) => apiClient.reopenDispute(disputeId, body),
    onSuccess: (updated: DisputeDTO) => {
      qc.setQueryData(queryKeys.dispute(disputeId), updated);
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useAddDisputeComment(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AddDisputeCommentBody) => apiClient.addDisputeComment(disputeId, body),
    onSuccess: () => {
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useIssueMagicLink(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.issueMagicLink(disputeId),
    onSuccess: () => {
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useRevokeMagicLinks(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.revokeMagicLinks(disputeId),
    onSuccess: () => {
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useAcknowledgeIntegrity(poId: string, disputeId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reason: string) => apiClient.acknowledgePOIntegrity(poId, reason),
    onSuccess: (updatedStatus: IntegrityStatusDTO) => {
      qc.setQueryData<PurchaseOrderDTO>(queryKeys.po(poId), (old) =>
        old ? { ...old, integrityStatus: updatedStatus } : old,
      );
      if (disputeId) {
        qc.setQueryData<DisputeDTO>(queryKeys.dispute(disputeId), (old) =>
          old ? { ...old, integrityStatus: updatedStatus } : old,
        );
      }
      void qc.invalidateQueries({ queryKey: queryKeys.po(poId) });
      void qc.invalidateQueries({ queryKey: queryKeys.poVerify(poId) });
      if (disputeId) {
        void qc.invalidateQueries({ queryKey: queryKeys.dispute(disputeId) });
      }
      void qc.invalidateQueries({ queryKey: queryKeys.notifications() });
    },
  });
}

export function usePOEvidencePacks(poId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.poEvidencePacks(poId ?? ''),
    queryFn: () => apiClient.listEvidencePacks(poId!),
    enabled: Boolean(poId) && enabled,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (
        Array.isArray(data) &&
        data.some((p) => p.status === 'pending' || p.status === 'processing')
      ) {
        return 800;
      }
      return false;
    },
  });
}

export function useCreateEvidencePack(poId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (variant: 'internal' | 'shareable') => apiClient.createEvidencePack(poId, variant),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.poEvidencePacks(poId) });
      void qc.invalidateQueries({ queryKey: ['purchase-order-timeline', poId] });
    },
  });
}

export function useShareDisputeComment(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (noteId: string) => apiClient.shareDisputeComment(disputeId, noteId),
    onSuccess: () => {
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useDisputeOutbox(disputeId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.disputeOutbox(disputeId ?? ''),
    queryFn: () => apiClient.listDisputeOutbox(disputeId!),
    enabled: Boolean(disputeId) && enabled,
  });
}

export function useResendDisputeOutbox(disputeId: string, poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.resendDisputeOutbox(disputeId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.disputeOutbox(disputeId) });
      invalidateDisputeRelated(qc, disputeId, poId);
    },
  });
}

export function useNotifications(enabled = true) {
  return useQuery({
    queryKey: queryKeys.notifications(),
    queryFn: () => apiClient.listNotifications(),
    enabled,
    refetchInterval: 30_000,
  });
}

export function useMarkNotificationRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiClient.markNotificationRead(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.notifications() });
    },
  });
}

export function useMarkAllNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.markAllNotificationsRead(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.notifications() });
    },
  });
}

export function usePOAnchorVerify(poId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.poAnchorVerify(poId ?? ''),
    queryFn: () => apiClient.verifyPOAnchor(poId!),
    enabled: Boolean(poId) && enabled,
  });
}

export function useTriggerAnchorNow(poId?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.triggerAnchorNow(),
    onSuccess: () => {
      if (poId) {
        void qc.invalidateQueries({ queryKey: queryKeys.poAnchorVerify(poId) });
        void qc.invalidateQueries({ queryKey: queryKeys.poEvidencePacks(poId) });
      } else {
        void qc.invalidateQueries({ queryKey: ['po-anchor-verify'] });
      }
    },
  });
}

export function useRefreshPackAnchor(poId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (packId: string) => apiClient.refreshEvidencePackAnchor(poId, packId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.poEvidencePacks(poId) });
      void qc.invalidateQueries({ queryKey: ['purchase-order-timeline', poId] });
    },
  });
}

export function useAnalyticsOverview(
  params?: { from?: string; to?: string; supplierId?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.analyticsOverview(params),
    queryFn: () => apiClient.getAnalyticsOverview(params),
    enabled,
  });
}

export function useAnalyticsSuppliers(params?: { from?: string; to?: string }, enabled = true) {
  return useQuery({
    queryKey: queryKeys.analyticsSuppliers(params),
    queryFn: () => apiClient.getAnalyticsSuppliers(params),
    enabled,
  });
}

export function useSupplierScorecard(
  supplierId: string | undefined,
  params?: { from?: string; to?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.analyticsScorecard(supplierId ?? '', params),
    queryFn: () => apiClient.getSupplierScorecard(supplierId!, params),
    enabled: Boolean(supplierId) && enabled,
  });
}

export function useAnalyticsAnomalies(params?: { includeDismissed?: boolean }, enabled = true) {
  return useQuery({
    queryKey: queryKeys.analyticsAnomalies(params),
    queryFn: () => apiClient.getAnalyticsAnomalies(params),
    enabled,
  });
}

export function useDismissAnalyticsAnomaly() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ anomalyKey, reason }: { anomalyKey: string; reason: string }) =>
      apiClient.dismissAnalyticsAnomaly(anomalyKey, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['analytics-anomalies'] });
    },
  });
}
