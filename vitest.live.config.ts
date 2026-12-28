import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * The contract and integration tests that need a real database (#196).
 *
 * `vitest.config.ts` excludes them by name because the unit job has none. Until this
 * config they were run by nothing at all. `conformance.yml` already brings up a local
 * Supabase and seeds the test users, so it runs them there with `pnpm test:live`.
 */
export default defineConfig({
  test: {
    include: [
      'tests/contract/auth/oauth.contract.test.ts',
      'tests/contract/auth/password-reset.contract.test.ts',
      'tests/contract/auth/sign-in.contract.test.ts',
      'tests/contract/auth/sign-out.contract.test.ts',
      'tests/contract/auth/sign-up.contract.test.ts',
      'tests/contract/profile/delete-account.contract.test.ts',
      'tests/contract/profile/get-profile.contract.test.ts',
      'tests/contract/profile/update-profile.contract.test.ts',
      'tests/contract/admin/admin-access.contract.test.ts',
      'tests/integration/auth/oauth-flow.test.ts',
      'tests/integration/auth/password-reset-flow.test.ts',
      'tests/integration/auth/protected-routes.test.ts',
      'tests/integration/auth/rate-limiting.integration.test.ts',
      'tests/integration/auth/sign-in-flow.test.ts',
      'tests/integration/auth/sign-up-flow.test.ts',
      'tests/integration/messaging/connections.test.ts',
      'tests/integration/messaging/database-setup.test.ts',
      'src/tests/integration/payment-isolation.test.ts',
    ],
    globals: true,
    testTimeout: 30000,
    hookTimeout: 30000,
    // They share the seeded users, so one file at a time.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@tests': path.resolve(__dirname, './tests'),
    },
  },
});
