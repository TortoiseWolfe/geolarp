/**
 * Contract tests for paypal-webhook (#196): the real function, PayPal's two
 * endpoints stubbed (the stub decides whether a signature is good), rows checked
 * in the local stack. No PayPal account.
 *
 * Run by scripts/ci/test-edge-functions.sh.
 */

import {
  assert,
  assertEquals,
} from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import {
  createIntent,
  createUser,
  insertRow,
  localStack,
  rows,
  withFunction,
  withStub,
  type Recorded,
  type Row,
} from '../_shared/function-harness.ts';

type Send = (
  body: string,
  options?: { headers?: boolean }
) => Promise<{ status: number; json: Row }>;

const VERIFY_HEADERS = {
  'paypal-transmission-id': 'transmission',
  'paypal-transmission-time': '2026-01-01T00:00:00Z',
  'paypal-transmission-sig': 'signature',
  'paypal-cert-url': 'https://api.paypal.com/cert',
  'paypal-auth-algo': 'SHA256withRSA',
};

function contract(
  name: string,
  run: (send: Send, paypal: Recorded[]) => Promise<void>,
  { needsDb = true, verdict = 'SUCCESS' } = {}
) {
  Deno.test(name, async () => {
    // Only the cases that stop before the database run without a stack.
    const stack = needsDb
      ? localStack()
      : { url: 'http://127.0.0.1:9', key: 'unused' };
    await withStub(
      (path) => ({
        body: path.endsWith('/oauth2/token')
          ? { access_token: 'stub-access' }
          : { verification_status: verdict },
      }),
      (paypalUrl, calls) =>
        withFunction(
          import.meta.url,
          {
            SUPABASE_URL: stack.url,
            SUPABASE_SERVICE_ROLE_KEY: stack.key,
            PAYPAL_API_BASE: paypalUrl,
            PAYPAL_CLIENT_ID: 'stub-client',
            PAYPAL_CLIENT_SECRET: 'stub-value',
            PAYPAL_WEBHOOK_ID: 'stub-webhook',
          },
          (url) =>
            run(async (body, { headers = true } = {}) => {
              const res = await fetch(url, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(headers ? VERIFY_HEADERS : {}),
                },
                body,
              });
              return { status: res.status, json: await res.json() };
            }, calls)
        )
    );
  });
}

function event(event_type: string, resource: Row) {
  return { id: `WH-${crypto.randomUUID()}`, event_type, resource };
}

function captureCompleted(intent: Row) {
  return event('PAYMENT.CAPTURE.COMPLETED', {
    id: `CAPTURE-${crypto.randomUUID()}`,
    custom_id: intent.id,
    amount: { value: '25.00', currency_code: 'USD' },
  });
}

/** A catalog plan, a subscriber, and the resource PayPal would send for them. */
async function subscriber(status = 'ACTIVE') {
  const planId = `P-${crypto.randomUUID()}`;
  await insertRow('products', {
    id: `fn-${crypto.randomUUID()}`,
    lane: 'product',
    name: 'Function test plan',
    amount: 900,
    type: 'recurring',
    interval: 'year',
    paypal_plan_id: planId,
    active: false,
  });
  const user = await createUser();
  // The shape PayPal sends: the plan is named, no interval, and before the
  // first charge there is no last_payment.
  const resource: Row = {
    id: `I-${crypto.randomUUID()}`,
    plan_id: planId,
    status,
    custom_id: user.id,
    subscriber: { email_address: user.email },
    billing_info: {
      cycle_executions: [{ tenure_type: 'REGULAR', sequence: 1 }],
      next_billing_time: '2027-01-01T00:00:00Z',
    },
  };
  return { user, resource };
}

const found = (resource: Row) =>
  rows('subscriptions', 'provider_subscription_id', resource.id);

// Not one of the placeholders: a status change must not depend on the catalog.
contract(
  'should suspend a subscription whose plan left the catalog',
  async (send) => {
    const { resource } = await subscriber();
    await send(
      JSON.stringify(event('BILLING.SUBSCRIPTION.ACTIVATED', resource))
    );
    const res = await send(
      JSON.stringify(
        event('BILLING.SUBSCRIPTION.UPDATED', {
          ...resource,
          plan_id: 'P-RETIRED',
          status: 'SUSPENDED',
        })
      )
    );
    assertEquals(res.status, 200);
    const [row] = await found(resource);
    assertEquals(row.status, 'past_due');
    assertEquals(row.plan_amount, 900);
    assertEquals(row.plan_interval, 'year');
  }
);

// Signature verification

contract(
  'should reject invalid signature',
  async (send, paypal) => {
    const res = await send(
      JSON.stringify(event('PAYMENT.CAPTURE.COMPLETED', { id: 'C-1' }))
    );
    assertEquals(res.status, 400);
    assertEquals(res.json.error, 'Invalid PayPal signature');
    assertEquals(
      paypal.at(-1)?.path,
      '/v1/notifications/verify-webhook-signature'
    );
  },
  { needsDb: false, verdict: 'FAILURE' }
);

contract(
  'should reject missing verification headers',
  async (send, paypal) => {
    const res = await send(JSON.stringify({ id: 'WH' }), { headers: false });
    assertEquals(res.status, 400);
    assertEquals(paypal.length, 0);
  },
  { needsDb: false }
);

// Event handling

contract('should handle PAYMENT.CAPTURE.COMPLETED event', async (send) => {
  const intent = await createIntent();
  // create-paypal-order leaves a pending row; the webhook completes that one.
  await insertRow('payment_results', {
    intent_id: intent.id,
    provider: 'paypal',
    transaction_id: 'ORDER-1',
    status: 'pending',
  });
  const res = await send(JSON.stringify(captureCompleted(intent)));
  assertEquals(res.status, 200);
  const results = await rows('payment_results', 'intent_id', intent.id);
  assertEquals(results.length, 1);
  assertEquals(results[0].status, 'succeeded');
  assertEquals(results[0].charged_amount, 2500);
});

contract('should handle BILLING.SUBSCRIPTION.CREATED event', async (send) => {
  const { resource } = await subscriber('APPROVAL_PENDING');
  const res = await send(
    JSON.stringify(event('BILLING.SUBSCRIPTION.CREATED', resource))
  );
  assertEquals(res.status, 200);
  assertEquals(res.json.processed.reason, 'not_yet_active_not_persisted');
  assertEquals((await found(resource)).length, 0);
});

contract('should handle BILLING.SUBSCRIPTION.ACTIVATED event', async (send) => {
  const { resource } = await subscriber();
  const res = await send(
    JSON.stringify(event('BILLING.SUBSCRIPTION.ACTIVATED', resource))
  );
  assertEquals(res.status, 200);
  const [row] = await found(resource);
  assertEquals(row.status, 'active');
  assertEquals(row.plan_amount, 900);
  assertEquals(row.plan_interval, 'year');
});

contract('should handle BILLING.SUBSCRIPTION.UPDATED event', async (send) => {
  const { resource } = await subscriber();
  await send(JSON.stringify(event('BILLING.SUBSCRIPTION.ACTIVATED', resource)));
  const res = await send(
    JSON.stringify(
      event('BILLING.SUBSCRIPTION.UPDATED', {
        ...resource,
        status: 'SUSPENDED',
      })
    )
  );
  assertEquals(res.status, 200);
  const [row] = await found(resource);
  assertEquals(row.status, 'past_due');
});

contract('should handle BILLING.SUBSCRIPTION.CANCELLED event', async (send) => {
  const { resource } = await subscriber();
  await send(JSON.stringify(event('BILLING.SUBSCRIPTION.ACTIVATED', resource)));
  const res = await send(
    JSON.stringify(
      event('BILLING.SUBSCRIPTION.CANCELLED', {
        ...resource,
        status: 'CANCELLED',
      })
    )
  );
  assertEquals(res.status, 200);
  const [row] = await found(resource);
  assertEquals(row.status, 'canceled');
  assert(row.canceled_at);
});

contract('should handle PAYMENT.SALE.COMPLETED event', async (send) => {
  // A subscription renewal. It has no payment intent, and payment_results
  // requires one, so it is stored and acknowledged and no payment row is made.
  const user = await createUser();
  const sent = event('PAYMENT.SALE.COMPLETED', {
    id: `SALE-${crypto.randomUUID()}`,
    custom: user.id,
    billing_agreement_id: 'I-RENEWAL',
    amount: { total: '9.00', currency: 'USD' },
    state: 'completed',
  });
  const res = await send(JSON.stringify(sent));
  assertEquals(res.status, 200);
  assertEquals(res.json.processed.handled, false);
  const [stored] = await rows('webhook_events', 'provider_event_id', sent.id);
  assertEquals(stored.processed, true);
  assertEquals(stored.related_payment_id, null);
});

// Idempotency

contract('should not process duplicate webhooks', async (send) => {
  const intent = await createIntent();
  const body = JSON.stringify(captureCompleted(intent));
  await send(body);
  await send(body);
  const results = await rows('payment_results', 'intent_id', intent.id);
  assertEquals(results.length, 1);
});

contract(
  'should return success for already processed webhooks',
  async (send) => {
    const body = JSON.stringify(captureCompleted(await createIntent()));
    await send(body);
    const again = await send(body);
    assertEquals(again.status, 200);
    assertEquals(again.json.message, 'Event already processed');
  }
);

// Database integration

contract(
  'should create payment_result record for completed payment',
  async (send) => {
    const intent = await createIntent();
    const sent = captureCompleted(intent);
    await send(JSON.stringify(sent));
    const [result] = await rows('payment_results', 'intent_id', intent.id);
    assertEquals(result.provider, 'paypal');
    assertEquals(result.status, 'succeeded');
    assertEquals(result.transaction_id, sent.resource.id);
    assertEquals(result.charged_currency, 'usd');
    assertEquals(result.webhook_verified, true);
  }
);

contract('should create webhook_event record', async (send) => {
  const intent = await createIntent();
  const sent = captureCompleted(intent);
  await send(JSON.stringify(sent));
  const [stored] = await rows('webhook_events', 'provider_event_id', sent.id);
  const [result] = await rows('payment_results', 'intent_id', intent.id);
  assertEquals(stored.provider, 'paypal');
  assertEquals(stored.signature_verified, true);
  assertEquals(stored.processed, true);
  assertEquals(stored.related_payment_id, result.id);
});

contract('should create/update subscription record', async (send) => {
  const { user, resource } = await subscriber();
  await send(JSON.stringify(event('BILLING.SUBSCRIPTION.ACTIVATED', resource)));
  const charged = {
    ...resource,
    billing_info: {
      ...resource.billing_info,
      last_payment: {
        amount: { value: '12.50' },
        time: '2026-12-01T00:00:00Z',
      },
    },
  };
  await send(JSON.stringify(event('BILLING.SUBSCRIPTION.UPDATED', charged)));
  const all = await found(resource);
  assertEquals(all.length, 1);
  assertEquals(all[0].template_user_id, user.id);
  assertEquals(all[0].plan_amount, 1250);
  assertEquals(all[0].current_period_start, '2026-12-01');
});

// Error handling

contract(
  'should return 400 for malformed JSON',
  async (send) => {
    const res = await send('invalid json{');
    assertEquals(res.status, 400);
  },
  { needsDb: false }
);

// The TDD placeholder for this expected a 400. PayPal retries events that are
// refused, so the function acknowledges the ones it does not use.
contract(
  'should acknowledge and ignore unsupported event types',
  async (send) => {
    const res = await send(
      JSON.stringify(event('CUSTOMER.DISPUTE.CREATED', { id: 'D-1' }))
    );
    assertEquals(res.status, 200);
    assertEquals(res.json.processed.handled, false);
  }
);
