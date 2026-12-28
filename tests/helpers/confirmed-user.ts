/**
 * A throwaway user who has already confirmed their email address. The stack the
 * tests run against requires confirmation, as production does, so a user made
 * with `signUp` cannot sign in until the link in their mail is followed.
 */
import { createServiceClient } from './real-supabase';

export async function createConfirmedUser(
  email: string,
  password: string
): Promise<string> {
  const { data, error } = await createServiceClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  return data.user.id;
}

/** Confirm a user who signed up through the public API. */
export async function confirmUser(userId: string): Promise<void> {
  const { error } = await createServiceClient().auth.admin.updateUserById(
    userId,
    { email_confirm: true }
  );
  if (error) throw error;
}
