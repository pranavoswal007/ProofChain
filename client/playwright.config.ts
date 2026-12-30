import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 75_000,
  webServer: [
    {
      command: 'DEMO_MODE=true NODE_ENV=development PORT=4000 node ../server/dist/index.js',
      url: 'http://localhost:4000/api/v1/health',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command:
        'API_PROXY_TARGET=http://localhost:4000 npx vite --host localhost --port 5173 --strictPort',
      url: 'http://localhost:5173',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command:
        'ENFORCE_PROD_GUARDS=false DEMO_MODE=false NODE_ENV=production PORT=4001 CLIENT_URL=http://localhost:5174 node ../server/dist/index.js',
      url: 'http://localhost:4001/api/v1/health',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command:
        'API_PROXY_TARGET=http://localhost:4001 npx vite preview --host localhost --port 5174 --strictPort',
      url: 'http://localhost:5174',
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
  projects: [
    {
      name: 'dev-demo',
      testMatch: /\/(wizard|disputes-and-portal|checkpoint0-a11y|phase4-checkpointB)\.spec\.ts$/,
      use: {
        baseURL: 'http://localhost:5173',
        channel: 'chrome',
        headless: true,
        viewport: { width: 390, height: 844 },
        trace: 'retain-on-failure',
      },
    },
    {
      name: 'prod-preview',
      testMatch: /\/prod-preview\.spec\.ts$/,
      use: {
        baseURL: 'http://localhost:5174',
        channel: 'chrome',
        headless: true,
        viewport: { width: 1280, height: 800 },
        trace: 'retain-on-failure',
      },
    },
  ],
});
