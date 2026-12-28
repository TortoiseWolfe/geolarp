// Security Hardening: OAuth CSRF Attack E2E Test
// Feature 017 - Task T014
// Purpose: Test OAuth CSRF protection prevents session hijacking
//
// Supabase uses PKCE (Proof Key for Code Exchange) for OAuth CSRF protection.
// These tests verify the OAuth flow includes proper security parameters.
//
// ── WHICH TESTS EXIST DEPENDS ON WHICH PROVIDERS ARE SWITCHED ON ──────────────────
//
// `NEXT_PUBLIC_AUTH_GITHUB_ENABLED` and `NEXT_PUBLIC_AUTH_GOOGLE_ENABLED` decide
// whether the build offers each button (`src/config/auth-providers.ts`), and the
// same two repo Variables reach this runner. Switched on, the redirect tests run.
// Switched off, they are replaced by tests that say so and assert no button is
// offered, so the report shows the decision instead of a gap. Setting the
// Variable to `true` brings the redirect tests back with no edit here.
//
// ── `@hosted`: EVERY TEST BUT THE FIRST NEEDS A REAL SUPABASE PROJECT ─────────────
//
// The redirect tests call `clickOAuthAndCaptureRequest`, which waits for a redirect to github.com /
// google.com / *.supabase.co. A LOCAL Supabase never redirects to a real provider, so
// against a local stack they fail — by design, not by breakage. That was 18 of the 19
// failures the local lane reported once it could finally report anything (#732).
//
// So they carry `{ tag: '@hosted' }` and `.github/workflows/e2e-local.yml` passes
// `--grep-invert='@hosted'`. The hosted lane (`e2e.yml`) runs everything and is
// therefore unfiltered — the tag is the contract, not the selector, on that side.
//
// IF YOU ARE RUNNING THIS LOCALLY with a provider switched on and seeing timeouts
// waiting for a provider redirect, that is why. Add `--grep-invert='@hosted'`, or point
// BASE_URL at a deployment backed by the hosted project.
//
// The first test is deliberately UNTAGGED. It never touches the network, and it is the
// only thing here that would catch the buttons disappearing (or appearing when switched
// off), so it must keep running on every PR.
//
// Coverage that moves with them: `assertValidOAuthClientId` (used by two of them) is
// the #287 detector — prod once shipped `client_id=placeholder_google_client_id` while
// every presence-only assertion passed. That is now ALSO covered on the local lane by
// `tests/unit/auth-config-validity.test.ts` + `.github/workflows/auth-config-drift.yml`,
// which pin the same client-id shapes this file asserts from the browser. Do not delete
// either without re-reading #725.

import { test, expect, Page } from '@playwright/test';
import { dismissCookieBanner } from '../utils/test-user-factory';
import { assertValidOAuthClientId } from '../utils/oauth-validity';
import { enabledOAuthProviders } from '../../../src/config/auth-providers';

/** What this run was told the build offers. The first test holds the page to it. */
const OFFERED = enabledOAuthProviders();

/** A switched-off provider must not be offered on either form. */
async function expectNoButton(page: Page, name: RegExp): Promise<void> {
  for (const path of ['/sign-in', '/sign-up']) {
    await page.goto(path);
    // The email field proves the form rendered; a blank page has no buttons too.
    await expect(page.getByLabel(/email/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  }
}

/**
 * Clicks OAuth button and captures the OAuth authorize request URL.
 * This captures the initial request with all OAuth parameters before any redirects.
 */
async function clickOAuthAndCaptureRequest(
  page: Page,
  buttonSelector: RegExp
): Promise<{ oauthUrl: string; finalUrl: string }> {
  let capturedOAuthUrl = '';

  // Listen for requests to OAuth providers
  page.on('request', (request) => {
    const url = request.url();
    // Capture the OAuth authorization URL (has the state parameter)
    if (
      url.includes('github.com/login/oauth/authorize') ||
      url.includes('accounts.google.com/o/oauth2')
    ) {
      capturedOAuthUrl = url;
    }
  });

  // Click the OAuth button
  const button = page.getByRole('button', { name: buttonSelector });
  await button.click();

  // Wait for navigation to OAuth provider
  await page.waitForURL(
    (url) => {
      const hostname = url.hostname;
      return (
        hostname.includes('github.com') ||
        hostname.includes('google.com') ||
        hostname.includes('supabase.co')
      );
    },
    { timeout: 15000 }
  );

  return {
    oauthUrl: capturedOAuthUrl,
    finalUrl: page.url(),
  };
}

test.describe('OAuth CSRF Protection - REQ-SEC-002', () => {
  /*
    THE ONLY TEST IN THIS FILE THAT IS NOT `@hosted`.

    It once asserted the GitHub and Google buttons were visible, which passed for
    months while the live project had both providers disabled (#9). Buttons now
    render only for providers this build was configured with, so what it owns is
    that the page offers exactly those, each one clickable: a missing or disabled
    button would make the redirect tests below vacuous rather than failing.
  */
  test('any OAuth button the page offers is one the CSRF tests can click', async ({
    page,
  }) => {
    await page.goto('/sign-in');
    await dismissCookieBanner(page);
    await expect(page.getByLabel(/email/i).first()).toBeVisible();

    for (const provider of ['github', 'google'] as const) {
      const button = page.getByRole('button', {
        name: new RegExp(`continue with ${provider}`, 'i'),
      });
      if (OFFERED.includes(provider)) {
        await expect(button).toBeVisible();
        await expect(button).toBeEnabled();
      } else {
        await expect(button).toHaveCount(0);
      }
    }

    // No "or" divider above nothing.
    await expect(
      page.locator('.divider').filter({ hasText: /^\s*or\s*$/i })
    ).toHaveCount(OFFERED.length > 0 ? 1 : 0);
  });

  if (OFFERED.includes('github')) {
    test(
      'OAuth redirect should include state parameter for CSRF protection',
      { tag: '@hosted' },
      async ({ page }) => {
        await page.goto('/sign-in');
        await dismissCookieBanner(page);

        // Capture OAuth request URL
        const { oauthUrl, finalUrl } = await clickOAuthAndCaptureRequest(
          page,
          /Continue with GitHub/i
        );

        // Verify we captured the OAuth URL and reached GitHub
        expect(oauthUrl).toBeTruthy();
        expect(finalUrl).toMatch(/github\.com/);

        // Parse URL and check for state parameter
        const url = new URL(oauthUrl);
        const stateParam = url.searchParams.get('state');

        // State parameter must exist for CSRF protection
        expect(stateParam).toBeTruthy();
        expect(stateParam!.length).toBeGreaterThan(10);
      }
    );

    test(
      'OAuth state parameter should be unique per request',
      { tag: '@hosted' },
      async ({ browser }) => {
        // Create two separate browser contexts
        const context1 = await browser.newContext({
          storageState: { cookies: [], origins: [] },
        });
        const context2 = await browser.newContext({
          storageState: { cookies: [], origins: [] },
        });

        const page1 = await context1.newPage();
        const page2 = await context2.newPage();

        // Navigate both to sign-in
        await page1.goto('/sign-in');
        await dismissCookieBanner(page1);

        await page2.goto('/sign-in');
        await dismissCookieBanner(page2);

        // Get OAuth URLs from both contexts sequentially
        const result1 = await clickOAuthAndCaptureRequest(
          page1,
          /Continue with GitHub/i
        );
        const result2 = await clickOAuthAndCaptureRequest(
          page2,
          /Continue with GitHub/i
        );

        // Parse state parameters from OAuth URLs
        const state1 = new URL(result1.oauthUrl).searchParams.get('state');
        const state2 = new URL(result2.oauthUrl).searchParams.get('state');

        // State tokens should exist
        expect(state1).toBeTruthy();
        expect(state2).toBeTruthy();

        // State tokens should be different (unique per session)
        expect(state1).not.toEqual(state2);

        await context1.close();
        await context2.close();
      }
    );

    test(
      'OAuth flow should include required OAuth parameters',
      { tag: '@hosted' },
      async ({ page }) => {
        await page.goto('/sign-in');
        await dismissCookieBanner(page);

        // Get the OAuth URL
        const { oauthUrl } = await clickOAuthAndCaptureRequest(
          page,
          /Continue with GitHub/i
        );
        const url = new URL(oauthUrl);

        // Verify required OAuth parameters. client_id is checked for VALIDITY, not
        // just presence — a placeholder is non-empty and would slip past #287.
        assertValidOAuthClientId(oauthUrl);
        expect(url.searchParams.get('response_type')).toBeTruthy();
        expect(url.searchParams.get('state')).toBeTruthy();
        expect(url.searchParams.get('redirect_uri')).toBeTruthy();
        expect(url.searchParams.get('scope')).toBeTruthy();
      }
    );

    test(
      'different browser sessions should have isolated OAuth state',
      { tag: '@hosted' },
      async ({ browser }) => {
        // Simulate attacker and victim in separate browser contexts
        const attackerContext = await browser.newContext({
          storageState: { cookies: [], origins: [] },
        });
        const victimContext = await browser.newContext({
          storageState: { cookies: [], origins: [] },
        });

        const attackerPage = await attackerContext.newPage();
        const victimPage = await victimContext.newPage();

        // Attacker initiates OAuth
        await attackerPage.goto('/sign-in');
        await dismissCookieBanner(attackerPage);
        const { oauthUrl: attackerOAuthUrl } =
          await clickOAuthAndCaptureRequest(
            attackerPage,
            /Continue with GitHub/i
          );
        const attackerState = new URL(attackerOAuthUrl).searchParams.get(
          'state'
        );

        // Victim initiates their own OAuth
        await victimPage.goto('/sign-in');
        await dismissCookieBanner(victimPage);
        const { oauthUrl: victimOAuthUrl } = await clickOAuthAndCaptureRequest(
          victimPage,
          /Continue with GitHub/i
        );
        const victimState = new URL(victimOAuthUrl).searchParams.get('state');

        // States must be different - attacker cannot predict victim's state
        expect(attackerState).toBeTruthy();
        expect(victimState).toBeTruthy();
        expect(attackerState).not.toEqual(victimState);

        await attackerContext.close();
        await victimContext.close();
      }
    );

    test(
      'OAuth redirect_uri should point to Supabase callback',
      { tag: '@hosted' },
      async ({ page }) => {
        await page.goto('/sign-in');
        await dismissCookieBanner(page);

        const { oauthUrl } = await clickOAuthAndCaptureRequest(
          page,
          /Continue with GitHub/i
        );
        const url = new URL(oauthUrl);

        // Should have redirect_uri pointing back to Supabase
        const redirectUri = url.searchParams.get('redirect_uri');
        expect(redirectUri).toBeTruthy();
        expect(redirectUri).toMatch(/supabase\.co/);

        // Should use authorization code flow
        const responseType = url.searchParams.get('response_type');
        expect(responseType).toEqual('code');

        // Should have a real, valid-shaped client_id — not a placeholder (#287/#288).
        assertValidOAuthClientId(oauthUrl);
      }
    );
  } else {
    test(
      'GitHub sign-in is switched off for this build, so no button is offered',
      { tag: '@hosted' },
      async ({ page }) => {
        await expectNoButton(page, /continue with github/i);
      }
    );
  }

  if (!OFFERED.includes('google')) {
    test(
      'Google sign-in is switched off for this build, so no button is offered',
      { tag: '@hosted' },
      async ({ page }) => {
        await expectNoButton(page, /continue with google/i);
      }
    );
  }

  if (OFFERED.length > 0) {
    test(
      'OAuth redirect should go to correct provider',
      { tag: '@hosted' },
      async ({ page }) => {
        for (const provider of OFFERED) {
          await page.goto('/sign-in');
          await dismissCookieBanner(page);

          const { oauthUrl, finalUrl } = await clickOAuthAndCaptureRequest(
            page,
            new RegExp(`Continue with ${provider}`, 'i')
          );
          if (provider === 'github') {
            expect(oauthUrl).toMatch(/github\.com/);
            expect(finalUrl).toMatch(/github\.com/);
          } else {
            // Google OAuth may go through accounts.google.com or supabase.co
            expect(finalUrl).toMatch(/google\.com|supabase\.co/);
          }
        }
      }
    );
  }
});
