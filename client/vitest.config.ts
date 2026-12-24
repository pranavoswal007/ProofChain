import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __PROOFCHAIN_DEMO_MODE__: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup.ts'],
    include: ['src/__tests__/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
  },
});
