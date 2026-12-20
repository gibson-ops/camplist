/**
 * Inviting someone into a household, and joining it by signing in.
 *
 * - An invitation names a PERSON already in the household ("Brooke"), and an email address.
 * - Nothing to click: signing in with that address (a code by email proves it) accepts it. The
 *   account joins the household and becomes that person, so her lists are already hers.
 * - What the account had before is not lost. A household with trips in it is left readable and
 *   offered for merging, exactly like a guest household left behind by signing in
 *   (mobile/lib/merge.ts); an empty one is just dropped.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, ne } from 'drizzle-orm';
import { db } from './db.ts';
import { sendEmail } from './auth.ts';
import { accessRow, PLACEHOLDER_NAME } from './link.ts';
import {
  householdAccess,
  householdMembers,
  households,
  invitations,
  people,
  profileHouseholds,
  profiles,
  trips,
} from './schema.ts';

/** A request the caller can fix; its message is shown to them. */
export class InviteRefused extends Error {}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The id `profile_households` uses for one profile's link to one household. */
const profileLink = (profileId: string, householdId: string) => `${profileId}:${householdId}`;

/**
 * Invites someone to become one of the household's people, and emails them.
 *
 * A new invitation for the same person replaces the open one, so "send it again" and "wrong
 * address" are both just inviting again.
 *
 * @param userId the signed-in account sending it; must reach the person's household
 * @param personId who the invitee will be
 * @param email where to send it; the invitee must sign in with this address
 */
export async function createInvitation({
  userId,
  personId,
  email,
}: {
  userId: string;
  personId: string;
  email: string;
}): Promise<void> {
  const address = email.trim().toLowerCase();
  if (!EMAIL.test(address)) throw new InviteRefused('That email address does not look right.');

  const { personName, inviterName, householdName } = await db.transaction(async (tx) => {
    const [person] = await tx.select().from(people).where(eq(people.id, personId)).limit(1);
    const [access] = person?.householdId
      ? await tx
          .select({ id: householdAccess.id })
          .from(householdAccess)
          .where(eq(householdAccess.id, accessRow(userId, person.householdId).id))
      : [];
    if (!person?.householdId || !access) throw new InviteRefused('That person is not here.');
    if (person.profileId) throw new InviteRefused(`${person.name} already has an account here.`);

    await tx
      .update(invitations)
      .set({ status: 'revoked' })
      .where(and(eq(invitations.personId, personId), eq(invitations.status, 'pending')));
    await tx.insert(invitations).values({
      id: randomUUID(),
      email: address,
      status: 'pending',
      createdAt: new Date(),
      householdId: person.householdId,
      personId,
    });

    const [inviter] = await tx
      .select({ name: profiles.name })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);
    const [household] = await tx
      .select({ name: households.name })
      .from(households)
      .where(eq(households.id, person.householdId));
    return {
      personName: person.name,
      // "Me" is the name every profile starts with, and means nothing to the person reading.
      inviterName: inviter?.name && inviter.name !== PLACEHOLDER_NAME ? inviter.name : undefined,
      householdName: household?.name ?? 'a household',
    };
  });

  const subject = inviterName
    ? `${inviterName} invited you to Camplist`
    : `You're invited to ${householdName} on Camplist`;
  const text = [
    `Hi ${personName},`,
    `${inviterName ?? 'Someone'} added you to ${householdName} on Camplist, the packing list that learns what your family brings on each kind of trip.`,
    `To join, open Camplist and sign in with this email address (${address}). You'll pack your own list on every trip and see everyone else's as they go.`,
    `If you weren't expecting this, you can ignore it.`,
  ].join('\n\n');
  if (!(await sendEmail(address, subject, text))) {
    console.log(`[dev] invitation for ${address}: ${subject}`);
  }
}

/**
 * Joins the household an open invitation for this address points to, if there is one.
 *
 * Steps, in one transaction:
 * 1. Find the newest open invitation for the address, and the person it names.
 * 2. Find the account's profile, or make one (an account that never opened the app has none).
 * 3. Join: household access, a membership, the profile link sync reads, and the person.
 * 4. Leave the households the profile was in before. One with trips stays readable and is
 *    recorded in `pending_merge` for the app to offer; an empty one is dropped.
 *
 * Safe to call on every sign-in: with no open invitation it reads one row and returns.
 *
 * @param userId the signed-in account (not a guest)
 * @param email the account's address, which the sign-in code proved
 * @returns the household joined, or undefined when there was nothing to accept
 */
export async function acceptInvitation(userId: string, email: string): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    // Step 1: the invitation and its person.
    const [invite] = await tx
      .select()
      .from(invitations)
      .where(and(eq(invitations.email, email.toLowerCase()), eq(invitations.status, 'pending')))
      .orderBy(desc(invitations.createdAt))
      .limit(1)
      .for('update');
    if (!invite?.householdId || !invite.personId) return undefined;
    const householdId = invite.householdId;
    const [person] = await tx.select().from(people).where(eq(people.id, invite.personId));
    if (!person || person.householdId !== householdId || person.profileId) {
      // The person was removed, moved, or claimed by someone else since; nothing to join as.
      await tx.update(invitations).set({ status: 'revoked' }).where(eq(invitations.id, invite.id));
      return undefined;
    }

    // Step 2: the profile. One still named "Me" takes the person's name, and joining counts as
    // onboarding: the inviter already said who this household packs for.
    const now = new Date();
    let [profile] = await tx.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
    if (!profile) {
      [profile] = await tx
        .insert(profiles)
        .values({ id: randomUUID(), name: person.name, userId, createdAt: now, onboardedAt: now })
        .returning();
    } else {
      await tx
        .update(profiles)
        .set({
          name: !profile.name || profile.name === PLACEHOLDER_NAME ? person.name : profile.name,
          onboardedAt: profile.onboardedAt ?? now,
        })
        .where(eq(profiles.id, profile.id));
    }
    const profileId = profile.id;

    // Step 3: join.
    await tx.insert(householdAccess).values(accessRow(userId, householdId)).onConflictDoNothing();
    await tx.insert(householdMembers).values({
      id: randomUUID(),
      role: 'member',
      joinedAt: now,
      profileId,
      householdId,
    });
    await tx
      .insert(profileHouseholds)
      .values({
        id: profileLink(profileId, householdId),
        fromId: profileId,
        toId: householdId,
        householdId,
      })
      .onConflictDoNothing();
    await tx.update(people).set({ profileId }).where(eq(people.id, person.id));
    await tx.update(invitations).set({ status: 'accepted' }).where(eq(invitations.id, invite.id));

    // Step 4: leave the old households.
    const previous = await tx
      .select({ id: householdMembers.id, householdId: householdMembers.householdId })
      .from(householdMembers)
      .where(
        and(
          eq(householdMembers.profileId, profileId),
          ne(householdMembers.householdId, householdId),
        ),
      );
    const pending = Array.isArray(profile.pendingMerge) ? [...profile.pendingMerge] : [];
    let stranded = false;
    for (const { id, householdId: left } of previous) {
      if (!left) continue;
      await tx.delete(householdMembers).where(eq(householdMembers.id, id));
      await tx
        .delete(profileHouseholds)
        .where(eq(profileHouseholds.id, profileLink(profileId, left)));
      const [trip] = await tx
        .select({ id: trips.id })
        .from(trips)
        .where(eq(trips.householdId, left))
        .limit(1);
      if (trip) {
        const [own] = await tx
          .select({ id: people.id })
          .from(people)
          .where(and(eq(people.householdId, left), eq(people.profileId, profileId)))
          .limit(1);
        pending.push({ household: left, person: own?.id });
        stranded = true;
      } else {
        await tx.delete(householdAccess).where(eq(householdAccess.id, accessRow(userId, left).id));
      }
    }
    if (stranded) {
      await tx.update(profiles).set({ pendingMerge: pending }).where(eq(profiles.id, profileId));
    }
    return householdId;
  });
}
