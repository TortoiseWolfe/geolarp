/**
 * Contract tests for stripe-webhook (#196): the real function, events signed with
 * a throwaway secret, rows checked in the local stack. No Stripe account.
 *
 * Run by scripts/ci/test-edge-functions.sh.
 */

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import {
  createIntent,
  createUser,
  insertRow,
  localStack,
  rows,
  withFunction,
  type Row,
} from '../_shared/function-harness.ts';

const SECRET = 'throwaway-webhook-signing-value';

/** Stripe's scheme: HMAC-SHA256 over "<time>.<body>". */
async function sign(body: string): Promise<string> {
  const t = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${t}.${body}`)
  );
  const hex = Array.from(new Uint8Array(mac), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  return `t=${t},v1=${hex}`;
}

type Send = (
  body: string,
  signature?: string | null
) => Promise<{ status: number; json: Row }>;

function contract(
  name: string,
  run: (send: Send) => Promise<void>,
  { needsDb = true } = {}
) {
  Deno.test(name, async () => {
    // Only the cases that stop at the signature check run without a stack.
    const stack = needsDb
      ? localStack()
      : { url: 'http://127.0.0.1:9', key: 'unused' };
    await withFunction(
      import.meta.url,
      {
        SUPABASE_URL: stack.url,
        SUPABASE_SERVICE_ROLE_KEY: stack.key,
        STRIPE_SECRET_KEY: 'unused-by-webhooks',
        STRIPE_WEBHOOK_SECRET: SECRET,
      },
      (url) =>
        run(async (body, signature) => {
          const header = signature === undefined ? await sign(body) : signature;
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(header === null ? {} : { 'stripe-signature': header }),
            },
            body,
          });
          return { status: res.status, json: await res.json() };
        })
    );
  });
}

function event(type: string, object: Row, id = `evt_${crypto.randomUUID()}`) {
  return { id, object: 'event', type, data: { object } };
}

function paymentSucceeded(intent: Row) {
  return event('payment_intent.succeeded', {
    id: `pi_${crypto.randomUUID()}`,
    amount: intent.amount,
    currency: intent.currency,
    metadata: { intent_id: intent.id },
  });
}

function subscription(
  user: { id: string; email: string },
  over: Row = {}
): Row {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: `sub_${crypto.randomUUID()}`,
    status: 'active',
    cancel_at_period_end: false,
    canceled_at: null,
    metadata: { template_user_id: user.id, customer_email: user.email },
    items: {
      data: [
        {
          price: { unit_amount: 900, recurring: { interval: 'month' } },
          current_period_start: now,
          current_period_end: now + 30 * 86400,
        },
      ],
    },
    ...over,
  };
}

const theSubscription = async (id: string) => {
  const found = await rows('subscriptions', 'provider_subscription_id', id);
  assertEquals(found.length, 1);
  return found[0];
};

// Signature verification

contract(
  'should reject invalid signature',
  async (send) => {
    const body = JSON.stringify(event('payment_intent.succeeded', {}));
    const res = await send(body, 'invalid_signature');
    assertEquals(res.status, 400);
    assertStringIncludes(res.json.error, 'signature');
  },
  { needsDb: false }
);

contract(
  'should reject missing signature header',
  async (send) => {
    const res = await send(JSON.stringify({ id: 'evt' }), null);
    assertEquals(res.status, 400);
    assertStringIncludes(res.json.error, 'stripe-signature');
  },
  { needsDb: false }
);

// Event handling

contract('should handle payment_intent.succeeded event', async (send) => {
  const intent = await createIntent();
  const res = await send(JSON.stringify(paymentSucceeded(intent)));
  assertEquals(res.status, 200);
  assertEquals(res.json.processed.handled, true);
});

contract('should handle checkout.session.completed event', async (send) => {
  const intent = await createIntent();
  const transaction = `pi_${crypto.randomUUID()}`;
  const res = await send(
    JSON.stringify(
      event('checkout.session.completed', {
        id: `cs_${crypto.randomUUID()}`,
        mode: 'payment',
        metadata: { intent_id: intent.id },
        payment_intent: transaction,
        payment_status: 'paid',
        amount_total: intent.amount,
        currency: 'usd',
      })
    )
  );
  assertEquals(res.status, 200);
  const [result] = await rows('payment_results', 'intent_id', intent.id);
  assertEquals(result.status, 'succeeded');
  assertEquals(result.transaction_id, transaction);
  assertEquals(result.charged_amount, intent.amount);
});

contract('should handle customer.subscription.created event', async (send) => {
  const sub = subscription(await createUser());
  const res = await send(
    JSON.stringify(event('customer.subscription.created', sub))
  );
  assertEquals(res.status, 200);
  const row = await theSubscription(sub.id);
  assertEquals(row.status, 'active');
  assertEquals(row.plan_amount, 900);
  assertEquals(row.plan_interval, 'month');
  assert(row.next_billing_date);
});

contract('should handle customer.subscription.updated event', async (send) => {
  const sub = subscription(await createUser());
  await send(JSON.stringify(event('customer.subscription.created', sub)));
  const res = await send(
    JSON.stringify(
      event('customer.subscription.updated', {
        ...sub,
        cancel_at_period_end: true,
        canceled_at: Math.floor(Date.now() / 1000),
      })
    )
  );
  assertEquals(res.status, 200);
  // Cancelled at period end is still live until the period ends (#242).
  const row = await theSubscription(sub.id);
  assertEquals(row.status, 'canceling');
  assertEquals(row.next_billing_date, null);
});

contract('should handle invoice.payment_failed event', async (send) => {
  const sub = subscription(await createUser());
  await send(JSON.stringify(event('customer.subscription.created', sub)));
  const res = await send(
    JSON.stringify(
      event('invoice.payment_failed', {
        id: `in_${crypto.randomUUID()}`,
        subscription: sub.id,
      })
    )
  );
  assertEquals(res.status, 200);
  const row = await theSubscription(sub.id);
  assertEquals(row.status, 'grace_period');
  assertEquals(row.failed_payment_count, 1);
  assert(row.grace_period_expires);
});

// Idempotency

contract('should not process duplicate events', async (send) => {
  const intent = await createIntent();
  const body = JSON.stringify(paymentSucceeded(intent));
  await send(body);
  await send(body);
  const found = await rows('payment_results', 'intent_id', intent.id);
  assertEquals(found.length, 1);
});

contract('should return success for already processed events', async (send) => {
  const body = JSON.stringify(paymentSucceeded(await createIntent()));
  await send(body);
  const again = await send(body);
  assertEquals(again.status, 200);
  assertEquals(again.json.message, 'Event already processed');
});

// Database integration

contract(
  'should create payment_result record for successful payment',
  async (send) => {
    const intent = await createIntent();
    const sent = paymentSucceeded(intent);
    await send(JSON.stringify(sent));
    const [result] = await rows('payment_results', 'intent_id', intent.id);
    assertEquals(result.provider, 'stripe');
    assertEquals(result.status, 'succeeded');
    assertEquals(result.transaction_id, sent.data.object.id);
    assertEquals(result.charged_amount, intent.amount);
    assertEquals(result.webhook_verified, true);
  }
);

contract('should create webhook_event record', async (send) => {
  const intent = await createIntent();
  const sent = paymentSucceeded(intent);
  await send(JSON.stringify(sent));
  const [stored] = await rows('webhook_events', 'provider_event_id', sent.id);
  const [result] = await rows('payment_results', 'intent_id', intent.id);
  assertEquals(stored.provider, 'stripe');
  assertEquals(stored.signature_verified, true);
  assertEquals(stored.processed, true);
  assertEquals(stored.related_payment_id, result.id);
});

contract(
  'should update subscription record for subscription events',
  async (send) => {
    const user = await createUser();
    const sub = subscription(user);
    await insertRow('subscriptions', {
      template_user_id: user.id,
      provider: 'stripe',
      provider_subscription_id: sub.id,
      customer_email: user.email,
      plan_amount: 900,
      plan_interval: 'month',
      status: 'active',
    });
    const res = await send(
      JSON.stringify(event('customer.subscription.deleted', sub))
    );
    assertEquals(res.status, 200);
    const row = await theSubscription(sub.id);
    assertEquals(row.status, 'canceled');
    assert(row.canceled_at);
  }
);

// Error handling

contract(
  'should return 400 for malformed JSON',
  async (send) => {
    // Properly signed, so it is the parse that refuses it.
    const res = await send('invalid json{');
    assertEquals(res.status, 400);
  },
  { needsDb: false }
);

// The TDD placeholder for this expected a 400. Stripe retries, and in the end
// disables, an endpoint that refuses events it merely does not use, so the
// function acknowledges them and this holds it to that.
contract(
  'should acknowledge and ignore unsupported event types',
  async (send) => {
    const sent = event('charge.refund.updated', { id: 're_1' });
    const res = await send(JSON.stringify(sent));
    assertEquals(res.status, 200);
    assertEquals(res.json.processed.handled, false);
  }
);
