import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * The avatar upload flow (#196): it needs a real browser AND a real database, so
 * `conformance.yml` runs it against its local stack, which holds only placeholder
 * keys and seeded test users.
 */
const FORWARDED = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'TEST_USER_PRIMARY_EMAIL',
  'TEST_USER_PRIMARY_PASSWORD',
];

export default defineConfig({
  define: {
    // A browser has no `process`; the test and the client read these from it.
    'process.env': JSON.stringify(
      Object.fromEntries(FORWARDED.map((name) => [name, process.env[name]]))
    ),
  },
  test: {
    include: ['tests/integration/avatar/upload-flow.integration.test.ts'],
    globals: true,
    testTimeout: 30000,
    hookTimeout: 30000,
    browser: {
      enabled: true,
      provider: 'playwright',
      headless: true,
      screenshotFailures: false,
      instances: [{ browser: 'chromium' }],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // tests/helpers/test-password.ts uses it; browsers have their own.
      'node:crypto': path.resolve(
        __dirname,
        './tests/helpers/browser-crypto.ts'
      ),
    },
  },
});
