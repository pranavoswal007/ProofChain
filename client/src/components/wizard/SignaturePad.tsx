import { Check, ChevronDown, Copy, Eraser, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

const MIN_STROKE_POINTS = 5;
const MIN_STROKE_DISTANCE_PX = 24;

export function SignaturePad({
  label,
  attestationSummary,
  attestationHash,
  signatureHash,
  signerName,
  onSignerNameChange,
  initialDataUrl,
  isUploaded,
  isUploading,
  isStale,
  onSaveSignature,
}: {
  label: string;
  attestationSummary?: string;
  attestationHash?: string;
  signatureHash?: string;
  signerName: string;
  onSignerNameChange: (name: string) => void;
  initialDataUrl: string | null;
  isUploaded: boolean;
  isUploading: boolean;
  isStale?: boolean;
  onSaveSignature: (pngDataUrl: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const strokePointsRef = useRef(0);
  const strokeDistanceRef = useRef(0);

  const [hasStrokes, setHasStrokes] = useState(Boolean(initialDataUrl));
  const [strokeError, setStrokeError] = useState('');
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (initialDataUrl) {
      strokePointsRef.current = MIN_STROKE_POINTS;
      strokeDistanceRef.current = MIN_STROKE_DISTANCE_PX;
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      img.src = initialDataUrl;
    }
  }, [initialDataUrl]);

  const getCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const startStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { x, y } = getCoords(e);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    drawingRef.current = true;
    lastPointRef.current = { x, y };
    strokePointsRef.current += 1;
    setHasStrokes(true);
    setStrokeError('');
  };

  const moveStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { x, y } = getCoords(e);
    const prev = lastPointRef.current;
    if (prev) {
      strokeDistanceRef.current += Math.hypot(x - prev.x, y - prev.y);
    }
    lastPointRef.current = { x, y };
    strokePointsRef.current += 1;
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const endStroke = () => {
    drawingRef.current = false;
    lastPointRef.current = null;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    strokePointsRef.current = 0;
    strokeDistanceRef.current = 0;
    setHasStrokes(false);
    setStrokeError('');
  };

  const handleSave = () => {
    if (!canvasRef.current || !hasStrokes) return;
    if (
      strokePointsRef.current < MIN_STROKE_POINTS ||
      strokeDistanceRef.current < MIN_STROKE_DISTANCE_PX
    ) {
      setStrokeError('Signature stroke is too short — please draw your full signature.');
      return;
    }
    setStrokeError('');
    const pngDataUrl = canvasRef.current.toDataURL('image/png');
    onSaveSignature(pngDataUrl);
  };

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{label}</span>
        {isStale ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            <ShieldAlert className="h-3.5 w-3.5" />
            Re-sign required
          </span>
        ) : isUploaded ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
            <Check className="h-3.5 w-3.5" />
            Signed
          </span>
        ) : null}
      </div>

      {isStale && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
        >
          Counts changed, please re-sign.
        </div>
      )}

      {attestationSummary && (
        <div className="flex items-start gap-2 rounded-xl border border-indigo-200/70 bg-indigo-50/50 px-3 py-2 text-xs text-indigo-900 dark:border-indigo-900/70 dark:bg-indigo-950/30 dark:text-indigo-200">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
          <span>{attestationSummary}</span>
        </div>
      )}

      {(attestationHash || signatureHash) && (
        <details className="group rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/50">
          <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-slate-600 dark:text-slate-300">
            <span>Details</span>
            <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-2 space-y-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-400">
            {attestationHash && (
              <p className="break-all">
                <span className="font-sans font-semibold text-slate-700 dark:text-slate-300">
                  Count Attestation SHA-256:{' '}
                </span>
                {attestationHash}
              </p>
            )}
            {signatureHash && (
              <div className="flex items-center justify-between gap-2">
                <span className="truncate">Signature SHA-256: {signatureHash}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(signatureHash);
                    setCopiedHash(true);
                    setTimeout(() => setCopiedHash(false), 1800);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2 py-0.5 font-sans text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                >
                  {copiedHash ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedHash ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>
        </details>
      )}

      <Input
        value={signerName}
        onChange={(e) => onSignerNameChange(e.target.value)}
        placeholder="Full name of signer"
        aria-label={`${label} signer name`}
      />

      <div className="overflow-hidden rounded-xl border border-slate-300 bg-white dark:border-slate-700">
        <canvas
          ref={canvasRef}
          width={560}
          height={180}
          style={{ touchAction: 'none' }}
          aria-label={`${label} signature canvas`}
          onPointerDown={startStroke}
          onPointerMove={moveStroke}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
          className="h-36 w-full touch-none cursor-crosshair"
        />
      </div>

      {strokeError && <p className="text-xs font-medium text-rose-600">{strokeError}</p>}

      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" onClick={clear} className="min-h-[44px]">
          <Eraser className="h-4 w-4" />
          Clear
        </Button>
        <Button type="button" size="md" disabled={!hasStrokes || isUploading} onClick={handleSave}>
          {isUploading ? 'Saving PNG…' : isUploaded ? 'Update Signature' : 'Confirm Signature'}
        </Button>
      </div>
    </div>
  );
}
