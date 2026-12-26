/**
 * Who is in a 1-to-1 chat cannot be changed by a signed-in user (#221).
 *
 * The UPDATE policy only asks that the caller be one of the two sides, so
 * without `guard_direct_chat_departure()` a member could swap the other person
 * for a third one, or fill the side left empty by a deleted account.
 *
 * Runs against a live Supabase instance (local or cloud).
 *
 * @module tests/rls/conversation-participants-guard.test
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createAuthenticatedClient,
  createServiceClient,
  createTestUser,
  deleteTestUser,
  hasRlsTestEnvironment,
  RLS_SKIP_REASON,
  type TestUser,
} from '../fixtures/test-users';
import type { SupabaseClient } from '@supabase/supabase-js';

const PASSWORD = 'Guard221-Password!';
const GUARD = /only account deletion can change who is in/;

describe.skipIf(!hasRlsTestEnvironment())(
  `#221 one-to-one participant guard [${RLS_SKIP_REASON}]`,
  () => {
    const svc = createServiceClient();
    let survivor: TestUser;
    let partner: TestUser;
    let stranger: TestUser;
    let survivorClient: SupabaseClient;
    let conversationId: string;
    let partnerColumn: 'participant_1_id' | 'participant_2_id';

    beforeAll(async () => {
      survivor = await createTestUser(
        'guard221-survivor@geolarp.test',
        PASSWORD
      );
      partner = await createTestUser('guard221-partner@geolarp.test', PASSWORD);
      stranger = await createTestUser(
        'guard221-stranger@geolarp.test',
        PASSWORD
      );

      const [p1, p2] = [survivor.id, partner.id].sort();
      partnerColumn =
        p1 === partner.id ? 'participant_1_id' : 'participant_2_id';
      const { data, error } = await svc
        .from('conversations')
        .insert({
          participant_1_id: p1,
          participant_2_id: p2,
          is_group: false,
        })
        .select('id')
        .single();
      if (error) throw new Error(error.message);
      conversationId = data.id;

      survivorClient = await createAuthenticatedClient(
        'guard221-survivor@geolarp.test',
        PASSWORD
      );
    }, 60_000);

    afterAll(async () => {
      await svc.from('conversations').delete().eq('id', conversationId);
      for (const user of [survivor, partner, stranger]) {
        if (user) await deleteTestUser(user.id).catch(() => {});
      }
    });

    async function otherSide(): Promise<string | null> {
      const { data, error } = await svc
        .from('conversations')
        .select('participant_1_id, participant_2_id')
        .eq('id', conversationId)
        .single();
      if (error) throw new Error(error.message);
      return data[partnerColumn];
    }

    const putStrangerIn = () =>
      survivorClient
        .from('conversations')
        .update({ [partnerColumn]: stranger.id })
        .eq('id', conversationId);

    it('refuses swapping the other person for a third one', async () => {
      const { error } = await putStrangerIn();
      expect(error?.message).toMatch(GUARD);
      expect(await otherSide()).toBe(partner.id);
    });

    it('refuses filling the side a deleted account left empty', async () => {
      const { error: deleteError } = await svc.auth.admin.deleteUser(
        partner.id
      );
      expect(deleteError).toBeNull();
      expect(await otherSide()).toBeNull();

      const { error } = await putStrangerIn();
      expect(error?.message).toMatch(GUARD);
      expect(await otherSide()).toBeNull();
    });

    it('still lets the survivor archive the chat', async () => {
      const column =
        partnerColumn === 'participant_1_id'
          ? 'archived_by_participant_2'
          : 'archived_by_participant_1';
      const { data, error } = await survivorClient
        .from('conversations')
        .update({ [column]: true })
        .eq('id', conversationId)
        .select(column)
        .single();
      expect(error).toBeNull();
      expect(data).toEqual({ [column]: true });
    });
  }
);
