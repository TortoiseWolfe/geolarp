/**
 * Contract tests for send-payment-email (#196): the real function, with Resend
 * stubbed. No mail leaves the machine and no database is needed.
 *
 * Run by scripts/ci/test-edge-functions.sh.
 */

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import {
  withFunction,
  withStub,
  type Recorded,
  type Row,
} from '../_shared/function-harness.ts';

const SERVICE_KEY = 'throwaway-service-key';

type Send = (
  body: Row | string,
  options?: { auth?: boolean }
) => Promise<{ status: number; json: Row }>;

function contract(
  name: string,
  run: (send: Send, mail: Recorded[]) => Promise<void>,
  { resendStatus = 200 } = {}
) {
  Deno.test(name, async () => {
    await withStub(
      () => ({
        status: resendStatus,
        body:
          resendStatus === 200
            ? { id: 'stub-email-id' }
            : { message: 'stubbed provider failure' },
      }),
      (resendUrl, mail) =>
        withFunction(
          import.meta.url,
          {
            SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
            RESEND_API_KEY: 'stub-value',
            TEST_RESEND_BASE: resendUrl,
          },
          (url) =>
            run(async (body, { auth = true } = {}) => {
              const res = await fetch(url, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(auth ? { Authorization: `Bearer ${SERVICE_KEY}` } : {}),
                },
                body: typeof body === 'string' ? body : JSON.stringify(body),
              });
              return { status: res.status, json: await res.json() };
            }, mail)
        )
    );
  });
}

const message = (type: string, data: Row = {}) => ({
  type,
  recipient: 'customer@example.com',
  data: { amount: 1000, currency: 'usd', ...data },
});

const sentMail = (mail: Recorded[]): Row => {
  assertEquals(mail.length, 1);
  assertEquals(mail[0].path, '/emails');
  return JSON.parse(mail[0].body);
};

/** Sends one type and returns what Resend was handed. */
async function delivered(
  send: Send,
  mail: Recorded[],
  type: string,
  data: Row = {}
): Promise<Row> {
  const res = await send(message(type, data));
  assertEquals(res.status, 200);
  assertEquals(res.json, { sent: true, email_id: 'stub-email-id' });
  return sentMail(mail);
}

// Authentication

contract('should reject requests without authorization', async (send, mail) => {
  const res = await send(message('payment_success'), { auth: false });
  assertEquals(res.status, 401);
  assertEquals(mail.length, 0);
});

contract('should accept requests with service role key', async (send, mail) => {
  const res = await send(message('payment_success'));
  assertEquals(res.status, 200);
  assertEquals(mail.length, 1);
});

// Payment success

contract('should send payment success email', async (send, mail) => {
  const sent = await delivered(send, mail, 'payment_success');
  assertEquals(sent.to, ['customer@example.com']);
  assertEquals(sent.subject, 'Payment Successful');
});

contract('should include transaction details in email', async (send, mail) => {
  const sent = await delivered(send, mail, 'payment_success', {
    product_name: 'Landing page',
    order_id: 'order-123',
  });
  for (const part of [sent.html, sent.text]) {
    assertStringIncludes(part, '$10.00');
    assertStringIncludes(part, 'Landing page');
    assertStringIncludes(part, 'order-123');
  }
});

contract('should support multiple currencies', async (send, mail) => {
  const shown: Record<string, string> = {
    eur: '€10.00',
    gbp: '£10.00',
    cad: '10.00 CAD',
  };
  for (const [currency, amount] of Object.entries(shown)) {
    mail.length = 0;
    const sent = await delivered(send, mail, 'payment_success', { currency });
    assertStringIncludes(sent.text, amount);
  }
});

// Payment failure

contract('should send payment failure email', async (send, mail) => {
  const sent = await delivered(send, mail, 'payment_failure');
  assertEquals(sent.subject, 'Payment Failed');
});

contract('should include error message in email', async (send, mail) => {
  const sent = await delivered(send, mail, 'payment_failure', {
    error: 'Your card was declined <b>',
  });
  assertStringIncludes(sent.text, 'Your card was declined <b>');
  // Provider text is escaped in the HTML part.
  assertStringIncludes(sent.html, 'Your card was declined &lt;b&gt;');
});

// Subscriptions

contract('should send subscription created email', async (send, mail) => {
  const sent = await delivered(send, mail, 'subscription_created', {
    interval: 'month',
  });
  assertEquals(sent.subject, 'Subscription Activated');
  assertStringIncludes(sent.text, 'every month');
});

contract('should send subscription renewal email', async (send, mail) => {
  const sent = await delivered(send, mail, 'subscription_renewal');
  assertEquals(sent.subject, 'Subscription Renewed');
  assertStringIncludes(sent.text, '$10.00');
});

contract('should send subscription canceled email', async (send, mail) => {
  const sent = await delivered(send, mail, 'subscription_canceled');
  assertEquals(sent.subject, 'Subscription Cancelled');
  assertStringIncludes(sent.text, 'has been cancelled');
});

contract('should send payment failed retry email', async (send, mail) => {
  const sent = await delivered(send, mail, 'payment_retry_failed');
  assertEquals(sent.subject, 'Payment Retry Failed');
  assertStringIncludes(sent.text, 'did not go through');
});

contract('should send grace period warning email', async (send, mail) => {
  const sent = await delivered(send, mail, 'grace_period_warning', {
    grace_period_expires: '2027-01-07',
  });
  assertEquals(sent.subject, 'Your Subscription Is About to End');
  assertStringIncludes(sent.text, '2027-01-07');
});

// Validation

contract('should reject invalid email addresses', async (send, mail) => {
  const res = await send({
    ...message('payment_success'),
    recipient: 'not-an-address',
  });
  assertEquals(res.status, 400);
  assertEquals(mail.length, 0);
});

contract('should reject missing required fields', async (send, mail) => {
  const whole: Row = message('payment_success');
  for (const field of ['type', 'recipient', 'data']) {
    const res = await send({ ...whole, [field]: undefined });
    assertEquals(res.status, 400);
    assertStringIncludes(res.json.error, 'Missing required fields');
  }
  assertEquals(mail.length, 0);
});

contract('should reject unsupported email types', async (send, mail) => {
  // "toString" is here because a plain object lookup would accept it.
  for (const type of ['newsletter', 'toString']) {
    const res = await send(message(type));
    assertEquals(res.status, 400);
    assertStringIncludes(res.json.error, 'Unsupported email type');
  }
  assertEquals(mail.length, 0);
});

// Errors

contract('should return 400 for malformed JSON', async (send, mail) => {
  const res = await send('invalid json{');
  assertEquals(res.status, 400);
  assertEquals(mail.length, 0);
});

contract(
  'should handle Resend API failures gracefully',
  async (send, mail) => {
    const res = await send(message('payment_success'));
    assertEquals(res.status, 500);
    assertEquals(res.json.error, 'Failed to send email');
    assert(mail.length === 1);
  },
  { resendStatus: 422 }
);
