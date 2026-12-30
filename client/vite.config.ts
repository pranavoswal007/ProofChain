import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

const SUPPLIER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const SUPPLIER_CSP_DEV =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const MAIN_APP_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' blob: data:; connect-src 'self' ws: wss:; font-src 'self' https://fonts.gstatic.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const MAIN_APP_CSP_PROD =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' blob: data:; connect-src 'self' ws: wss:; font-src 'self' https://fonts.gstatic.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/**
 * Rewrites `/supplier` (preserving query/fragment) to `/supplier.html` in both dev and preview
 * so the minimal supplier portal bundle stays strictly isolated from the main app shell,
 * and sets equivalent hosting security headers (CSP, frame-ancestors, Referrer-Policy, X-Robots-Tag, Cache-Control).
 */
function supplierPortalRewritePlugin(isProdBuild: boolean): Plugin {
  const rewriteSupplier = (
    req: { url?: string },
    res: { setHeader?: (name: string, value: string) => void },
    next: () => void,
  ) => {
    const cleanPath = (req.url ?? '').split('?')[0] ?? '';
    const isSupplierPath =
      cleanPath === '/supplier' ||
      cleanPath === '/supplier/' ||
      cleanPath === '/supplier.html' ||
      cleanPath === '/portal/dispute' ||
      cleanPath === '/portal/dispute/';

    if (isSupplierPath) {
      res.setHeader?.('Content-Security-Policy', isProdBuild ? SUPPLIER_CSP : SUPPLIER_CSP_DEV);
      res.setHeader?.('Referrer-Policy', 'no-referrer');
      res.setHeader?.('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader?.('Cache-Control', 'no-store');
      res.setHeader?.('X-Frame-Options', 'DENY');
      if (cleanPath !== '/supplier.html') {
        req.url = '/supplier.html';
      }
    } else if (!cleanPath.startsWith('/api/')) {
      res.setHeader('Content-Security-Policy', isProdBuild ? MAIN_APP_CSP_PROD : MAIN_APP_CSP);
      res.setHeader('X-Frame-Options', 'DENY');
    }
    next();
  };

  return {
    name: 'proofchain-supplier-portal-rewrite',
    configureServer(server) {
      server.middlewares.use(rewriteSupplier as never);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewriteSupplier as never);
    },
  };
}

export default defineConfig(({ mode }) => {
  const isProd = mode === 'production';
  const apiProxyTarget = process.env.API_PROXY_TARGET || 'http://localhost:4000';

  return {
    plugins: [react(), supplierPortalRewritePlugin(isProd)],
    define: {
      __PROOFCHAIN_DEMO_MODE__: JSON.stringify(!isProd),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    build: {
      modulePreload: {
        resolveDependencies: (_filename, deps) =>
          deps.filter(
            (dep) =>
              !dep.includes('three-vendor') &&
              !dep.includes('charts-vendor') &&
              !dep.includes('HeroChain3D') &&
              !dep.includes('ShipmentFillBox3D'),
          ),
      },
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          supplier: path.resolve(__dirname, 'supplier.html'),
        },
        output: {
          manualChunks(id) {
            if (
              id.includes('/node_modules/react/') ||
              id.includes('/node_modules/react-dom/') ||
              id.includes('/node_modules/scheduler/') ||
              id.includes('commonjsHelpers') ||
              id.includes('jsx-runtime')
            ) {
              return 'react-vendor';
            }
            if (
              id.includes('node_modules/three') ||
              id.includes('@react-three/fiber') ||
              id.includes('three-stdlib')
            ) {
              return 'three-vendor';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/socket.io': {
          target: apiProxyTarget,
          ws: true,
          changeOrigin: true,
        },
      },
    },
    preview: {
      port: 5173,
      proxy: {
        '/api': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/socket.io': {
          target: apiProxyTarget,
          ws: true,
          changeOrigin: true,
        },
      },
    },
  };
});
