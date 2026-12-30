import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EvidenceDTO, PurchaseOrderDTO } from '@/api/client';
import { AuthImage } from '@/components/ui/AuthImage';
import { QuantityStepper } from '@/components/ui/QuantityStepper';
import { EvidenceCard } from '@/components/wizard/EvidenceCard';
import { SignaturePad } from '@/components/wizard/SignaturePad';
import { AuthProvider, getInMemoryToken, useAuth } from '@/context/AuthContext';
import { formatCurrency, parseMajorCurrencyToMinorUnits } from '@/lib/utils';
import { MAX_CLIENT_EVIDENCE_BYTES } from '@/lib/socketConfig';
import {
  cleanupExpiredOtherUserDrafts,
  clearWizardDraft,
  computeBlobSha256Hex,
  computeDiscrepancyPreview,
  createEmptyDraft,
  getBlobFromIndexedDb,
  hasUnsavedWizardDraft,
  loadWizardDraft,
  saveBlobToIndexedDb,
  saveWizardDraft,
} from '@/lib/wizardDraftStore';

const mockIdb = new Map<string, unknown>();

vi.mock('idb-keyval', () => ({
  set: vi.fn(async (key: string, val: unknown) => {
    mockIdb.set(key, val);
  }),
  get: vi.fn(async (key: string) => mockIdb.get(key)),
  del: vi.fn(async (key: string) => {
    mockIdb.delete(key);
  }),
  keys: vi.fn(async () => Array.from(mockIdb.keys())),
}));

describe('Client Wizard Logic, Money Formatting, Signatures, Voiding & Offline Auth', () => {
  beforeEach(() => {
    localStorage.clear();
    mockIdb.clear();
    document.cookie = 'proofchain_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('formats integer INR minor units with en-IN grouping (40 x 2,000.00 = 80,000.00) and zero float drift', () => {
    const qty = 40;
    const unitPricePaise = 200000;
    const impactPaise = qty * unitPricePaise;
    expect(Number.isInteger(impactPaise)).toBe(true);
    expect(impactPaise).toBe(8000000);
    expect(formatCurrency(impactPaise, 'INR')).toBe('₹80,000.00');
    expect(formatCurrency(100000000, 'INR')).toBe('₹10,00,000.00');
  });

  it('scopes localStorage and IndexedDB drafts by userId + orgId and clears cleanly on logout', async () => {
    const draftA = createEmptyDraft('po-1');
    expect(draftA.deliveryNo).toBe('');
    expect(draftA.deliveryCompletion).toBeNull();

    draftA.step = 4;
    draftA.deliveryNo = 'BOL-USER-A';
    saveWizardDraft('org-1', 'user-a', draftA);
    await saveBlobToIndexedDb(
      'org-1',
      'user-a',
      'blob-1',
      new Blob(['hello'], { type: 'image/png' }),
    );

    expect(loadWizardDraft('org-1', 'user-b')).toBeNull();
    expect(hasUnsavedWizardDraft('org-1', 'user-b')).toBe(false);

    expect(hasUnsavedWizardDraft('org-1', 'user-a')).toBe(true);
    expect(loadWizardDraft('org-1', 'user-a')?.deliveryNo).toBe('BOL-USER-A');
    expect(await getBlobFromIndexedDb('org-1', 'user-a', 'blob-1')).toBeInstanceOf(Blob);

    await clearWizardDraft('org-1', 'user-a');
    expect(loadWizardDraft('org-1', 'user-a')).toBeNull();
    expect(await getBlobFromIndexedDb('org-1', 'user-a', 'blob-1')).toBeUndefined();
  });

  it('preserves idempotencyKey across save/restore and regenerates only on fresh draft after submit', () => {
    const draft = createEmptyDraft('po-1');
    const initialKey = draft.idempotencyKey;
    expect(initialKey.length).toBeGreaterThanOrEqual(8);

    saveWizardDraft('org-1', 'user-a', { ...draft, step: 3 });
    const restored = loadWizardDraft('org-1', 'user-a');
    expect(restored?.idempotencyKey).toBe(initialKey);

    const nextDraft = createEmptyDraft('po-2');
    expect(nextDraft.idempotencyKey).not.toBe(initialKey);
  });

  it('computes live discrepancy preview for empty, matched, shortage, and blind modes', () => {
    const po = {
      _id: 'po-1',
      poNumber: 'PO-100',
      supplierId: 'sup-1',
      expectedDeliveryDate: new Date().toISOString(),
      status: 'Open',
      lineItems: [{ sku: 'SKU-1', name: 'Valve', orderedQty: 500, unitPrice: 200000 }],
    } satisfies PurchaseOrderDTO;

    const prior = new Map<string, { received: number; damaged: number }>();

    const emptyPreview = computeDiscrepancyPreview({
      po,
      priorBySku: prior,
      lines: {
        'SKU-1': { sku: 'SKU-1', receivedQty: '', damagedQty: 0, damageReason: '', notes: '' },
      },
      isBlind: false,
    });
    expect(emptyPreview.allLinesEntered).toBe(false);
    expect(emptyPreview.label).toContain('Enter physical counts');

    const shortPreview = computeDiscrepancyPreview({
      po,
      priorBySku: prior,
      lines: {
        'SKU-1': { sku: 'SKU-1', receivedQty: 460, damagedQty: 0, damageReason: '', notes: '' },
      },
      isBlind: false,
    });
    expect(shortPreview.allLinesEntered).toBe(true);
    expect(shortPreview.label).toBe('40 short');
    expect(shortPreview.totalShort).toBe(40);

    const matchedPreview = computeDiscrepancyPreview({
      po,
      priorBySku: prior,
      lines: {
        'SKU-1': { sku: 'SKU-1', receivedQty: 500, damagedQty: 0, damageReason: '', notes: '' },
      },
      isBlind: false,
    });
    expect(matchedPreview.label).toContain('Matched');

    const blindPreview = computeDiscrepancyPreview({
      po,
      priorBySku: prior,
      lines: {
        'SKU-1': { sku: 'SKU-1', receivedQty: 460, damagedQty: 0, damageReason: '', notes: '' },
      },
      isBlind: true,
    });
    expect(blindPreview.hidden).toBe(true);
    expect(blindPreview.label).toContain('Blind receiving');
  });

  it('QuantityStepper starts empty without native spinner and accepts explicit 0 input', () => {
    const onChange = vi.fn();
    render(<QuantityStepper label="SKU-1 received quantity" value="" onChange={onChange} />);

    const input = screen.getByRole('spinbutton', { name: 'SKU-1 received quantity' });
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('inputMode', 'numeric');
    expect(input).toHaveValue('');

    fireEvent.change(input, { target: { value: '0' } });
    expect(onChange).toHaveBeenCalledWith(0);
  });

  it('SignaturePad displays count attestation, rejects near-empty stroke, and saves full signature stroke', () => {
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      lineCap: 'round',
      lineJoin: 'round',
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      drawImage: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,FULLSIG',
    );

    const onSave = vi.fn();
    render(
      <SignaturePad
        label="Receiver Signature"
        attestationSummary="Attesting count: 460 received, 0 damaged across 1 SKU(s)"
        signerName="Carlos"
        onSignerNameChange={() => undefined}
        initialDataUrl={null}
        isUploaded={false}
        isUploading={false}
        onSaveSignature={onSave}
      />,
    );

    expect(screen.getByText(/Attesting count: 460 received/i)).toBeInTheDocument();
    const canvas = screen.getByLabelText(
      'Receiver Signature signature canvas',
    ) as HTMLCanvasElement;
    expect(canvas.style.touchAction).toBe('none');
    canvas.setPointerCapture = vi.fn();
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 560,
      height: 180,
      right: 560,
      bottom: 180,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Near-empty tap (< 5 points / < 24px distance) must be rejected
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Signature' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(/Signature stroke is too short/i)).toBeInTheDocument();

    // Full multi-point signature stroke succeeds
    fireEvent.pointerDown(canvas, { pointerId: 2, clientX: 10, clientY: 20 });
    for (let i = 1; i <= 6; i += 1) {
      fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 10 + i * 15, clientY: 20 + i * 5 });
    }
    fireEvent.pointerUp(canvas, { pointerId: 2, clientX: 100, clientY: 50 });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Signature' }));
    expect(onSave).toHaveBeenCalledWith('data:image/png;base64,FULLSIG');
  });

  it('SignaturePad displays "Signed" badge (not "Signed & hashed"), puts hashes under Details, and shows stale alert when counts change', () => {
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      lineCap: 'round',
      lineJoin: 'round',
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      drawImage: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );

    const { rerender } = render(
      <SignaturePad
        label="Receiver Signature"
        attestationSummary="Attesting count: 460 received, 0 damaged across 1 SKU(s)"
        attestationHash={'b'.repeat(64)}
        signatureHash={'c'.repeat(64)}
        signerName="Carlos"
        onSignerNameChange={() => undefined}
        initialDataUrl="data:image/png;base64,FULLSIG"
        isUploaded={true}
        isUploading={false}
        isStale={false}
        onSaveSignature={() => undefined}
      />,
    );

    expect(screen.getByText('Signed')).toBeInTheDocument();
    expect(screen.queryByText(/Signed & hashed/i)).toBeNull();
    expect(screen.getByText('Details')).toBeInTheDocument();

    rerender(
      <SignaturePad
        label="Receiver Signature"
        attestationSummary="Attesting count: 450 received, 0 damaged across 1 SKU(s)"
        signerName="Carlos"
        onSignerNameChange={() => undefined}
        initialDataUrl={null}
        isUploaded={false}
        isUploading={false}
        isStale={true}
        onSaveSignature={() => undefined}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/Counts changed, please re-sign/i);
  });

  it('EvidenceCard renders flags/dedupe and triggers void flow with required reason', async () => {
    const onVoid = vi.fn(async () => undefined);
    const ev: EvidenceDTO = {
      _id: 'ev-1',
      shipmentId: 'ship-1',
      type: 'photo',
      url: '/api/v1/evidence/ev-1/file',
      previewUrl: '/api/v1/evidence/ev-1/file?variant=preview',
      sha256: 'a'.repeat(64),
      severity: 'critical',
      suspiciousFlags: [
        { code: 'DUPLICATE_HASH_OTHER_SHIPMENT', message: 'Reused photo', severity: 'critical' },
        { code: 'MISSING_EXIF', message: 'No EXIF', severity: 'warning' },
      ],
      dedupeNotice: 'Identical file already uploaded to this shipment',
      filename: 'dock.heic',
      mimeType: 'image/heic',
    };

    render(<EvidenceCard evidence={ev} onVoidDraft={onVoid} />);
    expect(screen.getByText('dock.heic')).toBeInTheDocument();
    expect(screen.getByText('DUPLICATE_HASH_OTHER_SHIPMENT')).toBeInTheDocument();
    expect(screen.getByText('No camera metadata')).toBeInTheDocument();
    expect(screen.getByText('Details')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Remove from this delivery/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Removal' }));
    expect(onVoid).not.toHaveBeenCalled();
    expect(screen.getByText(/at least 3 characters/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Reason for removing draft evidence'), {
      target: { value: 'Blurry image retake' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm Removal' }));
    });
    expect(onVoid).toHaveBeenCalledWith('ev-1', 'Blurry image retake');
  });

  it('computes client-side SHA-256 matching Node server SHA-256 on raw original bytes without re-encoding', async () => {
    const rawBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x12, 0x34, 0xff, 0xd9]);
    const file = new File([rawBytes], 'dock.jpg', { type: 'image/jpeg' });
    const clientHex = await computeBlobSha256Hex(file);
    const expectedServerHex = '8dc7a348b390e1e3929fc4c2512281f36ca5a9c2785ece09963f9bae7ba8da41';
    expect(clientHex).toBe(expectedServerHex);
  });

  it('revokes created object URL on AuthImage unmount and renders non-overflowing icon fallback on error', async () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Blob(['img'], { type: 'image/jpeg' }), { status: 200 }),
    );

    const { unmount } = render(
      <AuthImage src="/api/v1/evidence/123/file" alt="Test thumbnail" mimeType="image/jpeg" />,
    );

    await waitFor(() => expect(createUrlSpy).toHaveBeenCalledTimes(1));
    unmount();
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-url');

    // Error response renders icon fallback without overflowing raw alt text node
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
    render(
      <AuthImage
        src="/api/v1/evidence/404/file"
        alt="very-long-overflowing-filename.jpg"
        mimeType="image/jpeg"
      />,
    );
    await waitFor(() => {
      expect(screen.queryByText('very-long-overflowing-filename.jpg')).toBeNull();
    });
  });

  it('AuthProvider keeps non-secret cached identity on network error during /auth/refresh, but forces logout on 401', async () => {
    const cachedProfile = {
      id: 'u1',
      name: 'Carlos',
      email: 'warehouse@proofchain.demo',
      role: 'Warehouse',
      orgId: 'org1',
      currency: 'INR',
      blindReceiving: false,
      warehouseCanSeePrices: false,
    };
    localStorage.setItem('proofchain_cached_identity_v1', JSON.stringify(cachedProfile));
    document.cookie = 'proofchain_csrf=csrf123; path=/';

    function StatusProbe() {
      const { user, isLoading, isOfflineSession } = useAuth();
      if (isLoading) return <span>loading</span>;
      return (
        <div>
          <span data-testid="probe-user">{user ? user.email : 'logged-out'}</span>
          <span data-testid="probe-offline">{String(isOfflineSession)}</span>
        </div>
      );
    }

    // Case 1: Network failure keeps cached identity (with ZERO token in memory or localStorage)
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const view1 = render(
      <AuthProvider>
        <StatusProbe />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('probe-user')).toHaveTextContent('warehouse@proofchain.demo'),
    );
    expect(screen.getByTestId('probe-offline')).toHaveTextContent('true');
    expect(getInMemoryToken()).toBeNull();
    view1.unmount();

    // Case 2: Real 401 clears cached identity and forces login
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 401,
    } as Response);
    document.cookie = 'proofchain_csrf=csrf401; path=/';
    render(
      <AuthProvider>
        <StatusProbe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('probe-user')).toHaveTextContent('logged-out'));
    expect(localStorage.getItem('proofchain_cached_identity_v1')).toBeNull();
  });

  it('EvidenceCard shows green Metadata verified chip for clean EXIF photos and amber No camera metadata for stripped photos', () => {
    const cleanEv: EvidenceDTO = {
      _id: 'ev-clean',
      shipmentId: 'ship-1',
      type: 'photo',
      url: '/api/v1/evidence/ev-clean/file',
      sha256: 'b'.repeat(64),
      severity: 'info',
      suspiciousFlags: [],
      exif: { takenAt: '2026-12-13T10:00:00.000Z', tzKnown: true, device: 'ProofCam Dock-1' },
      filename: 'dock-exif.jpg',
      mimeType: 'image/jpeg',
    };
    const { rerender } = render(<EvidenceCard evidence={cleanEv} />);
    expect(screen.getByText('Metadata verified')).toBeInTheDocument();
    expect(screen.queryByText('No camera metadata')).toBeNull();

    const noExifEv: EvidenceDTO = {
      ...cleanEv,
      _id: 'ev-noexif',
      severity: 'warning',
      suspiciousFlags: [{ code: 'MISSING_EXIF', message: 'No EXIF', severity: 'warning' }],
      exif: undefined,
      filename: 'dock-noexif.jpg',
    };
    rerender(<EvidenceCard evidence={noExifEv} />);
    expect(screen.getByText('No camera metadata')).toBeInTheDocument();
    expect(screen.queryByText('Metadata verified')).toBeNull();
  });

  it('real 401 on /auth/refresh preserves localStorage draft and IndexedDB blobs so signing back in restores them', async () => {
    const draft = createEmptyDraft('po-401');
    draft.step = 4;
    draft.deliveryNo = 'BOL-401-KEEP';
    saveWizardDraft('org1', 'u1', draft);
    await saveBlobToIndexedDb(
      'org1',
      'u1',
      'blob-401',
      new Blob(['photo'], { type: 'image/jpeg' }),
    );

    localStorage.setItem(
      'proofchain_cached_identity_v1',
      JSON.stringify({
        id: 'u1',
        name: 'Carlos',
        email: 'warehouse@proofchain.demo',
        role: 'Warehouse',
        orgId: 'org1',
        currency: 'INR',
        blindReceiving: false,
        warehouseCanSeePrices: false,
      }),
    );

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 401,
    } as Response);
    document.cookie = 'proofchain_csrf=csrf401; path=/';

    function Probe() {
      const { user, isLoading } = useAuth();
      if (isLoading) return <span>loading</span>;
      return <span data-testid="state">{user ? user.email : 'login-required'}</span>;
    }

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('login-required'));
    expect(loadWizardDraft('org1', 'u1')?.deliveryNo).toBe('BOL-401-KEEP');
    expect(await getBlobFromIndexedDb('org1', 'u1', 'blob-401')).toBeInstanceOf(Blob);
  });

  it('reconnect refresh overwrites any stale cached offline role with the server-verified role', async () => {
    localStorage.setItem(
      'proofchain_cached_identity_v1',
      JSON.stringify({
        id: 'u1',
        name: 'Carlos',
        email: 'warehouse@proofchain.demo',
        role: 'Admin', // tampered/stale offline cache
        orgId: 'org1',
        currency: 'INR',
        blindReceiving: false,
        warehouseCanSeePrices: false,
      }),
    );
    document.cookie = 'proofchain_csrf=csrf123; path=/';

    // First mount: offline -> falls back to cached identity; online refresh -> server returns true Warehouse role
    vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            token: 'fresh-jwt',
            user: {
              id: 'u1',
              name: 'Carlos',
              email: 'warehouse@proofchain.demo',
              role: 'Warehouse',
              orgId: 'org1',
              currency: 'INR',
              blindReceiving: false,
              warehouseCanSeePrices: false,
              requireDriverSignatureOrReason: true,
            },
          },
        }),
      } as Response);

    function RoleProbe() {
      const { user, isLoading, refreshAccessToken } = useAuth();
      if (isLoading) return <span>loading</span>;
      return (
        <div>
          <span data-testid="role">{user?.role}</span>
          <button type="button" onClick={() => void refreshAccessToken()}>
            Reconnect
          </button>
        </div>
      );
    }

    render(
      <AuthProvider>
        <RoleProbe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('role')).toHaveTextContent('Admin'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    });
    await waitFor(() => expect(screen.getByTestId('role')).toHaveTextContent('Warehouse'));
  });

  it('expires drafts and IndexedDB blobs belonging to another user after 7 days while keeping current user draft', async () => {
    const staleDate = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const freshDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();

    localStorage.setItem(
      'proofchain_receive_wizard_draft_v3_org1_olduser',
      JSON.stringify({ ...createEmptyDraft('po-old'), updatedAt: staleDate }),
    );
    await saveBlobToIndexedDb(
      'org1',
      'olduser',
      'stale-blob',
      new Blob(['old'], { type: 'image/jpeg' }),
    );

    localStorage.setItem(
      'proofchain_receive_wizard_draft_v3_org1_recentuser',
      JSON.stringify({ ...createEmptyDraft('po-recent'), updatedAt: freshDate }),
    );

    localStorage.setItem(
      'proofchain_receive_wizard_draft_v3_org1_activeuser',
      JSON.stringify({ ...createEmptyDraft('po-mine'), updatedAt: staleDate }),
    );

    const removed = await cleanupExpiredOtherUserDrafts('org1', 'activeuser');
    expect(removed).toBe(1);
    expect(loadWizardDraft('org1', 'olduser')).toBeNull();
    expect(await getBlobFromIndexedDb('org1', 'olduser', 'stale-blob')).toBeUndefined();
    expect(loadWizardDraft('org1', 'recentuser')?.poId).toBe('po-recent');
    expect(loadWizardDraft('org1', 'activeuser')?.poId).toBe('po-mine');
  });

  it('parseMajorCurrencyToMinorUnits converts "1,13,280" into 11328000 integer minor units with zero float drift', () => {
    expect(parseMajorCurrencyToMinorUnits('1,13,280')).toBe(11328000);
    expect(parseMajorCurrencyToMinorUnits('₹1,13,280.50')).toBe(11328050);
    expect(parseMajorCurrencyToMinorUnits('0')).toBe(0);
  });

  it('AuthImage renders document FileText icon for non-image MIME types (PDF and JSON)', () => {
    const { rerender } = render(
      <AuthImage src="/api/v1/evidence/doc-1/file" alt="Invoice PDF" mimeType="application/pdf" />,
    );
    expect(screen.getByLabelText('Invoice PDF')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();

    rerender(
      <AuthImage
        src="/api/v1/evidence/sig-ref/file"
        alt="Driver signature status"
        mimeType="application/json"
      />,
    );
    expect(screen.getByLabelText('Driver signature status')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('persists lowPhotoReason inside localStorage wizard draft for minDeliveryPhotos enforcement', () => {
    const draft = {
      ...createEmptyDraft('po-low-photo'),
      lowPhotoReason: 'Camera unavailable at loading bay 3',
    };
    saveWizardDraft('org1', 'u1', draft);
    const reloaded = loadWizardDraft('org1', 'u1');
    expect(reloaded?.lowPhotoReason).toBe('Camera unavailable at loading bay 3');
  });

  it('H.1 #5c: MAX_CLIENT_EVIDENCE_BYTES matches the unified 25 MB upload ceiling', () => {
    expect(MAX_CLIENT_EVIDENCE_BYTES).toBe(25 * 1024 * 1024);
  });
});
