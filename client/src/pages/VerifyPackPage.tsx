import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, FileSearch, ShieldAlert, ShieldCheck, Upload } from 'lucide-react';
import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { apiClient } from '@/api/client';
import { formatDateTimeOrgAndUtc } from '@/lib/utils';

async function sha256HexFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function VerifyPackPage() {
  const { packId } = useParams();
  const [searchParams] = useSearchParams();
  const queryHash = searchParams.get('hash') ?? undefined;
  const [computedHash, setComputedHash] = useState<string | undefined>(queryHash);
  const [droppedFilename, setDroppedFilename] = useState<string | null>(null);
  const [hashError, setHashError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['public-verify-pack', packId, computedHash],
    queryFn: () => apiClient.verifyPublicPack(packId!, computedHash),
    enabled: Boolean(packId),
  });

  const handleFileCheck = async (file: File | undefined) => {
    if (!file) return;
    setHashError(null);
    try {
      const hex = await sha256HexFile(file);
      setDroppedFilename(file.name);
      setComputedHash(hex);
    } catch {
      setHashError('Unable to compute SHA-256 digest in this browser.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <main className="mx-auto max-w-xl space-y-6">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-600 text-white">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              ProofChain Public Pack Verification
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Zero-PII cryptographic attestation check for Evidence Pack PDFs.
            </p>
          </div>
        </div>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          {query.isLoading ? (
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Checking Evidence Pack attestation…
            </p>
          ) : query.isError || !query.data ? (
            <div role="alert" className="flex items-start gap-3 text-rose-700 dark:text-rose-300">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <p className="font-semibold">Evidence Pack Not Found</p>
                <p className="mt-1 text-xs">
                  No public attestation exists for Pack ID{' '}
                  <span className="font-mono">{packId}</span>.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center gap-2.5 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <h2 className="text-base font-semibold">
                  Server Attestation Recorded at seq #{query.data.attestedValidAtSeq}
                </h2>
              </div>

              <dl className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                <div>
                  <dt className="text-slate-600 dark:text-slate-300">Generated At</dt>
                  <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                    {formatDateTimeOrgAndUtc(query.data.generatedAt).local} (
                    {formatDateTimeOrgAndUtc(query.data.generatedAt).utc})
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-600 dark:text-slate-300">Attested Chain Head Hash</dt>
                  <dd className="mt-0.5 break-all font-mono text-slate-900 dark:text-slate-100">
                    {query.data.attestedHeadHash}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-600 dark:text-slate-300">
                    Ledger Progression Since Generation
                  </dt>
                  <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                    {query.data.chainAdvanced
                      ? `Valid as of seq #${query.data.attestedValidAtSeq}; chain has continued advancing cleanly.`
                      : `Valid as of seq #${query.data.attestedValidAtSeq}; currently at chain head.`}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-600 dark:text-slate-300">External Anchor Status</dt>
                  <dd className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                    {query.data.anchorStatus?.anchored && query.data.anchorStatus.valid
                      ? `Confirmed (epoch #${query.data.anchorStatus.epoch ?? 0} · through seq #${
                          query.data.anchorStatus.anchoredSeq ?? 0
                        }${
                          query.data.anchorStatus.genTime
                            ? ` at ${formatDateTimeOrgAndUtc(query.data.anchorStatus.genTime).utc}`
                            : ''
                        })`
                      : query.data.anchorStatus?.status === 'pending'
                        ? 'Pending external TSA timestamp confirmation'
                        : 'Unanchored (awaiting external Merkle anchor batch)'}
                  </dd>
                </div>
              </dl>

              {query.data.packHashMatch !== null && (
                <div
                  role="status"
                  aria-live="polite"
                  className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs font-medium ${
                    query.data.packHashMatch
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                      : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
                  }`}
                >
                  {query.data.packHashMatch ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  )}
                  <div>
                    <p>
                      {query.data.packHashMatch
                        ? 'Exact PDF SHA-256 Match Verified'
                        : 'SHA-256 Mismatch — PDF differs from generated record'}
                    </p>
                    {computedHash && (
                      <p className="mt-1 break-all font-mono text-[11px] opacity-90">
                        Checked: {computedHash}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Browser-side local SHA-256 file verifier (never uploads PDF) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <FileSearch className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            Verify Downloaded PDF Locally
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
            Select or drop your ProofChain PDF below. Your browser computes SHA-256 locally in
            memory and compares only the digest — your document is never uploaded.
          </p>

          <label
            htmlFor="verify-pdf-drop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void handleFileCheck(e.dataTransfer.files?.[0]);
            }}
            className="mt-4 flex min-h-[110px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:bg-slate-800/40"
          >
            <Upload className="h-5 w-5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
            <span className="mt-2 text-xs font-medium text-slate-800 dark:text-slate-200">
              {droppedFilename
                ? `Checked: ${droppedFilename}`
                : 'Choose or drop ProofChain Evidence Pack PDF'}
            </span>
            <input
              id="verify-pdf-drop"
              type="file"
              accept="application/pdf"
              className="sr-only"
              onChange={(e) => void handleFileCheck(e.target.files?.[0])}
            />
          </label>

          {hashError && (
            <p className="mt-2 text-xs font-medium text-rose-700 dark:text-rose-300">{hashError}</p>
          )}
        </section>
      </main>
    </div>
  );
}
