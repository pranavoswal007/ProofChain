import { Canvas } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { evaluateThreeCapability } from '@/lib/webglCapability';
import { ThreeErrorBoundary } from './ThreeErrorBoundary';

interface ShipmentFillBoxProps {
  fillRatio: number;
  orderedUnits: number;
  receivedGoodUnits: number;
}

function getFillColor(ratio: number): string {
  if (ratio >= 1) return '#059669'; // matched green
  if (ratio > 0.75) return '#d97706'; // partial amber
  return '#dc2626'; // shortage red
}

function StaticFillFallback({ fillRatio }: { fillRatio: number }) {
  const clamped = Math.max(0.02, Math.min(1, fillRatio));
  const color = getFillColor(fillRatio);
  return (
    <div
      data-testid="shipment-3d-fallback"
      aria-hidden="true"
      className="flex h-40 w-full items-end justify-center rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950"
    >
      <div className="relative h-28 w-24 overflow-hidden rounded-lg border-2 border-slate-400/60 bg-white/40 dark:border-slate-600 dark:bg-slate-900">
        <div
          style={{
            height: `${Math.round(clamped * 100)}%`,
            backgroundColor: color,
          }}
          className="absolute bottom-0 left-0 right-0 opacity-85"
        />
      </div>
    </div>
  );
}

function FillCrateMesh({ fillRatio }: { fillRatio: number }) {
  const clamped = Math.max(0.04, Math.min(1, fillRatio));
  const color = getFillColor(fillRatio);
  const outerGeo = useMemo(() => new THREE.BoxGeometry(1.5, 1.5, 1.5), []);
  const wireGeo = useMemo(() => new THREE.EdgesGeometry(outerGeo), [outerGeo]);
  const fillHeight = 1.44 * clamped;
  const fillGeo = useMemo(() => new THREE.BoxGeometry(1.42, fillHeight, 1.42), [fillHeight]);

  const wireMat = useMemo(() => new THREE.LineBasicMaterial({ color: '#64748b' }), []);
  const fillMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color,
        roughness: 0.4,
        metalness: 0.15,
      }),
    [color],
  );

  useEffect(() => {
    return () => {
      outerGeo.dispose();
      wireGeo.dispose();
      fillGeo.dispose();
      wireMat.dispose();
      fillMat.dispose();
    };
  }, [outerGeo, wireGeo, fillGeo, wireMat, fillMat]);

  return (
    <>
      <ambientLight intensity={0.9} />
      <directionalLight position={[3, 5, 4]} intensity={1.1} />
      <group rotation={[0.25, 0.55, 0]}>
        <lineSegments geometry={wireGeo} material={wireMat} />
        <mesh position={[0, -0.75 + fillHeight / 2, 0]} geometry={fillGeo} material={fillMat} />
      </group>
    </>
  );
}

export default function ShipmentFillBox3D({ fillRatio }: ShipmentFillBoxProps) {
  const cap = useMemo(() => evaluateThreeCapability(), []);
  const containerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  const glRef = useRef<THREE.WebGLRenderer | null>(null);

  useEffect(() => {
    if (!cap.enabled) return;
    const el = containerRef.current;
    let observer: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => setInView(Boolean(entries[0]?.isIntersecting)),
        { threshold: 0.1 },
      );
      observer.observe(el);
    }
    return () => observer?.disconnect();
  }, [cap.enabled]);

  useEffect(() => {
    return () => {
      glRef.current?.dispose();
      glRef.current = null;
    };
  }, []);

  if (!cap.enabled) {
    return <StaticFillFallback fillRatio={fillRatio} />;
  }

  return (
    <ThreeErrorBoundary fallback={<StaticFillFallback fillRatio={fillRatio} />}>
      <div
        ref={containerRef}
        data-testid="shipment-3d-canvas"
        aria-hidden="true"
        className="h-40 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"
      >
        <Canvas
          dpr={[1, 1.5]}
          camera={{ position: [0, 0.4, 3.2], fov: 40 }}
          frameloop={inView ? 'demand' : 'never'}
          onCreated={({ gl }) => {
            glRef.current = gl;
          }}
        >
          <FillCrateMesh fillRatio={fillRatio} />
        </Canvas>
      </div>
    </ThreeErrorBoundary>
  );
}
