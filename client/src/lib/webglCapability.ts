export interface ThreeCapabilityResult {
  enabled: boolean;
  reason?: string;
}

/**
 * Determines whether interactive WebGL 3D canvases should mount cleanly.
 * Automatically degrades to static accessible SVG fallbacks on reduced motion,
 * Save-Data, low-memory devices (<= 4 GB), or missing WebGL context.
 */
export function evaluateThreeCapability(): ThreeCapabilityResult {
  if (typeof window === 'undefined') {
    return { enabled: false, reason: 'ssr' };
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return { enabled: false, reason: 'prefers-reduced-motion' };
  }

  const nav = window.navigator as Navigator & {
    connection?: { saveData?: boolean };
    deviceMemory?: number;
  };
  if (nav.connection?.saveData) {
    return { enabled: false, reason: 'save-data' };
  }
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) {
    return { enabled: false, reason: 'low-memory' };
  }

  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) {
      return { enabled: false, reason: 'no-webgl' };
    }
  } catch {
    return { enabled: false, reason: 'no-webgl' };
  }

  return { enabled: true };
}
