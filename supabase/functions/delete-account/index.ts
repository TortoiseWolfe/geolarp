/**
 * delete-account Edge Function
 *
 * Permanently deletes the CALLING user's account: the `auth.users` row, and via
 * `ON DELETE CASCADE`, their profile and everything hanging off it.
 *
 * Fixes #859. Before this, deletion was attempted from the browser as
 * `.from('user_profiles').delete().eq('id', user.id)`. Two independent reasons that
 * could never work:
 *
 *   1. `user_profiles` has RLS enabled with policies for INSERT, SELECT and UPDATE and
 *      NO DELETE policy. RLS filtered the statement to zero rows and returned NO error,
 *      so the client read it as success, signed the user out and told them their account
 *      was permanently deleted. Nothing was deleted.
 *
 *   2. Even had it worked, it deletes the wrong end of the relationship.
 *      `user_profiles_id_fkey` has child `user_profiles` and parent `auth.users`, so the
 *      cascade runs auth.users -> user_profiles. Removing a profile row cannot remove an
 *      account, and a browser client cannot touch `auth.users` at all — that needs the
 *      service role, which must never reach the browser.
 *
 * REQUEST
 *   POST /functions/v1/delete-account
 *   Authorization: Bearer <user JWT>
 *   Body: none. Deliberately.
 *
 * RESPONSE
 *   200 OK: { success: true }
 *   401 Unauthorized: { error: string } (missing / invalid JWT)
 *   409 Conflict: { error: string } (a subscription is still running)
 *   500 Internal Server Error: { error: string }
 *
 * SECURITY MODEL
 *   - The account to delete is taken ONLY from the verified JWT. There is no user_id
 *     parameter and there must never be one: this endpoint holds the service role, so a
 *     caller-supplied id would let any authenticated user delete anyone.
 *   - The JWT is verified with the anon key (see _shared/auth.ts) before the service-role
 *     client is constructed.
 *   - `admin.deleteUser` and the file removal below are the only privileged writes,
 *     and both are scoped to that id (files live under a `<userId>/` folder).
 *   - Deletion is verified after the fact rather than trusted. The bug this replaces was
 *     precisely a delete that reported success while doing nothing, so reporting success
 *     without confirming it would repeat the defect in a new place.
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleCors, jsonResponse } from '../_shared/cors.ts';
import { getAuthenticatedUserId, UnauthorizedError } from '../_shared/auth.ts';

const supabaseUrl =
  Deno.env.get('SUPABASE_URL') ?? Deno.env.get('NEXT_PUBLIC_SUPABASE_URL')!;
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

/**
 * Stored files carry no foreign key to the account, so no cascade reaches them:
 * without this the deleted person's avatar stayed publicly downloadable.
 * Returns false if anything could not be removed.
 */
async function removeUserFiles(
  admin: ReturnType<typeof createClient>,
  bucket: string,
  folder: string
): Promise<boolean> {
  const files = admin.storage.from(bucket);
  // Removed objects drop out of the listing, so always read the first page. The
  // pass limit stops a file that will not delete from looping forever.
  for (let pass = 0; pass < 20; pass++) {
    const { data, error } = await files.list(folder, { limit: 100 });
    if (error) return false;
    if (!data?.length) return true;
    const paths: string[] = [];
    for (const entry of data) {
      const path = `${folder}/${entry.name}`;
      // A listing shows a subfolder as an entry with no id. The app writes none,
      // but the upload policy does not forbid them.
      if (entry.id) paths.push(path);
      else if (!(await removeUserFiles(admin, bucket, path))) return false;
    }
    if (paths.length) {
      const { error: removeError } = await files.remove(paths);
      if (removeError) return false;
    }
  }
  return false;
}

serve(async (req: Request) => {
  const preflight = handleCors(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Method not allowed' }, 405);
  }

  let userId: string;
  try {
    userId = await getAuthenticatedUserId(req);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return jsonResponse(req, { error: err.message }, 401);
    }
    return jsonResponse(
      req,
      { error: err instanceof Error ? err.message : 'Auth check failed' },
      500
    );
  }

  const admin = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // A subscription that will bill again blocks deletion: nothing here cancels it
  // at the provider, and a deleted person cannot sign in to do it. 'canceling'
  // is already cancelled and will not bill, so it does not block.
  const { count: running, error: runningError } = await admin
    .from('subscriptions')
    .select('id', { count: 'exact', head: true })
    .eq('template_user_id', userId)
    .in('status', ['active', 'past_due', 'grace_period']);
  if (runningError) {
    return jsonResponse(
      req,
      { error: `Failed to delete account: ${runningError.message}` },
      500
    );
  }
  if (running) {
    return jsonResponse(
      req,
      {
        error:
          'You have a subscription that is still running. Cancel it first, then delete your account.',
      },
      409
    );
  }

  const { error: deleteError } = await admin.auth.admin.deleteUser(userId);

  if (deleteError) {
    return jsonResponse(
      req,
      { error: `Failed to delete account: ${deleteError.message}` },
      500
    );
  }

  // Confirm rather than assume. #859 was a deletion that returned no error and removed
  // nothing; a success response that has not been checked is the same failure wearing a
  // different status code.
  const { data: stillThere } = await admin.auth.admin.getUserById(userId);
  if (stillThere?.user) {
    return jsonResponse(
      req,
      { error: 'Account deletion reported success but the user still exists' },
      500
    );
  }

  // Only after the account is confirmed gone, so a refused deletion keeps its files.
  // Intake files go even when an order is kept: they are the person's own details,
  // blanked from the order by the database for the same reason (#221).
  for (const bucket of ['avatars', 'intake-uploads']) {
    if (!(await removeUserFiles(admin, bucket, userId))) {
      // The account is already gone and the caller cannot retry, so say it here.
      console.error(
        `delete-account: files left in ${bucket}/${userId} need removing`
      );
    }
  }

  return jsonResponse(req, { success: true });
});
