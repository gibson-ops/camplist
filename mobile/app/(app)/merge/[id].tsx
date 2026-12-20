import { useEffect, useMemo, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';
import { eq } from 'drizzle-orm';
import { db, useLive } from '../../../lib/db';
import * as schema from '../../../lib/schema';
import { useHousehold, useSession } from '../../../lib/useSession';
import { forgetPendingMerge, mergeHousehold } from '../../../lib/trips';
import { describeMerge, planMerge, type GuestHousehold } from '../../../lib/merge';
import { Button, EmptyState, NavRow, Screen, SectionHeader, Text, useTheme } from '../../../design';

/**
 * What you made before signing in, and one button to keep it.
 *
 * Reachable from the home screen for as long as it's unresolved, rather than being a prompt that
 * fires once after sign-in. A one-shot offer is the same as no offer: dismiss it by accident, or
 * close the app while reading it, and real trips become permanently invisible with no evidence
 * they ever existed.
 *
 * The trips are LISTED, not summarized, because this asks for a decision about specific things
 * and "3 trips" is not enough to decide with — the answer differs completely depending on
 * whether they're your family's real trips or something you typed while poking at the app.
 */
export default function MergeScreen() {
  const t = useTheme();
  const router = useRouter();
  const { id: strandedId } = useLocalSearchParams<{ id: string }>();
  const { user } = useSession();
  const { householdId, profileId, personId, pendingMerge } = useHousehold(user?.id);
  // The guest's own person, recorded at sign-in. It cannot be worked out from here: a linked
  // guest's profile isn't readable, so nothing on the person row says which one was you.
  const guestSelfPersonId = pendingMerge.find((e) => e.household === strandedId)?.person;
  const [moving, setMoving] = useState(false);
  const [problem, setProblem] = useState<string>();

  /**
   * Everything in the stranded household.
   *
   * Readable because sign-in granted this account access to the guest's households — the same
   * grant that makes this whole feature a client transaction rather than a server job.
   */
  const people = useLive(
    strandedId
      ? db
          .select({
            id: schema.people.id,
            name: schema.people.name,
            profileId: schema.people.profileId,
          })
          .from(schema.people)
          .where(eq(schema.people.householdId, strandedId))
      : null,
  );
  const trips = useLive(
    strandedId
      ? db
          .select({ id: schema.trips.id, name: schema.trips.name })
          .from(schema.trips)
          .where(eq(schema.trips.householdId, strandedId))
      : null,
  );
  const lists = useLive(
    strandedId
      ? db
          .select({ id: schema.lists.id, ownerId: schema.lists.ownerId })
          .from(schema.lists)
          .where(eq(schema.lists.householdId, strandedId))
      : null,
  );
  const items = useLive(
    strandedId
      ? db
          .select({ id: schema.items.id })
          .from(schema.items)
          .where(eq(schema.items.householdId, strandedId))
      : null,
  );
  const itemGroups = useLive(
    strandedId
      ? db
          .select({ id: schema.itemGroups.id })
          .from(schema.itemGroups)
          .where(eq(schema.itemGroups.householdId, strandedId))
      : null,
  );
  const groupItems = useLive(
    strandedId
      ? db
          .select({ id: schema.groupItems.id })
          .from(schema.groupItems)
          .where(eq(schema.groupItems.householdId, strandedId))
      : null,
  );
  const tasks = useLive(
    strandedId
      ? db
          .select({ id: schema.tasks.id })
          .from(schema.tasks)
          .where(eq(schema.tasks.householdId, strandedId))
      : null,
  );
  const reflections = useLive(
    strandedId
      ? db
          .select({ id: schema.reflections.id, personId: schema.reflections.personId })
          .from(schema.reflections)
          .where(eq(schema.reflections.householdId, strandedId))
      : null,
  );
  const all = [people, trips, lists, items, itemGroups, groupItems, reflections, tasks];
  const isLoading = all.some((query) => query.isLoading);

  const guest: GuestHousehold | undefined = useMemo(() => {
    if (isLoading || !strandedId) return undefined;
    return {
      id: strandedId,
      people: (people.data ?? []).map((p) => ({ ...p, profileId: p.profileId ?? undefined })),
      trips: trips.data ?? [],
      lists: (lists.data ?? []).map((l) => ({ id: l.id, ownerId: l.ownerId ?? undefined })),
      items: items.data ?? [],
      itemGroups: itemGroups.data ?? [],
      groupItems: groupItems.data ?? [],
      reflections: (reflections.data ?? []).map((r) => ({
        id: r.id,
        personId: r.personId ?? undefined,
      })),
      tasks: tasks.data ?? [],
    };
    // The `data` arrays are the inputs; the query wrappers are rebuilt every render.
  }, [isLoading, strandedId, ...all.map((query) => query.data)]);

  const plan = useMemo(
    () => (guest ? planMerge({ guest, guestSelfPersonId, selfPersonId: personId }) : undefined),
    [guest, guestSelfPersonId, personId],
  );

  const done = () => router.replace('/(app)');

  /**
   * An empty stranded household forgets itself.
   *
   * Reaching this screen and being told there is nothing to move means the note pointing here is
   * wrong, and leaving it in place keeps a row on the home screen promising to rescue data that does
   * not exist — which is what Jared hit. The offer used to be recorded for any guest household, and
   * every cold launch creates one, so a device where you only ever signed in got a note for the
   * empty household it made on the way. `useWorthMoving` stops new ones; this clears the ones
   * already written, without anybody running a cleanup.
   *
   * Safe by construction: the query above has already read the household and found nothing, and the
   * household itself is not touched.
   */
  useEffect(() => {
    if (isLoading || plan || !profileId || !strandedId) return;
    forgetPendingMerge({ profileId, pending: pendingMerge, from: strandedId }).catch(() => {
      // Nothing to tell the user: they are looking at "nothing to move" either way, and the row on
      // the home screen is cosmetic next to that.
    });
  }, [isLoading, plan, profileId, strandedId, pendingMerge]);

  function move() {
    if (!plan || !householdId || !profileId || !strandedId || moving) return;
    setMoving(true);
    setProblem(undefined);
    mergeHousehold({
      plan,
      from: strandedId,
      into: householdId,
      profileId,
      pending: pendingMerge,
    })
      .then(done)
      .catch((err) => {
        // Shown, never swallowed. This button moves data somebody is worried about losing, and a
        // tap that quietly does nothing reads as "it ate them" — the exact fear it exists to end.
        setProblem(
          (err as { body?: { message?: string } })?.body?.message ??
            (err as { message?: string })?.message ??
            'That did not work. Nothing was moved.',
        );
        setMoving(false);
      });
  }

  if (isLoading || !householdId) {
    return (
      <View style={{ flex: 1, backgroundColor: t.color.bg, justifyContent: 'center' }}>
        <ActivityIndicator color={t.color.signal} />
      </View>
    );
  }

  if (!plan) {
    return (
      <Screen>
        <EmptyState
          title="Nothing left to move."
          body="Everything from before you signed in is already in this household."
          actionLabel="Back to trips"
          onAction={done}
        />
      </Screen>
    );
  }

  return (
    <Screen contentStyle={{ gap: t.space.lg }}>
      <View style={{ paddingHorizontal: t.space.lg, gap: t.space.xs }}>
        <Text variant="display">From before you signed in</Text>
        <Text variant="body" tone="muted">
          You made these on this device without an account. They&rsquo;re still here — move them
          into your household and they&rsquo;ll follow you everywhere else.
        </Text>
      </View>

      {guest && guest.trips.length > 0 ? (
        <View>
          <SectionHeader title="Trips" count={String(guest.trips.length)} />
          <View style={{ backgroundColor: t.color.surface }}>
            {guest.trips.map((trip, i) => (
              <NavRow key={trip.id} title={trip.name} isLast={i === guest.trips.length - 1} />
            ))}
          </View>
        </View>
      ) : null}

      <View style={{ paddingHorizontal: t.space.lg, gap: t.space.xs }}>
        {problem ? (
          <Text variant="body" tone="danger">
            {problem}
          </Text>
        ) : null}

        <Button label={describeMerge(plan.summary)} onPress={move} loading={moving} full />
        {/* Not a delete. Nothing here is destroyed by walking away, and the row on the home
            screen stays until the answer is yes — this is genuinely "later", so it says so. */}
        <Button label="Not now" variant="ghost" onPress={done} full />
      </View>
    </Screen>
  );
}
