/**
 * What happens to a guest's data when the guest signs in.
 *
 * Instant's behavior, which the app was built around:
 * - a NEW email keeps the guest's identity, so every trip simply comes along;
 * - an email that ALREADY has an account switches to that account, and the guest's household is
 *   left behind but still readable, so the app can offer to merge it (mobile/lib/merge.ts).
 *
 * Better Auth always ends a guest sign-in on a different user id, so both cases are rebuilt here.
 */
import { pool } from './db.js';

/**
 * Whether the latest sign-in for each user carried the guest's data over, read once by
 * `POST /auth/verify-code` to answer `created`. Entries are removed when read.
 */
const outcomes = new Map<string, boolean>();

export const accessId = (userId: string, householdId: string) => `${userId}:${householdId}`;

/**
 * Moves or shares a guest's data with the account it just signed in to.
 *
 * Steps:
 * 1. If the account has no profile yet, it is brand new: hand it the guest's profile and access,
 *    which is the same as keeping the guest's identity.
 * 2. Otherwise the account already has a household. Leave the guest's profile where it is and give
 *    the account read and write access to the guest's households, so the merge screen can see them.
 *
 * @param guestUserId the anonymous user signing in
 * @param userId the account they signed in to
 */
export async function carryOverGuest(guestUserId: string, userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rowCount: existingProfiles } = await client.query(
      'SELECT 1 FROM profiles WHERE user_id = $1',
      [userId],
    );

    if (!existingProfiles) {
      // Step 1: a new account takes over the guest wholesale.
      await client.query('UPDATE profiles SET user_id = $2 WHERE user_id = $1', [
        guestUserId,
        userId,
      ]);
      await client.query(
        `UPDATE household_access SET user_id = $2, id = $2 || ':' || household_id
         WHERE user_id = $1`,
        [guestUserId, userId],
      );
      outcomes.set(userId, true);
    } else {
      // Step 2: an existing account gets access to what the guest made, and nothing moves yet.
      await client.query(
        `INSERT INTO household_access (id, user_id, household_id)
         SELECT $2 || ':' || household_id, $2, household_id
         FROM household_access WHERE user_id = $1
         ON CONFLICT (user_id, household_id) DO NOTHING`,
        [guestUserId, userId],
      );
      outcomes.set(userId, false);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Whether the guest's data came along with this sign-in: true when it did, or when there was no
 * guest to leave behind. False only when an existing account left a guest household stranded.
 */
export function takeOutcome(userId: string): boolean {
  const carried = outcomes.get(userId) ?? true;
  outcomes.delete(userId);
  return carried;
}
