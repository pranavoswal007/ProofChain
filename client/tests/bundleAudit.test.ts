// @vitest-environment node
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { describe, expect, it } from 'vitest';

describe('Production Bundle Isolation & Security Audit', () => {
  it('production supplier bundle contains strict CSP, no-referrer, and ZERO internal API routes or role names', () => {
    const distDir = path.resolve(process.cwd(), 'dist');
    const supplierHtmlPath = path.join(distDir, 'supplier.html');
    expect(fs.existsSync(supplierHtmlPath)).toBe(true);

    const html = fs.readFileSync(supplierHtmlPath, 'utf8');
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain('name="referrer" content="no-referrer"');
    expect(html).not.toContain('fonts.googleapis.com');

    const matches = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g));
    expect(matches.length).toBeGreaterThan(0);

    for (const m of matches) {
      const chunkPath = path.join(distDir, m[1]!.replace(/^\//, ''));
      const code = fs.readFileSync(chunkPath, 'utf8');
      expect(code).not.toContain('/api/v1/disputes');
      expect(code).not.toContain('/api/v1/purchase-orders');
      expect(code).not.toContain('/api/v1/shipments');
      expect(code).not.toContain('/api/v1/analytics');
      expect(code).not.toContain('/demo/tamper');
      expect(code).not.toContain('"Warehouse"');
      expect(code).not.toContain('"Manager"');
      expect(code).not.toContain('"Admin"');
    }
  });

  it('production build contains ZERO demo tamper strings or routes', () => {
    const assetsDir = path.resolve(process.cwd(), 'dist/assets');
    const jsFiles = fs.readdirSync(assetsDir).filter((f: string) => f.endsWith('.js'));
    expect(jsFiles.length).toBeGreaterThan(0);

    for (const file of jsFiles) {
      const content = fs.readFileSync(path.join(assetsDir, file), 'utf8');
      expect(content).not.toContain('/demo/tamper');
      expect(content).not.toContain('Simulate tampering');
      expect(content).not.toContain('DEMO_TAMPER_APPLIED');
    }
  });

  it('AppShell chunk excludes 3D/Three.js modules and initial landing JS <= 150KB gzip, lazy 3D <= 250KB gzip', () => {
    const distDir = path.resolve(process.cwd(), 'dist');
    const assetsDir = path.join(distDir, 'assets');
    const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');

    // Landing index.html must not eagerly preload 3D or Recharts chunks
    expect(indexHtml).not.toContain('three-vendor');
    expect(indexHtml).not.toContain('charts-vendor');
    expect(indexHtml).not.toContain('HeroChain3D');
    expect(indexHtml).not.toContain('ShipmentFillBox3D');

    // AppShell chunk must contain no WebGLRenderer / Three.js scene code
    const jsFiles = fs.readdirSync(assetsDir).filter((f: string) => f.endsWith('.js'));
    const appShellChunk = jsFiles.find((f) => f.startsWith('AppShell-'));
    expect(appShellChunk).toBeTruthy();
    const appShellCode = fs.readFileSync(path.join(assetsDir, appShellChunk!), 'utf8');
    expect(appShellCode).not.toContain('WebGLRenderer');
    expect(appShellCode).not.toContain('BoxGeometry');

    // Compute initial JS gzip total referenced directly in index.html
    const scriptHrefs = Array.from(indexHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)).map(
      (m) => m[1]!.replace(/^\//, ''),
    );
    let initialGzipBytes = 0;
    for (const rel of new Set(scriptHrefs)) {
      const raw = fs.readFileSync(path.join(distDir, rel));
      initialGzipBytes += zlib.gzipSync(raw).length;
    }
    expect(initialGzipBytes).toBeLessThanOrEqual(150 * 1024);

    // Measure lazy 3D chunks (three-vendor + HeroChain3D) <= 250 KB gzip
    const lazy3dFiles = jsFiles.filter(
      (f) => f.startsWith('three-vendor-') || f.startsWith('HeroChain3D-'),
    );
    expect(lazy3dFiles.length).toBeGreaterThanOrEqual(2);
    let lazy3dGzipBytes = 0;
    for (const f of lazy3dFiles) {
      lazy3dGzipBytes += zlib.gzipSync(fs.readFileSync(path.join(assetsDir, f))).length;
    }
    expect(lazy3dGzipBytes).toBeLessThanOrEqual(250 * 1024);
  });

  it('Recharts bundle code is isolated strictly to AnalyticsPage chunk (never loaded by Landing, main entry, AppShell, or supplier portal)', () => {
    const distDir = path.resolve(process.cwd(), 'dist');
    const assetsDir = path.join(distDir, 'assets');
    const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    const supplierHtml = fs.readFileSync(path.join(distDir, 'supplier.html'), 'utf8');

    expect(indexHtml).not.toContain('AnalyticsPage');
    expect(supplierHtml).not.toContain('AnalyticsPage');

    const jsFiles = fs.readdirSync(assetsDir).filter((f: string) => f.endsWith('.js'));
    const analyticsChunks = jsFiles.filter((f) => f.startsWith('AnalyticsPage-'));
    expect(analyticsChunks.length).toBe(1);

    const nonAnalyticsFiles = jsFiles.filter((f) => !f.startsWith('AnalyticsPage-'));
    for (const file of nonAnalyticsFiles) {
      const code = fs.readFileSync(path.join(assetsDir, file), 'utf8');
      expect(code).not.toContain('ResponsiveContainer');
      expect(code).not.toContain('BarChart');
      expect(code).not.toContain('CartesianGrid');
      if (!file.startsWith('main-')) {
        // Non-router chunks (Landing, AppShell, supplier portal, etc.) must not reference AnalyticsPage
        expect(code).not.toContain('AnalyticsPage-');
      }
    }

    const landingChunk = jsFiles.find((f) => f.startsWith('LandingPage-'));
    expect(landingChunk).toBeTruthy();
    const landingCode = fs.readFileSync(path.join(assetsDir, landingChunk!), 'utf8');
    expect(landingCode).not.toContain('recharts');
  });
});
