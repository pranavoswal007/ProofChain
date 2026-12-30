import { CheckCircle2, ShieldAlert, X } from 'lucide-react';
import { useState } from 'react';
import type { DisputeDTO } from '@/api/client';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { computeClientTaxBreakdown } from '@/lib/sla';
import { formatCurrency, formatMajorInputEnIn, parseMajorCurrencyToMinorUnits } from '@/lib/utils';

type ResolutionChoice = 'credit_note' | 'replacement' | 'refund' | 'rejected';
type FaultPartyChoice = 'supplier' | 'carrier' | 'internal' | 'none';

export function ResolutionDialog({
  open,
  mode,
  dispute,
  poTotalValue,
  heldAmount,
  currency,
  userRole,
  conflictMessage,
  isSubmitting,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: 'propose' | 'resolve';
  dispute: DisputeDTO;
  poTotalValue?: number;
  heldAmount?: number;
  currency: string;
  userRole: string;
  conflictMessage?: string | null;
  isSubmitting: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    mode: 'propose' | 'resolve';
    type: ResolutionChoice;
    faultParty: FaultPartyChoice;
    taxRateBps: number;
    amount: number;
    replacementQty?: number;
    promisedDate?: string;
    supplierAgreed: boolean;
    managerAttested?: boolean;
    managerAttestationReason?: string;
    overrideReason?: string;
    notes?: string;
    expectedVersion: number;
  }) => Promise<void>;
}) {
  const initialTaxBps = dispute.proposedResolution?.taxRateBps ?? 1800;
  const initialBreakdown = computeClientTaxBreakdown(dispute.discrepancies ?? [], initialTaxBps);

  const [type, setType] = useState<ResolutionChoice>(
    (dispute.proposedResolution?.type as ResolutionChoice | undefined) ?? 'credit_note',
  );
  const [faultParty, setFaultParty] = useState<FaultPartyChoice>(
    type === 'rejected' ? 'none' : 'supplier',
  );
  const [taxRateBps, setTaxRateBps] = useState<number>(initialTaxBps);
  const [customAmountRupees, setCustomAmountRupees] = useState<string>(() =>
    formatMajorInputEnIn(initialBreakdown.totalInclTax || dispute.financialImpact || 0, currency),
  );
  const [replacementQty, setReplacementQty] = useState<string>(
    String(
      dispute.proposedResolution?.replacementQty ??
        dispute.discrepancies?.reduce((sum, d) => sum + (d.discrepancyQty ?? 0), 0) ??
        1,
    ),
  );
  const [promisedDate, setPromisedDate] = useState<string>(
    new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
  );
  const [managerAttested, setManagerAttested] = useState<boolean>(false);
  const [managerAttestationReason, setManagerAttestationReason] = useState<string>('');
  const [overrideReason, setOverrideReason] = useState<string>('');
  const [notes, setNotes] = useState<string>('');

  if (!open) return null;

  const ledgerSupplierAgreed = Boolean(dispute.supplierAcceptedInLedger);

  const taxInfo = computeClientTaxBreakdown(dispute.discrepancies ?? [], taxRateBps);
  const maxAllowedInclTax =
    taxInfo.totalInclTax > 0
      ? taxInfo.totalInclTax
      : dispute.financialImpactInclTax && dispute.financialImpactInclTax > 0
        ? dispute.financialImpactInclTax
        : dispute.financialImpact;

  const parsedAmountMinor =
    type === 'rejected' ? 0 : parseMajorCurrencyToMinorUnits(customAmountRupees);

  const exceedsCap = parsedAmountMinor > maxAllowedInclTax;
  const isAdmin = userRole === 'Admin';
  const managerCapBlocked = exceedsCap && !isAdmin;
  const adminMissingOverride = exceedsCap && isAdmin && overrideReason.trim().length < 5;
  const missingAttestReason =
    mode === 'resolve' && managerAttested && managerAttestationReason.trim().length < 5;

  const effectiveHold = heldAmount ?? maxAllowedInclTax;
  const payableBalance = Math.max(0, (poTotalValue ?? 0) - effectiveHold);

  const handleTaxChange = (nextBps: number) => {
    setTaxRateBps(nextBps);
    const next = computeClientTaxBreakdown(dispute.discrepancies ?? [], nextBps);
    if (type !== 'rejected') {
      setCustomAmountRupees(formatMajorInputEnIn(next.totalInclTax, currency));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (managerCapBlocked || adminMissingOverride || missingAttestReason) return;

    await onSubmit({
      mode,
      type,
      faultParty,
      taxRateBps,
      amount: parsedAmountMinor,
      ...(type === 'replacement'
        ? {
            replacementQty: Math.max(1, Number.parseInt(replacementQty || '1', 10) || 1),
            promisedDate: new Date(`${promisedDate}T00:00:00.000Z`).toISOString(),
          }
        : {}),
      supplierAgreed: ledgerSupplierAgreed,
      ...(mode === 'resolve' && managerAttested
        ? {
            managerAttested: true,
            managerAttestationReason: managerAttestationReason.trim(),
          }
        : {}),
      ...(exceedsCap && isAdmin ? { overrideReason: overrideReason.trim() } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      expectedVersion: dispute.version ?? 0,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'propose' ? 'Propose resolution' : 'Resolve dispute'}
    >
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
              {mode === 'propose' ? 'Propose Resolution' : 'Finalize Dispute Resolution'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Integer minor-unit GST & payment hold reconciliation
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {conflictMessage && (
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200"
              >
                {conflictMessage}
              </div>
            )}

            <div>
              <label
                htmlFor="resolution-type"
                className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Resolution Type
              </label>
              <select
                id="resolution-type"
                value={type}
                onChange={(e) => {
                  const next = e.target.value as ResolutionChoice;
                  setType(next);
                  if (next === 'rejected') {
                    setFaultParty('none');
                    setCustomAmountRupees('0');
                  } else {
                    if (faultParty === 'none') setFaultParty('supplier');
                    setCustomAmountRupees(String(taxInfo.totalInclTax / 100));
                  }
                }}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="credit_note">Credit Note</option>
                <option value="replacement">Replacement Units</option>
                <option value="refund">Refund</option>
                <option value="rejected">Reject Claim</option>
              </select>
            </div>

            {mode === 'resolve' && (
              <div>
                <label
                  htmlFor="resolution-fault-party"
                  className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Fault Attribution (required for vendor scorecard)
                </label>
                <select
                  id="resolution-fault-party"
                  value={faultParty}
                  onChange={(e) => setFaultParty(e.target.value as FaultPartyChoice)}
                  className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="supplier">Supplier</option>
                  <option value="carrier">Carrier / Transit</option>
                  <option value="internal">Internal / Warehouse</option>
                  <option value="none">None (Claim Rejected)</option>
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor="resolution-gst"
                className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                GST Rate (basis points / %)
              </label>
              <select
                id="resolution-gst"
                value={taxRateBps}
                onChange={(e) => handleTaxChange(Number(e.target.value))}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value={0}>0% (0 bps)</option>
                <option value={500}>5% (500 bps)</option>
                <option value={1200}>12% (1200 bps)</option>
                <option value={1800}>18% (1800 bps)</option>
                <option value={2800}>28% (2800 bps)</option>
              </select>
            </div>

            {/* Integer GST & Payment Hold Breakdown */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex justify-between py-1">
                <span className="text-slate-600 dark:text-slate-400">Disputed ex-tax</span>
                <span className="font-medium tabular-nums">
                  {formatCurrency(taxInfo.totalExTax, currency)}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-slate-600 dark:text-slate-400">
                  GST ({(taxRateBps / 100).toFixed(0)}%, half-up per line)
                </span>
                <span className="font-medium tabular-nums">
                  {formatCurrency(taxInfo.taxTotal, currency)}
                </span>
              </div>
              <div className="mt-1 flex justify-between border-t border-slate-200 pt-2 font-semibold text-slate-900 dark:border-slate-800 dark:text-slate-100">
                <span>Disputed incl. tax</span>
                <span className="tabular-nums">
                  {formatCurrency(taxInfo.totalInclTax, currency)}
                </span>
              </div>
              {poTotalValue !== undefined && (
                <div className="mt-2 grid grid-cols-2 gap-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                  <div>
                    <span className="block text-[11px] text-slate-500">Held on PO</span>
                    <span className="font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                      {formatCurrency(effectiveHold, currency)}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="block text-[11px] text-slate-500">
                      Payable invoice balance
                    </span>
                    <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                      {formatCurrency(payableBalance, currency)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {type !== 'rejected' && (
              <div>
                <label
                  htmlFor="resolution-amount"
                  className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Settlement Amount ({currency})
                </label>
                <Input
                  id="resolution-amount"
                  type="text"
                  inputMode="decimal"
                  value={customAmountRupees}
                  onChange={(e) => setCustomAmountRupees(e.target.value)}
                />
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  Normalized:{' '}
                  <span className="font-semibold tabular-nums">
                    {formatCurrency(parsedAmountMinor, currency)}
                  </span>
                </p>
                {managerCapBlocked && (
                  <p
                    role="alert"
                    className="mt-1.5 text-xs font-medium text-rose-600 dark:text-rose-400"
                  >
                    Amount exceeds disputed value incl. tax (
                    {formatCurrency(maxAllowedInclTax, currency)}
                    ). Managers cannot exceed this cap; an Admin override reason is required.
                  </p>
                )}
              </div>
            )}

            {exceedsCap && isAdmin && (
              <div>
                <label
                  htmlFor="admin-override-reason"
                  className="mb-1.5 block text-xs font-medium text-amber-800 dark:text-amber-300"
                >
                  Admin Override Reason (required when exceeding disputed value)
                </label>
                <Input
                  id="admin-override-reason"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="e.g., Freight penalty approved by Finance VP"
                />
                {adminMissingOverride && (
                  <p className="mt-1 text-xs text-rose-600">
                    Enter at least 5 characters explaining the cap override.
                  </p>
                )}
              </div>
            )}

            {type === 'replacement' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="replacement-qty"
                    className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Replacement Qty
                  </label>
                  <Input
                    id="replacement-qty"
                    type="number"
                    min={1}
                    value={replacementQty}
                    onChange={(e) => setReplacementQty(e.target.value)}
                  />
                </div>
                <div>
                  <label
                    htmlFor="promised-date"
                    className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Promised Date
                  </label>
                  <Input
                    id="promised-date"
                    type="date"
                    value={promisedDate}
                    onChange={(e) => setPromisedDate(e.target.value)}
                  />
                </div>
              </div>
            )}

            {mode === 'resolve' && (
              <div className="space-y-3">
                <div
                  className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-xs ${
                    ledgerSupplierAgreed
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-200'
                      : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200'
                  }`}
                >
                  {ledgerSupplierAgreed ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-300" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-600 dark:text-slate-300" />
                  )}
                  <div>
                    <p className="font-medium">
                      {ledgerSupplierAgreed
                        ? 'Supplier agreement verified in immutable ledger'
                        : 'No supplier portal acceptance in ledger'}
                    </p>
                    <p className="text-[11px] opacity-90">
                      Derived automatically from SUPPLIER_RESOLUTION_ACCEPTED /
                      SUPPLIER_LIABILITY_ACCEPTED events.
                    </p>
                  </div>
                </div>

                <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={managerAttested}
                    onChange={(e) => setManagerAttested(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                  />
                  Manager attestation: supplier agreed offline (email / call / signed credit note)
                </label>

                {managerAttested && (
                  <div>
                    <label
                      htmlFor="manager-attestation-reason"
                      className="mb-1.5 block text-xs font-medium text-amber-900 dark:text-amber-200"
                    >
                      Manager Attestation Reason (required, logged to ledger)
                    </label>
                    <Input
                      id="manager-attestation-reason"
                      value={managerAttestationReason}
                      onChange={(e) => setManagerAttestationReason(e.target.value)}
                      placeholder="e.g., Signed vendor credit note CN-884 received via email"
                    />
                    {missingAttestReason && (
                      <p className="mt-1 text-xs font-medium text-rose-700 dark:text-rose-300">
                        Enter at least 5 characters documenting the offline agreement.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            <div>
              <label
                htmlFor="resolution-notes"
                className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Closing / Proposal Note
              </label>
              <textarea
                id="resolution-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Document credit note reference or rationale…"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-400"
              />
            </div>

            {error && (
              <p className="text-xs font-medium text-rose-700 dark:text-rose-300">{error}</p>
            )}
          </div>

          <div className="flex shrink-0 justify-end gap-2 border-t border-slate-200 bg-slate-50/90 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900/95">
            <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                isSubmitting || managerCapBlocked || adminMissingOverride || missingAttestReason
              }
            >
              {isSubmitting
                ? 'Saving…'
                : mode === 'propose'
                  ? 'Send Proposal'
                  : 'Confirm Resolution'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
