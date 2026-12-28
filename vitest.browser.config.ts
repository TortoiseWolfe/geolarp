import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Unit tests that need a real browser (#196): canvas drawing and image decoding,
 * which jsdom does not do. `vitest.config.ts` excludes them by name, and until this
 * config nothing ran them. Run by `scripts/ci/test-browser-units.sh`.
 */
export default defineConfig({
  test: {
    include: [
      'src/lib/avatar/__tests__/image-processing.test.ts',
      'src/lib/avatar/__tests__/validation.test.ts',
    ],
    globals: true,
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
    },
  },
});
