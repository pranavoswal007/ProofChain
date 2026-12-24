// @vitest-environment node
import fs from 'fs';
import path from 'path';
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
});
