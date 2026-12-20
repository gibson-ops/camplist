import { useEffect } from 'react';
import { asc, eq } from 'drizzle-orm';
// Always via lib/db, never PowerSync directly.
import { db, id, session, useLive } from './db';
import { parseListPrefs } from './listPrefs';
import { parsePending, strandedElsewhere, type StrandedHousehold } from './merge';
import * as t from './schema';
import { addPendingMerge } from './trips';

/**
 * Whether a guest sign-in is already in flight, shared by every caller.
 *
 * Module-level for the same reason as `bootstrapping` below: `useSession` is called from the app
 * root and from every screen at once, and a per-instance ref lets each of them decide independently
 * that there is no session and ask for a guest of its own.
 */
let creatingGuest = false;

/**
 * Camplist starts logged-out-but-synced: on first launch we silently create an anonymous
 * GUEST session, so the user can pack a trip before ever seeing an email field. The guest is
 * a real auth identity, so permissions apply normally and data syncs to the cloud.
 *
 * When they later sign in with a new email, the server hands the guest's profile and households
 * to the new account, so all of their guest-created data comes with them. No migration step on
 * the device, no local-to-cloud copy.
 *
 * @returns the session state the router gates on
 */
export function useSession() {
  const { user, isLoading, error } = session.useAuth();

  useEffect(() => {
    if (isLoading || user || creatingGuest) return;

    // No session at all — this is a cold first launch. Make one silently.
    creatingGuest = true;
    session.auth
      .signInAsGuest()
      .catch((err) => console.error('[session] guest sign-in failed:', err))
      /**
       * Released either way, unlike the household guard below.
       *
       * Signing out is a legitimate route back to having no session, and the app expects a fresh
       * guest afterwards — latching on success would leave a signed-out device with no identity to
       * write to. The narrow window this leaves open is the price of that.
       */
      .finally(() => {
        creatingGuest = false;
      });
  }, [user, isLoading]);

  return {
    user,
    isReady: !isLoading && Boolean(user),
    /** True while they haven't converted to a real account yet. */
    isGuest: isGuestUser(user),
    error,
  };
}

/** Whether this session is still a guest. No session at all is not a guest. */
export function isGuestUser(user?: { isGuest?: boolean } | null): boolean {
  return user?.isGuest === true;
}

/** Emails a six-digit code. Separate from verifying it so the UI can be two plain steps. */
export function sendCode(email: string) {
  return session.auth.sendMagicCode({ email: email.trim().toLowerCase() });
}

/**
 * Verifies the code and reports whether anything got left behind.
 *
 * The guest's session rides along on this call, so a guest signing in with a NEW email has their
 * profile and every trip handed to the new account — nothing to merge, and that's the common case.
 *
 * The other case is the one worth handling. When the email ALREADY has an account, the account
 * becomes theirs and the server grants it access to the guest's households. Everything the guest
 * made is still readable, but it belongs to a household the app
 * stops showing — so unless somebody writes down where it went, it is gone as far as the user can
 * tell. `created` is what tells the two apart, and the caller has the guest's household id
 * because it asked before the identity changed underneath it.
 *
 * @param guest the household and own-person this device was using a moment ago
 * @returns what got left behind, or undefined when nothing did
 */
export async function signIn({
  email,
  code,
  guest,
}: {
  email: string;
  code: string;
  guest?: StrandedHousehold;
}): Promise<{ stranded?: StrandedHousehold }> {
  const { created } = await session.auth.signInWithMagicCode({
    email: email.trim().toLowerCase(),
    code: code.trim(),
  });

  // A brand new account absorbed the guest whole; there is no second household.
  if (created || !guest?.household) return {};

  // Parked in module state, not returned-and-forgotten. See `useStrandedRecorder`.
  strandedInFlight = guest;
  return { stranded: guest };
}

/**
 * A household stranded by a sign-in that hasn't been written down yet.
 *
 * MODULE STATE, and it has to be. The write can't happen when the answer arrives — the identity
 * has just been swapped and the new profile is still loading — and the screen that did the
 * signing in is usually navigating away in the same breath. Parking it on that screen meant the
 * effect unmounted before the profile resolved and the note was simply lost, which is exactly how
 * the offer stopped appearing after signing in from the trip flow.
 *
 * Survives navigation, which is the whole point. It does not survive a reload, which is
 * acceptable: the drain happens within a second of the profile arriving.
 */
let strandedInFlight: StrandedHousehold | undefined;

/**
 * Records a household stranded by signing in, once there's a profile to record it against.
 *
 * A HOOK RATHER THAN A CALL, because the write can't happen when the answer arrives. Sign-in
 * swaps the identity out from under the profile query, and the new user's profile may still be
 * bootstrapping — writing immediately lands the note on the GUEST's profile, which is the one
 * the app is about to stop reading. So it's held until `profileId` resolves.
 *
 * Shared by every screen that can sign someone in, so the two can't drift into one remembering
 * and the other quietly forgetting.
 *
 * @returns the setter to hand a sign-in result to
 */
/**
 * Writes down any household a sign-in left behind, once there's somewhere to write it.
 *
 * Mounted ONCE at the app root rather than on each screen that can sign someone in. Those screens
 * navigate away the instant sign-in succeeds, taking their effects with them, and the write can
 * only happen a beat later — after the new profile loads. The root outlives every one of them.
 *
 * Does nothing when the household came back the same one, which is the case that produced a
 * reconcile screen listing the trips already on screen: signing in while already signed in is not
 * a guest being stranded, it's the same household twice.
 */
/**
 * Drops a guest handoff that has nothing in it.
 *
 * EVERY COLD LAUNCH CREATES A GUEST, so by the time you reach a sign-in field there is always a
 * guest household to hand over — and on a device where you only ever meant to sign in, it is empty.
 * Recording it produced the row Jared hit: "move what you made before signing in", leading to a
 * screen that says there is nothing to move. Worse than silence, because it implies data exists and
 * then denies it.
 *
 * Trips are the whole test. A household with none holds only the "Me" person that bootstrap makes,
 * and people, lists and items cannot exist without a trip to hang on.
 *
 * Queried here rather than at the three screens that offer sign-in, so the rule lives once and the
 * query only runs while a sign-in sheet is actually open.
 *
 * @param guest the household this device was using a moment ago, or undefined if not a guest
 * @returns the same handoff when it holds trips, otherwise undefined
 */
export function useWorthMoving(guest?: StrandedHousehold): StrandedHousehold | undefined {
  const { data } = useLive(
    guest?.household
      ? db
          .select({ id: t.trips.id })
          .from(t.trips)
          .where(eq(t.trips.householdId, guest.household))
          .limit(1)
      : null,
  );

  if (!guest) return undefined;
  // Undefined while the query is still out: better to skip the offer than to record a phantom one.
  return (data?.length ?? 0) > 0 ? guest : undefined;
}

export function useStrandedRecorder() {
  const { user } = useSession();
  const { profileId, householdId, pendingMerge } = useHousehold(user?.id);

  useEffect(() => {
    const stranded = strandedInFlight;
    if (!stranded || !profileId || !householdId) return;

    strandedInFlight = undefined;
    if (stranded.household === householdId) return;

    addPendingMerge({ profileId, pending: pendingMerge, stranded });
  }, [profileId, householdId, pendingMerge]);
}

export function signOut() {
  return session.auth.signOut();
}

/** Emails someone an invitation to be `personId`; see api/src/invite.ts. */
export function invitePerson(personId: string, email: string) {
  return session.invite(personId, email);
}

/**
 * Identities whose bootstrap has been started, so it happens once per identity rather than once per
 * component.
 *
 * MODULE-LEVEL, AND THAT IS THE WHOLE POINT. `useHousehold` has nine call sites, and on the very
 * first screen two of them are mounted at once — `useStrandedRecorder` at the app root and the
 * screen itself. A `useRef` guard is per-instance, so both saw no household, both wrote, and the
 * second lost the race against a unique attribute:
 *
 *     `$user` is a unique attribute on `profiles` and an entity already exists with
 *     `profiles.$user` = "20005052-…"
 *
 * That error greeted every genuinely new client on first launch — measured on a freshly cleared
 * browser, and reproduced after a per-instance fix which is how the real cause turned up. The
 * bootstrap itself always succeeded; one of the two racers just did the work and the other reported
 * a failure for it.
 *
 * Keyed by auth id rather than a bare boolean so signing in as somebody else still bootstraps.
 */
const bootstrapping = new Set<string>();

/**
 * Ensures the signed-in identity has a profile and a household to write into.
 *
 * Runs client-side rather than in an engine because a login-free first launch must work
 * without a server round-trip. The upload checks (api/src/upload.ts) allow a profile and a
 * membership only for yourself, so this can't be used to join someone else's household.
 *
 * Idempotent, and it takes two guards to be: it only writes once the query has resolved and found
 * nothing, and it does not write a second time after a write has succeeded — see the `catch` below
 * for why the obvious `finally` was wrong.
 *
 * @param userId the current auth id, or undefined while the session is still resolving
 * @returns the household id once one exists, plus whether bootstrap is still settling
 */
export function useHousehold(userId?: string) {
  /**
   * NOT COSMETIC — this is what makes "found nothing" mean anything.
   *
   * The local database answers a query immediately and sync reconciles with the server after. `isLoading` goes false on that FIRST answer, which on a cold page load is
   * an empty one, and empty is indistinguishable from "this identity has no household". So a device
   * that has had a household for weeks would try to create a second one on every reload — which is
   * exactly the error Jared kept seeing on load, on a phone whose lists were right there behind it.
   *
   * `authenticated` is the only status that means the server has answered. Waiting for it costs a
   * genuinely new client nothing: bootstrap needs the network anyway, and `signInAsGuest` upstream
   * of it is itself a round trip, so there is no offline first launch to protect.
   */
  const status = session.useConnectionStatus();

  const { data, isLoading } = useLive(
    userId
      ? db.query.profiles.findMany({
          where: eq(t.profiles.userId, userId),
          limit: 1,
          with: {
            // Memberships, not the server's profile_households cache: the phone writes these, so
            // a household it just created shows up before the first upload.
            householdMemberships: {
              orderBy: asc(t.householdMembers.joinedAt),
              with: { household: true },
            },
            personas: true,
          },
        })
      : null,
  );

  const profile = data?.[0];
  const household = profile?.householdMemberships.find((m) => m.household)?.household ?? undefined;

  useEffect(() => {
    // Wait for a definitive answer before writing, or a slow query creates a second household.
    if (!userId || isLoading || !data || household || bootstrapping.has(userId)) return;
    if (status !== 'authenticated') return;

    bootstrapping.add(userId);
    const now = new Date();
    const existingProfile = profile?.id;
    const profileId = existingProfile ?? id();
    const householdId = id();
    const personId = id();

    /**
     * A profile that already exists gets a household and NOTHING else.
     *
     * Re-inserting it would rename somebody's real name back to "Me". Only a profile being minted
     * for the first time gets the defaults.
     *
     * Whole rows, in this order: the server checks each upload against what came before it, so
     * the household must exist before the membership that joins it. The server keeps its own
     * access cache (profile_households) in step with the membership, so the phone never writes it.
     */
    db.transaction(async (tx) => {
      if (!existingProfile) {
        await tx.insert(t.profiles).values({ id: profileId, name: 'Me', userId, createdAt: now });
      }
      await tx
        .insert(t.households)
        .values({ id: householdId, name: 'My household', createdAt: now });
      await tx.insert(t.householdMembers).values({
        id: id(),
        role: 'owner',
        joinedAt: now,
        profileId,
        householdId,
      });
      // One person to start, so items have something to be assigned to.
      await tx
        .insert(t.people)
        .values({ id: personId, name: 'Me', householdId, profileId, createdAt: now });
    })
      /**
       * RELEASED ONLY ON FAILURE, and the asymmetry is deliberate.
       *
       * The query that would say "a household exists now" updates a beat after the write lands, and
       * until it does `household` is still undefined. Releasing on success let the next change to
       * `data` re-enter this effect inside that window, mint a second profile id, and collide with
       * the profile the first transaction had just created.
       *
       * Latching on success is safe because success is terminal: there is exactly one household to
       * create per identity, and once it exists the query catches up on its own. A genuine failure
       * still releases, so a dropped connection can retry.
       */
      .catch((err) => {
        bootstrapping.delete(userId);
        console.error('[session] household bootstrap failed:', err);
      });
  }, [userId, isLoading, data, household, profile?.id, status]);

  return {
    householdId: household?.id,
    profileId: profile?.id,
    /**
     * Whether first-run onboarding still needs to happen.
     *
     * Undefined while the profile is loading — distinct from false, because routing on a
     * not-yet-known answer sends a returning user through onboarding for a frame.
     */
    needsOnboarding: profile ? !profile.onboardedAt : undefined,
    /** Guest households this account left behind, waiting to be merged in. See lib/merge.ts. */
    pendingMerge: strandedElsewhere(parsePending(profile?.pendingMerge), household?.id),
    /** The person record for whoever is signed in — the "mine" in "my list". */
    // The one in THIS household: someone who joined by invitation still has a person in the
    // household they came from until it's merged.
    personId: (
      profile?.personas?.find((p) => p.householdId === household?.id) ?? profile?.personas?.[0]
    )?.id,
    /** Explicit list expand/collapse overrides; see lib/listPrefs.ts. */
    listPrefs: parseListPrefs(profile?.listPrefs),
    isReady: Boolean(household),
  };
}
