import { describe, it, expect, vi } from 'vitest';
import type { Page } from '@playwright/test';
import { gotoWithEngineRetry } from '../e2e/utils/webkit-goto';

type FakePage = {
  goto: ReturnType<typeof vi.fn>;
  waitForTimeout: ReturnType<typeof vi.fn>;
};

function fakePage(goto: FakePage['goto']): FakePage {
  return {
    goto,
    waitForTimeout: vi.fn().mockResolvedValue(undefined),
  };
}

describe('gotoWithEngineRetry (#211)', () => {
  it('retries the WebKit internal-engine error and succeeds', async () => {
    const goto = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('page.goto: WebKit encountered an internal error')
      )
      .mockResolvedValueOnce(null);
    const page = fakePage(goto);

    await expect(
      gotoWithEngineRetry(page as unknown as Page, '/account')
    ).resolves.toBeUndefined();
    expect(goto).toHaveBeenCalledTimes(2);
    expect(page.waitForTimeout).toHaveBeenCalledTimes(1);
  });

  it('does not retry any other navigation error', async () => {
    const timeout = new Error('page.goto: Timeout 30000ms exceeded');
    const goto = vi.fn().mockRejectedValue(timeout);
    const page = fakePage(goto);

    await expect(
      gotoWithEngineRetry(page as unknown as Page, '/account')
    ).rejects.toBe(timeout);
    expect(goto).toHaveBeenCalledTimes(1);
    expect(page.waitForTimeout).not.toHaveBeenCalled();
  });

  it('rethrows the last engine error after the attempt budget', async () => {
    const first = new Error('WebKit encountered an internal error (1)');
    const last = new Error('WebKit encountered an internal error (3)');
    const goto = vi
      .fn()
      .mockRejectedValueOnce(first)
      .mockRejectedValueOnce(
        new Error('WebKit encountered an internal error (2)')
      )
      .mockRejectedValueOnce(last);
    const page = fakePage(goto);

    await expect(
      gotoWithEngineRetry(page as unknown as Page, '/account')
    ).rejects.toBe(last);
    expect(goto).toHaveBeenCalledTimes(3);
  });
});
