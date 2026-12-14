import type { Page } from '@playwright/test';

/**
 * WebKit on a busy machine sometimes throws this from `page.goto` itself (#211).
 * No navigation completed and no page code ran, so it is the engine's failure
 * rather than the site's. The message is the whole signature — there is no
 * status code or URL that distinguishes it.
 */
export const WEBKIT_INTERNAL_ERROR =
  /WebKit encountered an internal error/i;

/**
 * Navigate, retrying ONLY the WebKit internal-engine error (#211).
 *
 * Two different specs hit "page.goto: WebKit encountered an internal error" on
 * the first try and passed on Playwright's retry, in a group job that took 8
 * minutes against 3-4 for Chromium. The cause is the runner, not a page, so a
 * targeted retry is honest where a blanket one would hide real failures.
 *
 * Anything that is not that exact message — a timeout, a 404, a DNS failure —
 * is rethrown on the first attempt. After the last attempt the final error is
 * rethrown unchanged.
 */
export async function gotoWithEngineRetry(
  page: Page,
  url: string,
  options?: Parameters<Page['goto']>[1],
  attempts = 3
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await page.goto(url, options);
      return;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!WEBKIT_INTERNAL_ERROR.test(message)) throw error;
      if (attempt < attempts) await page.waitForTimeout(250 * attempt);
    }
  }
  throw lastError;
}
