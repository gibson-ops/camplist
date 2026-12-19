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
import { eq, sql } from 'drizzle-orm';
import { db } from './db.ts';
import { householdAccess, profiles } from './schema.ts';

/**
 * Whether the latest sign-in for each user carried the guest's data over, read once by
 * `POST /auth/verify-code` to answer `created`. Entries are removed when read.
 */
const outcomes = new Map<string, boolean>();

/** A `household_access` row: `userId` may read and write `householdId`. */
export const accessRow = (userId: string, householdId: string) => ({
  id: `${userId}:${householdId}`,
  userId,
  householdId,
});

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
  await db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);

    if (!existing.length) {
      // Step 1: a new account takes over the guest wholesale.
      await tx.update(profiles).set({ userId }).where(eq(profiles.userId, guestUserId));
      await tx
        .update(householdAccess)
        .set({ userId, id: sql`${userId} || ':' || ${householdAccess.householdId}` })
        .where(eq(householdAccess.userId, guestUserId));
      outcomes.set(userId, true);
    } else {
      // Step 2: an existing account gets access to what the guest made, and nothing moves yet.
      const guestAccess = await tx
        .select({ householdId: householdAccess.householdId })
        .from(householdAccess)
        .where(eq(householdAccess.userId, guestUserId));
      if (guestAccess.length) {
        await tx
          .insert(householdAccess)
          .values(guestAccess.map(({ householdId }) => accessRow(userId, householdId)))
          .onConflictDoNothing();
      }
      outcomes.set(userId, false);
    }
  });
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
