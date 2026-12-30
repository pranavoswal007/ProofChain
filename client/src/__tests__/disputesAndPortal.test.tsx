import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisputeDTO, TimelineItemDTO } from '@/api/client';
import { SupplierApiError, supplierClient, type SupplierDisputeDTO } from '@/api/supplierClient';
import { CommentComposer } from '@/components/disputes/CommentComposer';
import { EvidenceTimeline } from '@/components/disputes/EvidenceTimeline';
import { IntegrityGateBanner } from '@/components/disputes/IntegrityGateBanner';
import { ResolutionDialog } from '@/components/disputes/ResolutionDialog';
import { VerifyIntegrityPanel } from '@/components/disputes/VerifyIntegrityPanel';
import * as authMod from '@/context/AuthContext';
import { SupplierPortalApp } from '@/pages/SupplierPortalApp';
import {
  computeClientTaxBreakdown,
  computeSlaDisplay,
  computeServerClockOffsetMs,
} from '@/lib/sla';
import { buildSocketConnectionConfig } from '@/lib/socketConfig';

function makeAuthCtx(role: 'Admin' | 'Manager' | 'Warehouse'): ReturnType<typeof authMod.useAuth> {
  return {
    user: {
      id: 'u1',
      name: `${role} User`,
      email: `${role.toLowerCase()}@test.io`,
      role,
      orgId: 'org1',
      currency: 'INR',
      blindReceiving: false,
      warehouseCanSeePrices: false,
      requireDriverSignatureOrReason: true,
    },
    token: null,
    isLoading: false,
    isOfflineSession: false,
    setSession: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue('refreshed'),
    logout: vi.fn().mockResolvedValue(true),
  };
}

const SAMPLE_DISPUTE: DisputeDTO = {
  _id: 'disp-1',
  poId: 'po-1',
  supplierId: 'sup-1',
  status: 'Under Review',
  version: 2,
  reason: '40 units short on SKU-VALVE-01',
  financialImpact: 8000000,
  taxTotal: 1440000,
  financialImpactInclTax: 9440000,
  slaDeadline: new Date(Date.now() + 3600_000).toISOString(),
  discrepancies: [
    {
      sku: 'SKU-VALVE-01',
      name: 'Brass Valve',
      orderedQty: 500,
      receivedQty: 460,
      damagedQty: 0,
      goodQty: 460,
      discrepancyQty: 40,
      classification: 'shortage',
      unitPrice: 200000,
      financialImpact: 8000000,
    },
  ],
};

describe('Checkpoint B: Dispute UI & Safety Checks', () => {
  it('SLA countdown uses serverNow offset (never bare device clock) and formats Overdue by X after breach', () => {
    const now = 1_700_000_000_000;
    const serverNowIso = new Date(now + 3 * 3600_000).toISOString(); // server clock +3h ahead of device clock
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const offset = computeServerClockOffsetMs(serverNowIso);
    vi.restoreAllMocks();

    const deadlineIso = new Date(now + 3600_000).toISOString(); // +1h on device, already 2h overdue on server clock!
    const display = computeSlaDisplay(deadlineIso, offset, now);
    expect(display.overdue).toBe(true);
    expect(display.label).toBe('Overdue by 2h');
  });

  it('GST breakdown rounds half-up per line in integer minor units', () => {
    const breakdown = computeClientTaxBreakdown(
      [{ financialImpact: 110 }, { financialImpact: 110 }],
      500,
    );
    expect(breakdown.totalExTax).toBe(220);
    expect(breakdown.taxTotal).toBe(12);
    expect(breakdown.totalInclTax).toBe(232);
  });

  it('CommentComposer defaults to Internal visibility with no edit or delete actions', () => {
    render(
      <CommentComposer isSubmitting={false} onSubmit={vi.fn().mockResolvedValue(undefined)} />,
    );
    const internalBtn = screen.getByRole('radio', { name: /Internal only/i });
    expect(internalBtn).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: /Post internal comment/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit|Delete/i })).not.toBeInTheDocument();
  });

  it('CommentComposer switching to Shared displays persistent Supplier warning, updates CTA, and requires confirm step', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<CommentComposer isSubmitting={false} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('radio', { name: /Share with supplier/i }));
    expect(
      screen.getByText(/Supplier will see this comment in the dispute portal/i),
    ).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText(/Write a note to the supplier/i);
    fireEvent.change(textarea, { target: { value: 'Please attach weighbridge slip' } });

    fireEvent.click(screen.getByRole('button', { name: /Send to supplier/i }));
    // First click opens confirm bar; does not immediately submit
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/Confirm sharing permanently with supplier/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Confirm & send to supplier/i }));
    expect(onSubmit).toHaveBeenCalledWith({
      body: 'Please attach weighbridge slip',
      visibility: 'shared',
    });
  });

  it('ResolutionDialog shows en-IN GST breakdown, held vs payable balance, Manager cap block, and Admin-only override', () => {
    const { rerender } = render(
      <ResolutionDialog
        open
        mode="resolve"
        dispute={SAMPLE_DISPUTE}
        poTotalValue={100000000}
        heldAmount={9440000}
        currency="INR"
        userRole="Manager"
        isSubmitting={false}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByText(/80,000\.00/)).toBeInTheDocument();
    expect(screen.getByText(/14,400\.00/)).toBeInTheDocument();
    expect(screen.getAllByText(/94,400\.00/).length).toBeGreaterThan(0);

    // Manager entering > 94,400 sees inline cap block and NO Override Reason input
    const amountInput = screen.getByLabelText(/Settlement Amount/i);
    fireEvent.change(amountInput, { target: { value: '120000' } });
    expect(screen.getByText(/Managers cannot exceed this cap/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Admin Override Reason/i)).not.toBeInTheDocument();

    // Admin sees Override Reason input and preserves draft notes on conflict banner
    const notesInput = screen.getByLabelText(/Closing \/ Proposal Note/i);
    fireEvent.change(notesInput, { target: { value: 'Keep this draft note across 409' } });

    rerender(
      <ResolutionDialog
        open
        mode="resolve"
        dispute={{ ...SAMPLE_DISPUTE, version: 3 }}
        poTotalValue={100000000}
        heldAmount={9440000}
        currency="INR"
        userRole="Admin"
        conflictMessage="Someone else changed this dispute"
        isSubmitting={false}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByLabelText(/Admin Override Reason/i)).toBeInTheDocument();
    expect(screen.getByText(/Someone else changed this dispute/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue('Keep this draft note across 409')).toBeInTheDocument();
  });

  it('VerifyIntegrityPanel renders valid and tampered states with offending event and scope caveat', () => {
    const timeline: TimelineItemDTO[] = [
      {
        _id: 'e1',
        seq: 1,
        type: 'DISPUTE_OPENED',
        timestamp: '2026-12-10T10:00:00.000Z',
        summary: 'Dispute opened for 40 short units',
        actorLabel: 'System',
        visibility: 'shared',
        shortHash: 'abc123456789',
      },
    ];

    const spy = vi.spyOn(authMod, 'useAuth').mockReturnValue(makeAuthCtx('Manager'));

    try {
      const { rerender } = render(
        <VerifyIntegrityPanel
          poId="po-1"
          isFetching={false}
          onVerify={vi.fn()}
          verifyData={{ valid: true, brokenAtIndex: null, totalEvents: 5 }}
          timelineItems={timeline}
        />,
      );

      expect(screen.getByText(/Chain verified intact/i)).toBeInTheDocument();
      expect(screen.getByText(/What this proves & what it does not prove/i)).toBeInTheDocument();

      rerender(
        <VerifyIntegrityPanel
          poId="po-1"
          isFetching={false}
          onVerify={vi.fn()}
          verifyData={{
            valid: false,
            brokenAtIndex: 1,
            totalEvents: 5,
            reason: 'Event payload hash mismatch',
          }}
          timelineItems={timeline}
        />,
      );

      expect(screen.getByText(/Tampering detected at seq #1/i)).toBeInTheDocument();
      expect(screen.getByText(/DISPUTE_OPENED/)).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it('EvidenceTimeline formats timestamps in Asia/Kolkata with UTC tooltip and hides Internal chip when external', () => {
    const items: TimelineItemDTO[] = [
      {
        _id: 'tl-1',
        seq: 0,
        type: 'EVIDENCE_UPLOADED',
        timestamp: '2026-12-10T10:00:00.000Z',
        summary: 'Uploaded pallet photo',
        actorLabel: 'Receiving team',
        visibility: 'shared',
        shortHash: 'hash0000001',
      },
    ];

    render(<EvidenceTimeline items={items} canSeeInternal={false} />);
    expect(screen.queryByRole('button', { name: 'Internal' })).not.toBeInTheDocument();
    // Asia/Kolkata is +05:30 from 10:00 UTC -> 15:30
    expect(screen.getByText(/15:30/)).toHaveAttribute('title', expect.stringContaining('UTC'));
  });

  it('EvidenceTimeline switches to virtualized scroll container past 50 events', () => {
    const items: TimelineItemDTO[] = Array.from({ length: 60 }, (_, idx) => ({
      _id: `tl-${idx}`,
      seq: idx,
      type: idx % 2 === 0 ? 'EVIDENCE_UPLOADED' : 'COMMENT_ADDED',
      timestamp: '2026-12-10T10:00:00.000Z',
      summary: `Event summary item #${idx}`,
      actorLabel: 'Manager User',
      visibility: idx % 2 === 0 ? 'shared' : 'internal',
      shortHash: `hash000000${idx}`,
    }));

    render(<EvidenceTimeline items={items} canSeeInternal />);
    expect(screen.getByLabelText('Virtualized evidence timeline')).toBeInTheDocument();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('B.1 #1: ResolutionDialog parses "1,13,280" into 11328000 minor units without float drift', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const highCapDispute: DisputeDTO = {
      ...SAMPLE_DISPUTE,
      financialImpact: 12000000,
      taxTotal: 2160000,
      financialImpactInclTax: 14160000,
      discrepancies: [
        {
          sku: 'SKU-VALVE-01',
          name: 'Brass Valve',
          orderedQty: 500,
          receivedQty: 440,
          damagedQty: 0,
          goodQty: 440,
          discrepancyQty: 60,
          classification: 'shortage',
          unitPrice: 200000,
          financialImpact: 12000000,
        },
      ],
    };

    render(
      <ResolutionDialog
        open
        mode="resolve"
        dispute={highCapDispute}
        poTotalValue={200000000}
        heldAmount={14160000}
        currency="INR"
        userRole="Manager"
        isSubmitting={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    const amountInput = screen.getByLabelText(/Settlement Amount/i);
    fireEvent.change(amountInput, { target: { value: '1,13,280' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Resolution' }));
    });
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 11328000,
        supplierAgreed: false,
      }),
    );
  });

  it('B.1 #1: ResolutionDialog requires separate managerAttested reason while deriving supplierAgreed from ledger', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <ResolutionDialog
        open
        mode="resolve"
        dispute={{ ...SAMPLE_DISPUTE, supplierAcceptedInLedger: true }}
        poTotalValue={100000000}
        heldAmount={9440000}
        currency="INR"
        userRole="Manager"
        isSubmitting={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />,
    );

    expect(
      screen.getByText(/Supplier agreement verified in immutable ledger/i),
    ).toBeInTheDocument();

    const attestCheckbox = screen.getByRole('checkbox', { name: /Manager attestation/i });
    fireEvent.click(attestCheckbox);
    expect(screen.getByRole('button', { name: 'Confirm Resolution' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Manager Attestation Reason/i), {
      target: { value: 'Credit note CN-420 received by email' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Resolution' }));
    });
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierAgreed: true,
        managerAttested: true,
        managerAttestationReason: 'Credit note CN-420 received by email',
      }),
    );
  });

  it('B.1 #2: IntegrityGateBanner shows tamper alert for Manager and Admin-only acknowledgement input', () => {
    const managerSpy = vi.spyOn(authMod, 'useAuth').mockReturnValue(makeAuthCtx('Manager'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <IntegrityGateBanner
            poId="po-1"
            poNumber="PO-2026-999"
            integrity={{
              valid: false,
              brokenAtIndex: 2,
              reason: 'Hash mismatch at seq 2',
              acknowledged: false,
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      screen.getByText(/Ledger Tamper Detected — Resolve & Evidence Pack Blocked/i),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/Integrity acknowledgement reason/i)).not.toBeInTheDocument();

    managerSpy.mockReturnValue(makeAuthCtx('Admin'));
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <IntegrityGateBanner
            poId="po-1"
            poNumber="PO-2026-999"
            integrity={{
              valid: false,
              brokenAtIndex: 2,
              reason: 'Hash mismatch at seq 2',
              acknowledged: false,
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText(/Integrity acknowledgement reason/i)).toBeInTheDocument();
  });

  it('B.1 #7: EvidenceTimeline slices initialVisibleCount (5) and expands full list when View all is clicked', () => {
    const items: TimelineItemDTO[] = Array.from({ length: 8 }, (_, idx) => ({
      _id: `tl-m-${idx}`,
      seq: idx,
      type: 'EVIDENCE_UPLOADED',
      timestamp: '2026-12-10T10:00:00.000Z',
      summary: `Timeline event #${idx}`,
      actorLabel: 'Manager User',
      visibility: 'shared',
      shortHash: `hash000${idx}`,
    }));

    render(<EvidenceTimeline items={items} initialVisibleCount={5} />);
    expect(screen.getByText('Timeline event #0')).toBeInTheDocument();
    expect(screen.queryByText('Timeline event #6')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /View all \(8 events\)/i }));
    expect(screen.getByText('Timeline event #6')).toBeInTheDocument();
  });

  function renderPortal() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
      <QueryClientProvider client={qc}>
        <SupplierPortalApp />
      </QueryClientProvider>,
    );
  }

  const SAMPLE_SUPPLIER_DISPUTE: SupplierDisputeDTO = {
    _id: 'disp-sup-1',
    status: 'Supplier Notified',
    reason: '40 units short on SKU-VALVE-01',
    poNumber: 'PO-2026-1001',
    deliveryNo: 'DN-42',
    supplierName: 'Bharat Forgings',
    currency: 'INR',
    slaDeadline: new Date(Date.now() + 86_400_000).toISOString(),
    serverNow: new Date().toISOString(),
    financialSummary: { exTax: 8000000, taxTotal: 1440000, inclTax: 9440000 },
    discrepancies: [
      {
        sku: 'SKU-VALVE-01',
        name: 'Brass Valve',
        orderedQty: 500,
        receivedQty: 460,
        damagedQty: 0,
        discrepancyQty: 40,
        classification: 'shortage',
        financialImpact: 8000000,
      },
    ],
    stepUpRequired: false,
    stepUpVerified: false,
    evidence: [],
  };

  it('B.1 #11 (paste-code fallback): SupplierPortalApp shows paste access code input when URL fragment is absent and cookie session fails', async () => {
    vi.spyOn(supplierClient, 'getDispute').mockRejectedValueOnce(
      new SupplierApiError('No active supplier session', 401, 'UNAUTHORIZED'),
    );

    renderPortal();

    await waitFor(() => expect(screen.getByText(/Enter Portal Access Code/i)).toBeInTheDocument());
    expect(screen.getByLabelText(/Access code/i)).toBeInTheDocument();
  });

  it('B.1 #11 (expired token): SupplierPortalApp shows Access Link Expired or Revoked when fragment exchange returns 401', async () => {
    window.history.replaceState(null, '', '/portal/dispute#token=expired-tok-abc');
    vi.spyOn(supplierClient, 'exchangeSession').mockRejectedValueOnce(
      new SupplierApiError('Invalid or expired supplier access link', 401, 'UNAUTHORIZED'),
    );

    renderPortal();

    await waitFor(() =>
      expect(screen.getByText(/Access Link Expired or Revoked/i)).toBeInTheDocument(),
    );
    expect(screen.getByText(/Invalid or expired supplier access link/i)).toBeInTheDocument();
  });

  it('B.1 #11 (revoked mid-session): SupplierPortalApp transitions to Access Link Expired or Revoked when getDispute returns 401', async () => {
    window.history.replaceState(null, '', '/portal/dispute#token=live-tok-xyz');
    vi.spyOn(supplierClient, 'exchangeSession').mockResolvedValueOnce({
      disputeId: 'disp-sup-1',
      supplierName: 'Bharat Forgings',
      expiresAt: new Date(Date.now() + 1800_000).toISOString(),
      csrfToken: 'csrf-1',
    });
    vi.spyOn(supplierClient, 'getDispute').mockRejectedValueOnce(
      new SupplierApiError('Token revoked by buyer', 401, 'UNAUTHORIZED'),
    );

    renderPortal();

    await waitFor(() =>
      expect(screen.getByText(/Access Link Expired or Revoked/i)).toBeInTheDocument(),
    );
  });

  it('B.1 #11 (offline): SupplierPortalApp shows offline screen with Retry connection button on network error', async () => {
    window.history.replaceState(null, '', '/portal/dispute#token=offline-tok');
    vi.spyOn(supplierClient, 'exchangeSession').mockRejectedValueOnce(
      new SupplierApiError('Network unreachable', 0, 'NETWORK_ERROR'),
    );

    renderPortal();

    await waitFor(() => expect(screen.getByText(/You are offline/i)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Retry connection/i })).toBeInTheDocument();
  });

  it('B.1 #11 (step-up code): SupplierPortalApp shows 6-digit security verification gate and verifies code', async () => {
    vi.spyOn(supplierClient, 'getDispute').mockResolvedValue({
      ...SAMPLE_SUPPLIER_DISPUTE,
      stepUpRequired: true,
      stepUpVerified: false,
    });
    vi.spyOn(supplierClient, 'getTimeline').mockResolvedValue({
      items: [],
      serverNow: new Date().toISOString(),
    });
    vi.spyOn(supplierClient, 'verifyChain').mockResolvedValue({
      valid: true,
      checkedAt: new Date().toISOString(),
    });
    const reqSpy = vi.spyOn(supplierClient, 'requestStepUp').mockResolvedValueOnce({
      sent: true,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      devCode: '482910',
    });
    const verSpy = vi.spyOn(supplierClient, 'verifyStepUp').mockResolvedValueOnce({
      verified: true,
      verifiedAt: new Date().toISOString(),
    });

    renderPortal();

    await waitFor(() =>
      expect(screen.getByText(/Additional 6-digit verification required/i)).toBeInTheDocument(),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Send 6-digit code/i }));
    });
    expect(reqSpy).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText(/Enter 6-digit verification code/i), {
      target: { value: '482910' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify code/i }));
    });
    expect(verSpy).toHaveBeenCalledWith('482910');
  });

  it('H.1 #6c: buildSocketConnectionConfig uses Render VITE_SOCKET_URL with WebSocket+polling and falls back to HTTP polling through proxy when unset', () => {
    const direct = buildSocketConnectionConfig('jwt-tok', 'https://proofchain-api.onrender.com/');
    expect(direct.url).toBe('https://proofchain-api.onrender.com');
    expect(direct.options.transports).toEqual(['websocket', 'polling']);
    expect(direct.options.withCredentials).toBe(true);
    expect(direct.options.auth).toEqual({ token: 'jwt-tok' });

    const proxied = buildSocketConnectionConfig('jwt-tok', '');
    expect(proxied.url).toBe('/');
    expect(proxied.options.transports).toEqual(['polling']);
    expect(proxied.options.withCredentials).toBe(true);
  });
});
