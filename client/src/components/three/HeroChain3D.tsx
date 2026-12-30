import { Canvas, useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { evaluateThreeCapability } from '@/lib/webglCapability';
import { ThreeErrorBoundary } from './ThreeErrorBoundary';

function StaticHeroChainFallback() {
  return (
    <div
      data-testid="hero-3d-fallback"
      aria-hidden="true"
      className="relative flex h-[280px] w-full items-center justify-center rounded-2xl border border-slate-200/80 bg-gradient-to-br from-slate-100 to-indigo-50/60 dark:border-slate-800 dark:from-slate-900 dark:to-indigo-950/30 sm:h-[340px]"
    >
      <svg viewBox="0 0 360 180" className="h-44 w-full max-w-[340px]">
        <line
          x1="75"
          y1="90"
          x2="285"
          y2="90"
          stroke="#6366f1"
          strokeWidth="3"
          strokeDasharray="6 4"
        />
        <rect
          x="44"
          y="60"
          width="60"
          height="60"
          rx="12"
          fill="#334155"
          stroke="#64748b"
          strokeWidth="2"
        />
        <rect
          x="150"
          y="54"
          width="64"
          height="64"
          rx="12"
          fill="#4f46e5"
          stroke="#818cf8"
          strokeWidth="2"
        />
        <rect
          x="260"
          y="60"
          width="60"
          height="60"
          rx="12"
          fill="#334155"
          stroke="#64748b"
          strokeWidth="2"
        />
        <circle cx="182" cy="86" r="8" fill="#ffffff" fillOpacity="0.9" />
      </svg>
    </div>
  );
}

function LinkedCubesScene({
  pointer,
  paused,
}: {
  pointer: { x: number; y: number };
  paused: boolean;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const cubeGeo = useMemo(() => new THREE.BoxGeometry(0.95, 0.95, 0.95), []);
  const linkGeo = useMemo(() => new THREE.CylinderGeometry(0.08, 0.08, 1.4, 16), []);
  const darkMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#334155',
        metalness: 0.35,
        roughness: 0.45,
      }),
    [],
  );
  const accentMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#4f46e5',
        metalness: 0.45,
        roughness: 0.3,
      }),
    [],
  );
  const linkMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#94a3b8',
        metalness: 0.5,
        roughness: 0.4,
      }),
    [],
  );

  useEffect(() => {
    return () => {
      cubeGeo.dispose();
      linkGeo.dispose();
      darkMat.dispose();
      accentMat.dispose();
      linkMat.dispose();
    };
  }, [cubeGeo, linkGeo, darkMat, accentMat, linkMat]);

  useFrame((state, delta) => {
    if (paused || !groupRef.current) return;
    const g = groupRef.current;
    const targetRotY = state.clock.elapsedTime * 0.25 + pointer.x * 0.35;
    const targetRotX = 0.22 + pointer.y * 0.2;
    g.rotation.y += (targetRotY - g.rotation.y) * Math.min(1, delta * 4);
    g.rotation.x += (targetRotX - g.rotation.x) * Math.min(1, delta * 4);
  });

  return (
    <>
      <ambientLight intensity={0.85} />
      <directionalLight position={[4, 6, 5]} intensity={1.3} />
      <directionalLight position={[-4, -2, -3]} intensity={0.4} />
      <group ref={groupRef}>
        <mesh position={[-1.45, -0.15, 0]} geometry={cubeGeo} material={darkMat} />
        <mesh
          position={[-0.72, 0.02, 0]}
          rotation={[0, 0, Math.PI / 2 - 0.12]}
          geometry={linkGeo}
          material={linkMat}
        />
        <mesh
          position={[0, 0.16, 0]}
          geometry={cubeGeo}
          material={accentMat}
          scale={[1.1, 1.1, 1.1]}
        />
        <mesh
          position={[0.72, 0.02, 0]}
          rotation={[0, 0, Math.PI / 2 + 0.12]}
          geometry={linkGeo}
          material={linkMat}
        />
        <mesh position={[1.45, -0.15, 0]} geometry={cubeGeo} material={darkMat} />
      </group>
    </>
  );
}

export default function HeroChain3D() {
  const cap = useMemo(() => evaluateThreeCapability(), []);
  const containerRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  const [tabHidden, setTabHidden] = useState(
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const glRef = useRef<THREE.WebGLRenderer | null>(null);

  useEffect(() => {
    if (!cap.enabled) return;
    const onVis = () => setTabHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);

    const el = containerRef.current;
    let observer: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          setInView(Boolean(entries[0]?.isIntersecting));
        },
        { threshold: 0.1 },
      );
      observer.observe(el);
    }

    return () => {
      document.removeEventListener('visibilitychange', onVis);
      observer?.disconnect();
    };
  }, [cap.enabled]);

  useEffect(() => {
    return () => {
      glRef.current?.dispose();
      glRef.current = null;
    };
  }, []);

  if (!cap.enabled) {
    return <StaticHeroChainFallback />;
  }

  const paused = !inView || tabHidden;

  return (
    <ThreeErrorBoundary fallback={<StaticHeroChainFallback />}>
      <div
        ref={containerRef}
        data-testid="hero-3d-canvas"
        aria-hidden="true"
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
          const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1;
          setPointer({ x: nx, y: ny });
        }}
        className="relative h-[280px] w-full overflow-hidden rounded-2xl border border-slate-200/80 bg-gradient-to-br from-slate-100 to-indigo-50/50 dark:border-slate-800 dark:from-slate-900 dark:to-indigo-950/30 sm:h-[340px]"
      >
        <Canvas
          dpr={[1, 1.5]}
          camera={{ position: [0, 0.5, 4.4], fov: 42 }}
          frameloop={paused ? 'never' : 'always'}
          onCreated={({ gl }) => {
            glRef.current = gl;
          }}
        >
          <LinkedCubesScene pointer={pointer} paused={paused} />
        </Canvas>
      </div>
    </ThreeErrorBoundary>
  );
}
