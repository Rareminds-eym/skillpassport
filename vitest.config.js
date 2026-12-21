import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
    // Synthetic public fixtures keep module-level clients independent of local .env files.
    env: {
      VITE_SUPABASE_URL: 'https://database.invalid',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_fixture',
    },
    testTimeout: 120000, // 120 seconds for E2E tests
    watch: false,
    passWithNoTests: false,
    isolate: true,
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
    retry: 0,
    allowOnly: false,
    sequence: { shuffle: false },
    fakeTimers: { shouldAdvanceTime: false },
    pool: 'forks', // Use forks instead of threads to avoid tinypool ESM resolution bug
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.migration-backups/**',
      '**/backup-*/**'
    ]
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      'jose': fileURLToPath(new URL('./node_modules/jose', import.meta.url)),
      '@rareminds-eym/auth-core/internal': fileURLToPath(new URL('../skill-echosystem-packages/auth-core/dist/internal.js', import.meta.url)),
      '@rareminds-eym/auth-core': fileURLToPath(new URL('../skill-echosystem-packages/auth-core/dist/index.js', import.meta.url)),
      '@rareminds-eym/sso-gateway': fileURLToPath(new URL('../skill-echosystem-packages/sso-gateway/dist/index.js', import.meta.url)),
      '@rareminds-eym/entitlements': fileURLToPath(new URL('../skill-echosystem-packages/entitlements/dist/index.js', import.meta.url)),
    },
  },
});
