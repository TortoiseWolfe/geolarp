/**
 * The SIGNED_OUT that follows deleting an account.
 *
 * The delete dialog routes to /sign-in?message=account_deleted itself, so the
 * cross-tab "go home" redirect must stay out of its way. The deleted person's
 * message keys must still be cleared: no full page load follows to wipe them.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, act } from '@testing-library/react';

const { clearKeys, authCallbacks } = vi.hoisted(() => ({
  clearKeys: vi.fn(),
  authCallbacks: [] as Array<(event: string, session: null) => Promise<void>>,
}));

vi.mock('@/lib/supabase/client', () => ({
  setAllowAuthTokenRemoval: vi.fn(),
  supabase: {
    auth: {
      getSession: vi.fn(() =>
        Promise.resolve({ data: { session: null }, error: null })
      ),
      onAuthStateChange: vi.fn((callback) => {
        authCallbacks.push(callback);
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
    },
  },
}));

vi.mock('@/services/messaging/key-service', () => ({
  keyManagementService: { clearKeys },
}));

vi.unmock('@/contexts/AuthContext');

import { AuthProvider } from '@/contexts/AuthContext';

const realLocation = window.location;
let location: { href: string; pathname: string };

async function signedOut() {
  render(
    <AuthProvider>
      <p>page</p>
    </AuthProvider>
  );
  await waitFor(() => expect(authCallbacks.length).toBeGreaterThan(0));
  await act(() => authCallbacks[authCallbacks.length - 1]('SIGNED_OUT', null));
}

describe('sign-out during account deletion', () => {
  beforeEach(() => {
    clearKeys.mockClear();
    authCallbacks.length = 0;
    localStorage.clear();
    sessionStorage.clear();
    location = { href: 'http://localhost/account', pathname: '/account' };
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: location,
    });
  });

  afterEach(() => {
    sessionStorage.clear();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: realLocation,
    });
  });

  it('stays on the page and still clears the keys', async () => {
    sessionStorage.setItem('account_deletion_in_progress', 'true');

    await signedOut();

    expect(location.href).toBe('http://localhost/account');
    await waitFor(() => expect(clearKeys).toHaveBeenCalledTimes(1));
  });

  it('still sends a sign-out from another tab home', async () => {
    await signedOut();

    expect(location.href).not.toBe('http://localhost/account');
    expect(clearKeys).not.toHaveBeenCalled();
  });
});
