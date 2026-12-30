import {
  Anchor,
  ArrowRight,
  Camera,
  CheckCircle2,
  FileCheck2,
  Lock,
  Moon,
  PackageCheck,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useTheme } from '@/context/ThemeContext';

const HeroChain3D = lazy(() => import('@/components/three/HeroChain3D'));

const SAMPLE_TIMELINE = [
  {
    seq: '#0',
    actor: 'Procurement Manager',
    action: 'PO-2026-1007 created · 500 units @ ₹2,000.00',
    hash: '9e4a12c8...71b0',
    tone: 'neutral',
  },
  {
    seq: '#1',
    actor: 'Receiving Dock Team',
    action: '3 dock photos attached · EXIF +05:30 IST & SHA-256 recorded',
    hash: '3f88d104...a92c',
    tone: 'matched',
  },
  {
    seq: '#2',
    actor: 'Reconciliation Engine',
    action: '460 good / 500 ordered · Shortage 40 units (₹80,000.00 impact)',
    hash: 'c71d990b...48e1',
    tone: 'discrepancy',
  },
  {
    seq: '#3',
    actor: 'Payment Hold Control',
    action: '₹94,400.00 incl. GST held · Remaining invoice stays payable',
    hash: '5b10fe31...62d9',
    tone: 'partial',
  },
  {
    seq: '#4',
    actor: 'RFC 3161 External Anchor',
    action: 'Per-org Merkle root signed (Ed25519) & timestamped at genTime',
    hash: 'a209bc77...1f05',
    tone: 'matched',
  },
] as const;

export function LandingPage() {
  const { user, isLoading } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mount3D, setMount3D] = useState(false);

  // Defer WebGL initialization well after initial paint/idle (or immediately on first interaction)
  // so initial JS, FCP/LCP, and main-thread budget stay clean on throttled mobile connections.
  useEffect(() => {
    let activated = false;
    let idleId: number | undefined;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const activate = () => {
      if (activated) return;
      activated = true;
      setMount3D(true);
    };
    const timer = setTimeout(() => {
      if (typeof w.requestIdleCallback === 'function') {
        idleId = w.requestIdleCallback(activate, { timeout: 1500 });
      } else {
        activate();
      }
    }, 2500);

    window.addEventListener('pointermove', activate, { once: true, passive: true });
    window.addEventListener('touchstart', activate, { once: true, passive: true });
    window.addEventListener('scroll', activate, { once: true, passive: true });

    return () => {
      clearTimeout(timer);
      if (idleId !== undefined) w.cancelIdleCallback?.(idleId);
      window.removeEventListener('pointermove', activate);
      window.removeEventListener('touchstart', activate);
      window.removeEventListener('scroll', activate);
    };
  }, []);

  if (!isLoading && user) {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur dark:border-slate-800/80 dark:bg-slate-950/90">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <span className="text-base font-semibold tracking-tight">ProofChain</span>
          </Link>

          <nav className="flex items-center gap-2 sm:gap-3" aria-label="Landing actions">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <Link
              to="/login"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              Sign in
            </Link>
            <Link
              to="/register"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700"
            >
              Create Workspace
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-[1200px] space-y-20 px-4 py-12 sm:px-6 sm:py-16">
        {/* Hero */}
        <section className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-6">
            <p className="inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200">
              <Anchor className="h-3.5 w-3.5" aria-hidden="true" />
              Cryptographic Delivery Verification & Dispute Ledger
            </p>
            <h1 className="text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50 sm:text-5xl sm:leading-[1.1]">
              Know exactly what arrived at the dock — with proof nobody can alter.
            </h1>
            <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300">
              You ordered <span className="font-semibold tabular-nums">500</span> units.{' '}
              <span className="font-semibold tabular-nums">460</span> arrived. ProofChain turns
              mobile warehouse counts, raw EXIF photo digests, driver signatures, and supplier
              responses into an immutable, externally anchored audit trail.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link
                to="/login"
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                Open Demo Console
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <a
                href="#trust-model"
                className="inline-flex min-h-[48px] items-center rounded-xl border border-slate-300 bg-white px-5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
              >
                How verification works
              </a>
            </div>
          </div>

          <div className="lg:col-span-6">
            {mount3D ? (
              <Suspense
                fallback={
                  <div
                    aria-hidden="true"
                    className="h-[280px] w-full rounded-2xl border border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-slate-900 sm:h-[340px]"
                  />
                }
              >
                <HeroChain3D />
              </Suspense>
            ) : (
              <div
                aria-hidden="true"
                className="h-[280px] w-full rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-100 to-indigo-50/50 dark:border-slate-800 dark:from-slate-900 dark:to-indigo-950/30 sm:h-[340px]"
              />
            )}
          </div>
        </section>

        {/* Problem Comparison: 500 vs 460 */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900 sm:p-8">
          <div className="grid grid-cols-1 gap-8 md:grid-cols-2">
            <div className="space-y-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                The Unverified Gap
              </span>
              <h2 className="text-2xl font-semibold tracking-tight">
                500 ordered. 460 delivered. Weeks lost arguing over paper slips.
              </h2>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                Without structured receiving records, disputes stall finance approvals, WhatsApp
                photos lose original EXIF timestamps, and vendors question who signed off at the
                gate.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-xs text-slate-600 dark:text-slate-400">Ordered</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">500</p>
                <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                  Purchase Order baseline
                </p>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900 dark:bg-amber-950/30">
                <p className="text-xs text-amber-800 dark:text-amber-300">Good Counted</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums text-amber-900 dark:text-amber-200">
                  460
                </p>
                <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                  Driver + dock signed
                </p>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 dark:border-rose-900 dark:bg-rose-950/30">
                <p className="text-xs text-rose-800 dark:text-rose-300">Held in Dispute</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums text-rose-900 dark:text-rose-200">
                  40 units
                </p>
                <p className="mt-1 text-[11px] text-rose-700 dark:text-rose-300">
                  Remaining balance stays payable
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works (3 Steps) */}
        <section className="space-y-6">
          <div className="space-y-2">
            <h2 className="text-2xl font-semibold tracking-tight">How ProofChain works</h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              End-to-end evidentiary custody from warehouse gate to finance settlement.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {[
              {
                step: 'Step 1',
                title: 'Count & sign at the dock',
                body: 'Mobile-first receiving with optional blind counts, raw byte SHA-256 hashing before upload, EXIF time checks, and driver count-attested PNG signatures.',
                icon: PackageCheck,
              },
              {
                step: 'Step 2',
                title: 'Reconcile & settle fairly',
                body: 'Partial deliveries accumulate cleanly until final receipt. Discrepancies isolate payment holds to disputed value + GST and open a scoped supplier portal link.',
                icon: Scale,
              },
              {
                step: 'Step 3',
                title: 'Anchor & export third-party packs',
                body: 'Every change appends to an HMAC-keyed PO ledger anchored daily via per-org Merkle roots, Ed25519 signatures, and RFC 3161 timestamps.',
                icon: FileCheck2,
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="pc-card-hover rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                    {item.step}
                  </p>
                  <h3 className="mt-1 text-base font-semibold">{item.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    {item.body}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Feature Grid */}
        <section className="space-y-6">
          <h2 className="text-2xl font-semibold tracking-tight">Built for zero ambiguity</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                icon: Camera,
                title: 'Reuse & EXIF Tamper Checks',
                desc: 'Raw buffers are hashed before upload to flag reused hashes across shipments, future timestamps, and pre-PO captures.',
              },
              {
                icon: Lock,
                title: 'API-Enforced Blind Receiving',
                desc: 'Ordered quantities, prices, ratios, and dispute totals are stripped server-side for Warehouse users in blind mode.',
              },
              {
                icon: ShieldCheck,
                title: 'Integer Minor-Unit GST Math',
                desc: 'Currency amounts are stored as exact minor units (paise/cents) with per-line half-up rounding and en-IN formatting.',
              },
              {
                icon: Anchor,
                title: 'RFC 3161 External Anchoring',
                desc: 'Daily and manual Merkle roots link across epochs with Ed25519 keys published at /.well-known/proofchain-anchor-key.',
              },
              {
                icon: FileCheck2,
                title: 'Shareable Evidence Packs',
                desc: 'Async PDF + manifest generation redacts internal notes, GPS, and employee PII while embedding QR public verification.',
              },
              {
                icon: Scale,
                title: 'Shrinkage-Adjusted Scorecards',
                desc: 'Bayesian supplier scorecards isolate carrier vs supplier fault and ignore rejected claims to stay strictly fair.',
              },
            ].map((f) => {
              const Icon = f.icon;
              return (
                <div
                  key={f.title}
                  className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <Icon
                    className="h-5 w-5 text-indigo-600 dark:text-indigo-400"
                    aria-hidden="true"
                  />
                  <h3 className="mt-3 text-sm font-semibold">{f.title}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {f.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Static Evidence Timeline Preview */}
        <section className="space-y-4">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">Evidence timeline preview</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Illustrative sample walkthrough (static demo data; not live production metrics).
              </p>
            </div>
            <span className="inline-flex w-fit rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              Sample Static Preview
            </span>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <ol className="space-y-3">
              {SAMPLE_TIMELINE.map((ev) => (
                <li
                  key={ev.seq}
                  className="flex flex-col gap-1 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <span className="font-mono text-indigo-700 dark:text-indigo-300">
                        {ev.seq}
                      </span>
                      <span>{ev.actor}</span>
                    </div>
                    <p className="text-sm text-slate-800 dark:text-slate-200">{ev.action}</p>
                  </div>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                    hmac:{ev.hash}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Honest Trust Model Section */}
        <section
          id="trust-model"
          className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900 sm:p-8"
        >
          <h2 className="text-2xl font-semibold tracking-tight">
            What ProofChain proves — and what it doesn&apos;t
          </h2>
          <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-5 dark:border-emerald-900 dark:bg-emerald-950/20">
              <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Cryptographically Guaranteed
              </div>
              <ul className="space-y-2 text-xs leading-relaxed text-emerald-950 dark:text-emerald-100">
                <li>
                  • Raw uploads cannot be silently swapped later without breaking file SHA-256
                  digests and Merkle proofs.
                </li>
                <li>
                  • Any unauthorized edit, deletion, or tail truncation in MongoDB breaks the keyed
                  HMAC ledger check and triggers integrity gating.
                </li>
                <li>
                  • Confirmed external anchors prove PO heads existed at or before the RFC 3161 TSA{' '}
                  <span className="font-mono">genTime</span>, verifiable offline via{' '}
                  <span className="font-mono">npm run verify:pack</span> with zero server secrets.
                </li>
              </ul>
            </div>

            <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/50 p-5 dark:border-amber-900 dark:bg-amber-950/20">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                Explicit Threat Boundary
              </div>
              <ul className="space-y-2 text-xs leading-relaxed text-amber-950 dark:text-amber-100">
                <li>
                  • A party holding BOTH direct database write privileges AND the private server{' '}
                  <span className="font-mono">LEDGER_SECRET</span> could rewrite events added after
                  the last external anchor.
                </li>
                <li>
                  • Third parties cannot recompute internal HMACs directly because the secret key is
                  private; external auditors rely on Ed25519 anchor signatures, TSA receipts, and
                  evidence SHA-256 digests.
                </li>
                <li>
                  • EXIF metadata from cameras is advisory context — ProofChain flags anomalies
                  without claiming hardware-enforced sensor attestation.
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="flex flex-col items-center justify-between gap-4 rounded-2xl border border-indigo-200 bg-indigo-50/70 p-6 text-center sm:flex-row sm:p-8 sm:text-left dark:border-indigo-900 dark:bg-indigo-950/30">
          <div>
            <h2 className="text-xl font-semibold">Ready to verify your next delivery?</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Sign in with the seeded demo roles or create a fresh workspace in seconds.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              to="/login"
              className="inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Launch Demo
            </Link>
            <Link
              to="/register"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 bg-white px-5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              Create Workspace
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
