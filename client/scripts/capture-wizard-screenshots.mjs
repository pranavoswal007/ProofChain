#!/usr/bin/env node
/* global console */
/**
 * Repeatable headless Playwright screenshot & E2E runner for the 390px mobile wizard role matrix.
 * Assumes the ProofChain API (:4000) and Vite preview/dev client (:5173) are running.
 */
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(clientDir, '..');
const screenshotDir = path.resolve(rootDir, 'docs/screenshots/390px');
const artifactScreenshotDir =
  '/Users/pranavoswal/.gemini/antigravity/brain/d434b384-11f8-4b4c-8b29-3c246436fdea/screenshots';
const galleryPath =
  '/Users/pranavoswal/.gemini/antigravity/brain/d434b384-11f8-4b4c-8b29-3c246436fdea/wizard-390px-gallery.md';

if (fs.existsSync(screenshotDir)) {
  for (const file of fs.readdirSync(screenshotDir)) {
    if (file.endsWith('.png')) {
      fs.unlinkSync(path.join(screenshotDir, file));
    }
  }
}

execSync('npm run seed', {
  cwd: rootDir,
  stdio: 'inherit',
});

execSync('npx playwright test e2e/wizard.spec.ts --reporter=list', {
  cwd: clientDir,
  stdio: 'inherit',
});

const capturedFiles = fs
  .readdirSync(screenshotDir)
  .filter((f) => f.endsWith('.png'))
  .sort();

if (fs.existsSync(artifactScreenshotDir)) {
  for (const file of fs.readdirSync(artifactScreenshotDir)) {
    if (file.endsWith('.png')) {
      fs.unlinkSync(path.join(artifactScreenshotDir, file));
    }
  }
} else {
  fs.mkdirSync(artifactScreenshotDir, { recursive: true });
}

for (const file of capturedFiles) {
  fs.copyFileSync(path.join(screenshotDir, file), path.join(artifactScreenshotDir, file));
}

const sections = [
  {
    title: 'Manager (Full Prices & Discrepancies — Steps 1–7, Light & Dark)',
    prefix: 'manager-',
  },
  {
    title: 'Warehouse (Prices Hidden — Steps 1, 2, 6 & Result)',
    prefix: 'warehouse-prices-hidden-',
  },
  {
    title: 'Warehouse (Blind PO — Steps 1, 2, 6 & Result)',
    prefix: 'warehouse-blind-',
  },
];

const lines = [
  '# ProofChain — 390px Mobile Wizard Role-Matrix Gallery (Generated from Run)',
  '',
  `Captured ${capturedFiles.length} screenshots at \`390x844\` via headless Playwright (\`client/e2e/wizard.spec.ts\`).`,
  '',
];

for (const sec of sections) {
  lines.push(`## ${sec.title}`, '');
  const group = capturedFiles.filter((f) => f.startsWith(sec.prefix));
  for (const f of group) {
    lines.push(`### ${f}`, '', `![${f}](${path.join(artifactScreenshotDir, f)})`, '');
  }
}

fs.writeFileSync(galleryPath, lines.join('\n'), 'utf8');
console.log(`[Gallery] Generated ${galleryPath} with ${capturedFiles.length} screenshots.`);
