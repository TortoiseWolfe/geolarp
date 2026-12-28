import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The columns a signed-in user may read back after saving. `user_profiles` is
 * granted column by column (see the migration), so a bare `.select()`, which
 * asks for every column including `is_admin`, is refused with 42501.
 */
const SAVED_COLUMNS = 'id, username, display_name, bio';

export interface ProfileFields {
  username: string | null;
  display_name: string | null;
  bio: string | null;
}

/**
 * Save the signed-in user's own profile, creating the row when it is missing.
 *
 * Not an upsert: that writes `id` in its conflict branch, and `id` is not a
 * column a user may update.
 */
export async function saveProfile(
  supabase: SupabaseClient,
  userId: string,
  fields: ProfileFields
) {
  const updated = await supabase
    .from('user_profiles')
    .update(fields)
    .eq('id', userId)
    .select(SAVED_COLUMNS)
    .maybeSingle();
  if (updated.error || updated.data) return updated;

  return supabase
    .from('user_profiles')
    .insert({ id: userId, ...fields })
    .select(SAVED_COLUMNS)
    .single();
}
