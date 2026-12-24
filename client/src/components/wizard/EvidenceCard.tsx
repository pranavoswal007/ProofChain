import { Check, CheckCircle2, ChevronDown, Copy, ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { EvidenceDTO } from '@/api/client';
import { AuthImage } from '@/components/ui/AuthImage';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

export function EvidenceCard({
  evidence,
  onVoidDraft,
  isVoiding,
}: {
  evidence: EvidenceDTO;
  onVoidDraft?: (evidenceId: string, reason: string) => Promise<void>;
  isVoiding?: boolean;
}) {
  const [confirmingVoid, setConfirmingVoid] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState('');
  const [copiedSha, setCopiedSha] = useState(false);

  const hasMissingExif = evidence.suspiciousFlags.some((f) => f.code === 'MISSING_EXIF');
  const isCleanVerifiedPhoto =
    evidence.type === 'photo' && !hasMissingExif && Boolean(evidence.exif?.takenAt);
  const otherFlags = evidence.suspiciousFlags.filter((f) => f.code !== 'MISSING_EXIF');

  const handleCopySha = () => {
    void navigator.clipboard?.writeText(evidence.sha256);
    setCopiedSha(true);
    setTimeout(() => setCopiedSha(false), 1800);
  };

  const handleConfirmVoid = async () => {
    const trimmed = voidReason.trim();
    if (trimmed.length < 3) {
      setVoidError('Enter a brief reason (at least 3 characters).');
      return;
    }
    setVoidError('');
    await onVoidDraft?.(evidence._id, trimmed);
    setConfirmingVoid(false);
    setVoidReason('');
  };

  return (
    <div className="space-y-2.5 rounded-2xl border border-slate-200/90 p-3 dark:border-slate-800">
      <div className="flex items-start gap-3">
        <AuthImage
          src={evidence.previewUrl ?? evidence.url}
          alt={evidence.filename}
          mimeType={evidence.previewUrl ? 'image/jpeg' : evidence.mimeType}
          className="h-16 w-16 shrink-0"
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="break-all text-xs font-semibold text-slate-900 dark:text-slate-100">
              {evidence.filename}
            </span>
          </div>

          {/* Wrapping semantic chip row (no truncation) */}
          <div className="flex flex-wrap gap-1.5">
            {isCleanVerifiedPhoto && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                Metadata verified
              </span>
            )}
            {evidence.type === 'photo' && hasMissingExif && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                <ShieldAlert className="h-3 w-3 shrink-0" />
                No camera metadata
              </span>
            )}
            {otherFlags.map((flag) => (
              <span
                key={flag.code}
                title={flag.message}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  flag.severity === 'critical'
                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                }`}
              >
                <ShieldAlert className="h-3 w-3 shrink-0" />
                {flag.code}
              </span>
            ))}
          </div>

          {evidence.signatureRefused && evidence.refusalReason && (
            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
              Driver {evidence.signatureStatus === 'absent' ? 'absent' : 'refused'}:{' '}
              {evidence.refusalReason}
            </p>
          )}
          {evidence.dedupeNotice && (
            <p className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
              {evidence.dedupeNotice}
            </p>
          )}

          {/* Hash and EXIF tucked under collapsible Details with copy */}
          <details className="group rounded-xl border border-slate-200/80 bg-slate-50/70 px-2.5 py-1.5 text-[11px] dark:border-slate-800 dark:bg-slate-950/50">
            <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-slate-600 dark:text-slate-300">
              <span>Details</span>
              <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-2 space-y-1.5 text-slate-600 dark:text-slate-400">
              <div className="flex items-start justify-between gap-2">
                <p className="break-all font-mono">SHA-256: {evidence.sha256}</p>
                <button
                  type="button"
                  onClick={handleCopySha}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2 py-0.5 font-sans text-[10px] font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                >
                  {copiedSha ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedSha ? 'Copied' : 'Copy'}
                </button>
              </div>
              {evidence.exif?.takenAt ? (
                <p>
                  Captured: {new Date(evidence.exif.takenAt).toLocaleString()} (
                  {evidence.exif.tzKnown ? 'TZ verified' : 'TZ unknown'})
                  {evidence.exif.device ? ` · ${evidence.exif.device}` : ''}
                </p>
              ) : (
                <p>EXIF capture metadata: None present in file</p>
              )}
              {evidence.countAttestationHash && (
                <p className="break-all font-mono">Count hash: {evidence.countAttestationHash}</p>
              )}
            </div>
          </details>
        </div>
      </div>

      {onVoidDraft && !evidence.voidedAt && (
        <div className="border-t border-slate-100 pt-2 dark:border-slate-800">
          {!confirmingVoid ? (
            <button
              type="button"
              onClick={() => setConfirmingVoid(true)}
              className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove from this delivery
            </button>
          ) : (
            <div className="space-y-2">
              <Input
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="Reason for removing (e.g. blurry photo, wrong shipment)…"
                aria-label="Reason for removing draft evidence"
              />
              {voidError && <p className="text-xs text-rose-600">{voidError}</p>}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setConfirmingVoid(false);
                    setVoidError('');
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  disabled={isVoiding}
                  onClick={() => void handleConfirmVoid()}
                >
                  {isVoiding ? 'Voiding…' : 'Confirm Removal'}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
