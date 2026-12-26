/**
 * Account deletion of a PAYING account (#221).
 *
 * A running subscription refuses the deletion. Once it is cancelled the account
 * goes, the payment records stay (amounts, dates, provider ids) with the
 * personal details blanked, and a second paying account is not touched.
 *
 * API only: it calls the `delete-account` Edge Function with a real session.
 */

import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getAdminClient,
  seedIsolatedSubscription,
  deleteTestUser,
  type IsolatedSubscription,
} from '../utils/test-user-factory';

interface Records {
  intentId: string;
  resultId: string;
  orderId: string;
  eventIds: string[];
  filePath: string;
}

async function one(
  admin: SupabaseClient,
  table: string,
  row: Record<string, unknown>
): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .insert(row)
    .select('id')
    .single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}

/** One row in every payment table, plus an intake file, for one account. */
async function seedRecords(
  admin: SupabaseClient,
  fixture: IsolatedSubscription
): Promise<Records> {
  const { id: userId, email } = fixture.user;

  const intentId = await one(admin, 'payment_intents', {
    template_user_id: userId,
    amount: 5000,
    type: 'one_time',
    customer_email: email,
    metadata: { name: 'Pat Example' },
  });
  const resultId = await one(admin, 'payment_results', {
    intent_id: intentId,
    provider: 'stripe',
    transaction_id: `txn_${userId}`,
    status: 'failed',
    error_message: `Card declined for ${email}`,
  });

  const { data: product, error: productError } = await admin
    .from('products')
    .select('id')
    .limit(1)
    .single();
  if (productError) throw new Error(`products: ${productError.message}`);
  const orderId = await one(admin, 'orders', {
    intent_id: intentId,
    product_id: product.id,
    buyer_user_id: userId,
    buyer_email: email,
    amount_charged: 5000,
    intake_data: { phone: '555-0100' },
    fulfillment_notes: 'Call Pat',
  });

  // Linked to the subscription, linked to the payment, and linked to neither.
  const links = [
    { related_subscription_id: fixture.subscriptionId },
    { related_payment_id: resultId },
    {},
  ];
  const eventIds: string[] = [];
  for (const [index, link] of links.entries()) {
    eventIds.push(
      await one(admin, 'webhook_events', {
        provider: 'stripe',
        provider_event_id: `evt_${userId}_${index}`,
        event_type: 'invoice.payment_failed',
        event_data: { customer_email: email },
        signature: 'test',
        ...link,
      })
    );
  }

  const filePath = `${userId}/have.png`;
  const { error: uploadError } = await admin.storage
    .from('intake-uploads')
    .upload(filePath, Buffer.from('test'), { contentType: 'image/png' });
  if (uploadError) throw new Error(`intake: ${uploadError.message}`);

  return { intentId, resultId, orderId, eventIds, filePath };
}

/** Every payment row of one account, read back by id so detached rows show. */
async function readRecords(
  admin: SupabaseClient,
  fixture: IsolatedSubscription,
  records: Records
) {
  const read = async (table: string, ids: string[]) => {
    const { data, error } = await admin
      .from(table)
      .select('*')
      .in('id', ids)
      .order('id');
    if (error) throw new Error(`${table}: ${error.message}`);
    return data as Record<string, unknown>[];
  };
  const { data: files, error: listError } = await admin.storage
    .from('intake-uploads')
    .list(fixture.user.id);
  if (listError) throw new Error(`intake: ${listError.message}`);

  return {
    subscriptions: await read('subscriptions', [fixture.subscriptionId]),
    intents: await read('payment_intents', [records.intentId]),
    results: await read('payment_results', [records.resultId]),
    orders: await read('orders', [records.orderId]),
    events: await read('webhook_events', records.eventIds),
    files: (files ?? []).map((f) => f.name),
  };
}

/** Removes by id: a deleted account's rows no longer carry its user id. */
async function cleanUp(
  admin: SupabaseClient,
  fixture: IsolatedSubscription | null,
  records: Records | null
) {
  if (!fixture) return;
  if (records) {
    await admin.from('webhook_events').delete().in('id', records.eventIds);
    await admin.from('orders').delete().eq('id', records.orderId);
    await admin.from('payment_intents').delete().eq('id', records.intentId);
    await admin.storage.from('intake-uploads').remove([records.filePath]);
  }
  await admin.from('subscriptions').delete().eq('id', fixture.subscriptionId);
  await deleteTestUser(fixture.user.id);
}

test.describe('Deleting a paying account', () => {
  test.describe.configure({ timeout: 90000 });

  test(
    'is refused while a subscription runs, then keeps blanked records and leaves others alone',
    { tag: '@needs-fn-delete-account' },
    async () => {
      const admin = getAdminClient();
      test.skip(!admin, 'SUPABASE_SERVICE_ROLE_KEY not configured');
      if (!admin) return;

      let leaver: IsolatedSubscription | null = null;
      let stayer: IsolatedSubscription | null = null;
      let leaverRecords: Records | null = null;
      let stayerRecords: Records | null = null;
      try {
        leaver = await seedIsolatedSubscription('active', {
          prefix: 'iso-leave',
        });
        stayer = await seedIsolatedSubscription('active', {
          prefix: 'iso-stay',
        });
        if (!leaver || !stayer) throw new Error('Could not seed accounts');
        const leaverId = leaver.user.id;
        const token = leaver.session.access_token;
        leaverRecords = await seedRecords(admin, leaver);
        stayerRecords = await seedRecords(admin, stayer);

        const before = await readRecords(admin, leaver, leaverRecords);
        const control = await readRecords(admin, stayer, stayerRecords);
        const deleteAccount = () =>
          admin.functions.invoke('delete-account', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });

        const refused = await deleteAccount();
        const reply = refused.error?.context as Response | undefined;
        expect(reply?.status).toBe(409);
        expect((await reply?.json())?.error).toMatch(/Cancel it first/);
        expect(await readRecords(admin, leaver, leaverRecords)).toEqual(before);
        expect(
          (await admin.auth.admin.getUserById(leaverId)).data.user
        ).not.toBeNull();

        const { error: cancelError } = await admin
          .from('subscriptions')
          .update({ status: 'canceled' })
          .eq('id', leaver.subscriptionId);
        expect(cancelError).toBeNull();

        const deleted = await deleteAccount();
        expect(deleted.error).toBeNull();
        expect(deleted.data).toEqual({ success: true });
        expect(
          (await admin.auth.admin.getUserById(leaverId)).data.user
        ).toBeNull();

        const after = await readRecords(admin, leaver, leaverRecords);
        expect(after.subscriptions).toMatchObject([
          {
            template_user_id: null,
            customer_email: '[deleted]',
            plan_amount: 999,
          },
        ]);
        expect(after.intents).toMatchObject([
          {
            template_user_id: null,
            customer_email: '[deleted]',
            metadata: {},
            amount: 5000,
          },
        ]);
        expect(after.results).toMatchObject([
          { error_message: null, transaction_id: `txn_${leaverId}` },
        ]);
        expect(after.orders).toMatchObject([
          {
            buyer_user_id: null,
            buyer_email: '[deleted]',
            intake_data: {},
            fulfillment_notes: null,
            amount_charged: 5000,
          },
        ]);
        expect(after.events.map((e) => e.event_data)).toEqual([{}, {}, {}]);
        expect(after.files).toEqual([]);

        expect(await readRecords(admin, stayer, stayerRecords)).toEqual(
          control
        );
      } finally {
        await cleanUp(admin, leaver, leaverRecords);
        await cleanUp(admin, stayer, stayerRecords);
      }
    }
  );
});
