import jsQR from 'jsqr';
import { Camera, QrCode, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

export function QrScannerPanel({
  onDetectedPoNumber,
  onClose,
}: {
  onDetectedPoNumber: (poNumber: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [cameraError, setCameraError] = useState('');
  const [manualCode, setManualCode] = useState('');

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Camera unavailable on this device. Enter PO number below.');
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        if (!active || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        const detector = window.BarcodeDetector
          ? new window.BarcodeDetector({ formats: ['qr_code'] })
          : null;

        const tick = async () => {
          if (!active || !videoRef.current || videoRef.current.readyState < 2) {
            if (active) rafId = requestAnimationFrame(() => void tick());
            return;
          }

          try {
            if (detector) {
              const codes = await detector.detect(videoRef.current);
              const val = codes[0]?.rawValue?.trim();
              if (val) {
                onDetectedPoNumber(val);
                return;
              }
            } else if (canvasRef.current) {
              const canvas = canvasRef.current;
              const v = videoRef.current;
              canvas.width = v.videoWidth || 320;
              canvas.height = v.videoHeight || 240;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const decoded = jsQR(imgData.data, canvas.width, canvas.height);
                if (decoded?.data) {
                  onDetectedPoNumber(decoded.data.trim());
                  return;
                }
              }
            }
          } catch {
            // Continue scanning next frame
          }

          if (active) rafId = requestAnimationFrame(() => void tick());
        };

        rafId = requestAnimationFrame(() => void tick());
      } catch {
        if (active) {
          setCameraError('Camera permission denied or unavailable. Use manual PO entry below.');
        }
      }
    }

    void startCamera();

    return () => {
      active = false;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onDetectedPoNumber]);

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
      <div className="mb-3 flex items-center justify-between">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
          <QrCode className="h-4 w-4 text-indigo-600" />
          Scan Purchase Order QR
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close QR scanner"
          className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {cameraError ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center dark:border-slate-700 dark:bg-slate-900">
          <Camera className="h-6 w-6 text-slate-400" />
          <p className="mt-2 text-xs text-slate-500">{cameraError}</p>
        </div>
      ) : (
        <div className="relative overflow-hidden rounded-xl bg-slate-900">
          <video ref={videoRef} playsInline muted className="h-48 w-full object-cover" />
          <canvas ref={canvasRef} className="hidden" />
        </div>
      )}

      <div className="mt-3 flex gap-2">
        <Input
          value={manualCode}
          onChange={(e) => setManualCode(e.target.value)}
          placeholder="Or type PO# (e.g. PO-2026-1001)"
          aria-label="Manual PO number entry"
        />
        <Button
          type="button"
          onClick={() => {
            if (manualCode.trim()) onDetectedPoNumber(manualCode.trim());
          }}
        >
          Lookup
        </Button>
      </div>
    </div>
  );
}
