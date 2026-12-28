/**
 * The admin user list's total is a LIVE count of the whole project. On the
 * hosted lane other shards create and delete users while a test runs, so
 * "clearing the search shows the same total as before" is not something the page
 * promises. What it does promise: clearing the search asks for the unfiltered
 * list again and shows exactly what came back.
 */

import { expect, type Page } from '@playwright/test';

export async function clearSearchAndExpectFullList(page: Page): Promise<void> {
  const unfiltered = page.waitForResponse(
    (response) =>
      response.url().includes('/rest/v1/rpc/admin_list_users') &&
      !response.request().postDataJSON()?.p_search
  );
  await page.locator('[data-testid="user-search"]').fill('');

  const response = await unfiltered;
  const { total } = (await response.json()) as { total: number };
  const pageSize = response.request().postDataJSON().p_limit as number;

  expect(total, 'the unfiltered list has users in it').toBeGreaterThan(0);
  await expect(page.locator('[data-testid="user-count"]')).toHaveText(
    `Showing 1–${Math.min(pageSize, total)} of ${total}`,
    { timeout: 10000 }
  );
}
