import { eq, inArray } from 'drizzle-orm';
import { db, id, type Db } from './db';
import { planAttendees, type TripList } from './attendees';
import { withExpanded, type ListPrefs } from './listPrefs';
import type { MergeEntity, MergePlan, StrandedHousehold } from './merge';
import * as t from './schema';
import { isUnchosenName } from './identity';

/**
 * Every write the trip screens make. Screens call these; they never write inline, so the shape
 * of a valid trip lives in one file.
 *
 * All of these are plain local writes to the phone's SQLite. PowerSync uploads them when it
 * can, which is why nothing here is network-aware or has a retry: being offline is the normal
 * case, not an error path.
 *
 * Every row is written WHOLE, in one insert. The server checks each uploaded row on its own,
 * so a row that arrived first without its household and got it in a later update would be
 * refused.
 *
 * Every write that returns a Drizzle builder is `async`, and that's load-bearing: a builder
 * runs only when something awaits it, and screens fire most of these without awaiting.
 * `async` makes the function's own promise await the builder, so the write always runs.
 */

/** A Drizzle transaction, for helpers that write inside one. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Puts people on a trip. Linking someone already on it is a no-op.
 *
 * Checked first rather than upserted: PowerSync's tables are views, which don't take
 * `ON CONFLICT`. The row id is `${tripId}:${personId}`, so a duplicate can't arise from two
 * devices either.
 */
async function linkAttendees(tx: Tx, tripId: string, personIds: string[], householdId: string) {
  if (!personIds.length) return;
  const ids = personIds.map((personId) => `${tripId}:${personId}`);
  const existing = await tx
    .select({ id: t.tripAttendees.id })
    .from(t.tripAttendees)
    .where(inArray(t.tripAttendees.id, ids));
  const have = new Set(existing.map((row) => row.id));
  const missing = personIds.filter((personId) => !have.has(`${tripId}:${personId}`));
  if (!missing.length) return;
  await tx.insert(t.tripAttendees).values(
    missing.map((personId) => ({
      id: `${tripId}:${personId}`,
      fromId: tripId,
      toId: personId,
      householdId,
    })),
  );
}

/** The fields every new item starts with; callers add what makes theirs different. */
const newItem = (householdId: string, now: Date) => ({
  id: id(),
  qty: 1,
  consumable: false,
  state: 'unpacked',
  householdId,
  createdAt: now,
});

/**
 * Packing progress. Structurally identical to the design system's `PackState` on purpose —
 * this one mirrors `items.state` in the schema, that one describes what StateBox can render,
 * and neither layer should have to import the other.
 */
export type PackState = 'unpacked' | 'packed' | 'loaded';

/**
 * Tapping advances, and wraps at the end.
 *
 * Wrapping rather than dead-ending at `loaded` because the correction case is real: things
 * come back OUT of the car. A separate "undo" affordance on every row would cost more than
 * the occasional extra tap of cycling around.
 */
const NEXT: Record<PackState, PackState> = {
  unpacked: 'packed',
  packed: 'loaded',
  loaded: 'unpacked',
};

export function nextState(state: PackState): PackState {
  return NEXT[state] ?? 'packed';
}

/**
 * The next state for something INSIDE a kit, which only has two.
 *
 * `loaded` is a meaningful place for a thing you carry and meaningless for a spatula in a box — the
 * KIT gets loaded, not its contents. So a content is either confirmed or waiting on you, and
 * tapping moves between exactly those. Anything already past `unpacked` counts as confirmed, which
 * is what lets rows stored as `loaded` by the old three-state cycle keep working untouched.
 */
export function nextContentState(state: PackState): PackState {
  return state === 'unpacked' ? 'packed' : 'unpacked';
}

/** Advance one item (or one kit's child) to its next packing state. */
export function advanceItem(itemId: string, current: PackState) {
  return setItemState(itemId, nextState(current));
}

/** Put an item in a named state, for callers that decide the next one themselves. */
export async function setItemState(itemId: string, state: PackState) {
  return db.update(t.items).set({ state }).where(eq(t.items.id, itemId));
}

/**
 * Record whether a kit's content is good to go.
 *
 * Written explicitly, in both directions, because the two answers are not symmetrical by default:
 * a content that needs no verifying starts green, so "I want to check this one after all" has to be
 * storable as a fact rather than inferred from an absence. See lib/kitChecks.ts.
 */
export async function setItemChecked(itemId: string, checked: boolean) {
  return db.update(t.items).set({ checked }).where(eq(t.items.id, itemId));
}

/**
 * Creates a trip and the lists it needs to be usable immediately.
 *
 * Seeds one shared list plus one list per ATTENDEE, because an empty trip with no structure
 * asks the user to make an organizational decision before they can write down "sleeping bag".
 * The shared list sorts first: it holds the expensive, easy-to-forget things (tent, stove)
 * that ruin a trip in a way a forgotten toothbrush does not.
 *
 * Attendees are also linked as trip metadata, not just turned into lists. Who went is one of
 * the axes past trips get matched on, and it would be lost the moment someone's empty list got
 * tidied away.
 *
 * @param attendees the people going, in the order their lists should appear
 * @returns the new trip's id, so the caller can navigate straight into it
 */
export function createTrip({
  householdId,
  name,
  attendees,
}: {
  householdId: string;
  name: string;
  attendees: { id: string; name: string }[];
}) {
  const now = new Date();
  const tripId = id();

  return db
    .transaction(async (tx) => {
      await tx.insert(t.trips).values({
        id: tripId,
        name,
        status: 'planning',
        isTemplate: false,
        householdId,
        createdAt: now,
      });
      await linkAttendees(
        tx,
        tripId,
        attendees.map((p) => p.id),
        householdId,
      );
      await tx.insert(t.lists).values([
        {
          id: id(),
          name: 'Shared',
          kind: 'outbound',
          sortOrder: 0,
          tripId,
          householdId,
          createdAt: now,
        },
        ...attendees.map((person, i) => ({
          id: id(),
          name: person.name,
          kind: 'outbound',
          sortOrder: i + 1,
          tripId,
          ownerId: person.id,
          householdId,
          createdAt: now,
        })),
      ]);
    })
    .then(() => tripId);
}

export async function renameTrip(tripId: string, name: string) {
  return db.update(t.trips).set({ name }).where(eq(t.trips.id, tripId));
}

/**
 * Everything a trip can say about itself, all optional.
 *
 * Cleared text is stored as `''` rather than removed, so there is exactly one falsy
 * representation of "not filled in" for `metadataCompleteness` to read. Dates get `null`,
 * because an empty string is not a date and the attribute is indexed.
 */
export type TripMetaPatch = {
  name?: string;
  destination?: string;
  notes?: string;
  departAt?: Date | null;
  returnAt?: Date | null;
  /** Every axis is a list; the singular fields are deprecated and never written. */
  tripTypes?: string[];
  travelModes?: string[];
  lodgings?: string[];
  activities?: string[];
  conditions?: string[];
};

export async function updateTrip(tripId: string, patch: TripMetaPatch) {
  return db.update(t.trips).set(patch).where(eq(t.trips.id, tripId));
}

/**
 * Moves a trip's attendance to exactly `next`, keeping per-person lists in step.
 *
 * The interesting rules live in `planAttendees` — most of all, that removing someone deletes
 * their list only when it's empty. This function is the transaction that carries the plan out.
 *
 * @param lists every list on the trip, each with how many items are on it
 * @param names person id → display name, used to title any list this creates
 */
export function setTripAttendees({
  tripId,
  householdId,
  current,
  next,
  lists,
  names,
}: {
  tripId: string;
  householdId: string;
  current: string[];
  next: string[];
  lists: TripList[];
  names: Map<string, string>;
}) {
  const plan = planAttendees({ current, next, lists });
  const now = new Date();
  // New lists land after whatever is already there. The shared list keeps sortOrder 0.
  let order = lists.length;

  return db.transaction(async (tx) => {
    await linkAttendees(tx, tripId, plan.link, householdId);
    if (plan.unlink.length) {
      await tx.delete(t.tripAttendees).where(
        inArray(
          t.tripAttendees.id,
          plan.unlink.map((personId) => `${tripId}:${personId}`),
        ),
      );
    }
    if (plan.addListFor.length) {
      await tx.insert(t.lists).values(
        plan.addListFor.map((personId) => ({
          id: id(),
          name: names.get(personId) ?? 'Someone',
          kind: 'outbound',
          sortOrder: order++,
          tripId,
          ownerId: personId,
          householdId,
          createdAt: now,
        })),
      );
    }
    if (plan.removeLists.length) {
      await tx.delete(t.lists).where(inArray(t.lists.id, plan.removeLists));
    }
  });
}

/**
 * Removes the trip and everything hanging off it.
 *
 * Walks into kit contents explicitly: children link to their parent item and not to the list,
 * so deleting the list's items alone would leave them behind as unreachable rows.
 *
 * `itemGroups` survive on purpose — a kit is a reusable template that outlives any one trip.
 */
export function deleteTrip(
  tripId: string,
  lists: {
    id: string;
    items?: { id: string; children?: { id: string }[] }[];
    tasks?: { id: string }[];
  }[],
) {
  const items = lists.flatMap((l) => l.items ?? []);
  const itemIds = [...items, ...items.flatMap((item) => item.children ?? [])].map((i) => i.id);
  const taskIds = lists.flatMap((l) => l.tasks ?? []).map((task) => task.id);

  return db.transaction(async (tx) => {
    if (itemIds.length) await tx.delete(t.items).where(inArray(t.items.id, itemIds));
    if (taskIds.length) await tx.delete(t.tasks).where(inArray(t.tasks.id, taskIds));
    if (lists.length) {
      await tx.delete(t.lists).where(
        inArray(
          t.lists.id,
          lists.map((l) => l.id),
        ),
      );
    }
    // Attendance goes with the trip; the people themselves stay in the household.
    await tx.delete(t.tripAttendees).where(eq(t.tripAttendees.fromId, tripId));
    await tx.delete(t.trips).where(eq(t.trips.id, tripId));
  });
}

/**
 * Adds a plain item to a list.
 *
 * @param shared true when the destination is the shared list, which is the only place
 *               `sharing` means anything. One cooler covers everybody, so 'one' is the right
 *               default there; on a personal list the value is inert and 'each' is literally
 *               true of it.
 * @param sortOrder caller passes max+1; ordering is resolved client-side (see useTrip)
 */
export async function addItem({
  listId,
  householdId,
  name,
  shared,
  sortOrder,
}: {
  listId: string;
  householdId: string;
  name: string;
  shared: boolean;
  sortOrder: number;
}) {
  return db.insert(t.items).values({
    ...newItem(householdId, new Date()),
    name,
    sharing: shared ? 'one' : 'each',
    sortOrder,
    listId,
  });
}

/**
 * Adds a kit (the camp kitchen box) to a list.
 *
 * Creates two records: the reusable `itemGroups` template, and the `items` row that
 * represents the box sitting on THIS list. That split is what makes a kit reusable — the
 * template outlives the trip, the item doesn't.
 *
 * Contents start empty and get added per-trip via `addKitContent`. Promoting this trip's
 * contents back into the template (`groupItems`) is the learning loop, and is deliberately
 * not automatic: one trip where you left the skillet home shouldn't rewrite the box.
 *
 * @returns the new kit row's item id, so the caller can aim the next add inside it
 */
export function addKit({
  listId,
  householdId,
  name,
  sortOrder,
  contents = [],
}: {
  listId: string;
  householdId: string;
  name: string;
  sortOrder: number;
  /**
   * What to put in the box, in one transaction with the box itself.
   *
   * A KIT ARRIVING EMPTY IS THE FAILURE, not the safe default. The whole assertion a kit makes is
   * that these things travel together — an empty "Camp kitchen" reads as handled and isn't, which
   * is why kit names were kept out of suggestions entirely until there was something to put in
   * them. See `lib/kitHistory.ts` for where these come from and how a passenger is told from a
   * member.
   *
   * One transaction rather than a create-then-fill loop so a kit is never briefly empty on
   * somebody else's device, and so a failure leaves no half-built box behind.
   */
  contents?: { name: string; consumable: boolean; checkReason?: string }[];
}) {
  const now = new Date();
  const groupId = id();
  // Minted here rather than inline so the caller can point straight at the box it just made:
  // creating a kit and then having to find it again is a dead end, since an empty kit is nothing.
  const itemId = id();

  void db.transaction(async (tx) => {
    await tx.insert(t.itemGroups).values({ id: groupId, name, householdId, createdAt: now });
    await tx.insert(t.items).values([
      {
        ...newItem(householdId, now),
        id: itemId,
        name,
        sharing: 'one',
        sortOrder,
        listId,
        groupId,
      },
      ...contents.map((content, at) => ({
        ...newItem(householdId, now),
        name: content.name,
        consumable: content.consumable,
        // Only meaningful alongside `consumable`; `reasonOf` treats it as absent otherwise.
        checkReason: content.consumable ? content.checkReason : undefined,
        sharing: 'one',
        sortOrder: at,
        // To the PARENT, never to the list. A kit's contents belong to the box, which is what
        // lets the box move and what keeps them out of the trip's top-level rows.
        parentId: itemId,
      })),
    ]);
  });

  return itemId;
}

/**
 * Adds one thing inside a kit.
 *
 * Linked to `parent` and deliberately NOT to `list`: a kit's contents belong to the box, not
 * to the list, which is what keeps `list.items` a clean set of top-level rows instead of
 * spilling forty kitchen utensils onto the trip screen.
 *
 * @param consumable whether the kit gates on this one: propane can be empty, a skillet cannot
 * @param checkReason WHY it gates, when it does — see lib/checkReasons.ts. Omitted means depletion,
 *                    which is all `consumable` used to be able to mean.
 */
export async function addKitContent({
  parentId,
  householdId,
  name,
  consumable,
  checkReason,
  sortOrder,
}: {
  parentId: string;
  householdId: string;
  name: string;
  consumable: boolean;
  checkReason?: string;
  sortOrder: number;
}) {
  return db.insert(t.items).values({
    ...newItem(householdId, new Date()),
    name,
    consumable,
    checkReason,
    sharing: 'one',
    sortOrder,
    parentId,
  });
}

/**
 * Puts a suggested item on a list.
 *
 * Distinct from `addItem` only in that `sharing` comes from the seed rather than from which
 * list it landed on: "everyone brings their own towel" is one row on the shared list, not one
 * row per person, which is exactly what `items.sharing` was for.
 */
export async function addSuggestedItem({
  listId,
  householdId,
  name,
  sharing,
  sortOrder,
}: {
  listId: string;
  householdId: string;
  name: string;
  sharing: 'one' | 'each';
  sortOrder: number;
}) {
  // `consumable` stays false on a list row: a seed's `consumable` describes the thing, but the
  // flag only has a consequence inside a kit. See ItemSheet.
  return db.insert(t.items).values({
    ...newItem(householdId, new Date()),
    name,
    sharing,
    sortOrder,
    listId,
  });
}

/**
 * Puts a reviewed set of suggestions on a list in one write.
 *
 * One transaction rather than one per item: the review screen is a single decision the user
 * already made, and twelve separate writes would be twelve chances for half of them to land.
 */
export async function addSuggestedItems({
  householdId,
  planned,
  startOrder = 0,
}: {
  householdId: string;
  planned: {
    listId: string;
    seed: { name: string; sharing?: 'one' | 'each'; consumable?: boolean };
  }[];
  startOrder?: number;
}) {
  if (!planned.length) return Promise.resolve();
  const now = new Date();
  const nextOrder = new Map<string, number>();

  return db.insert(t.items).values(
    planned.map(({ listId, seed }) => {
      const order = nextOrder.get(listId) ?? startOrder;
      nextOrder.set(listId, order + 1);
      // `consumable` stays false: inert on a list row, see addSuggestedItem.
      return {
        ...newItem(householdId, now),
        name: seed.name,
        // Inert once an item is on a personal list, and 'each' is literally true of it there.
        sharing: seed.sharing ?? 'one',
        sortOrder: order,
        listId,
      };
    }),
  );
}

/**
 * Records that a suggestion was turned down.
 *
 * Written as a `dismissed` reflection rather than hidden in a preference blob, because it IS a
 * reflection: the household telling the app something about itself. Doing it once silences the
 * suggestion on this trip; doing it on a second trip silences it everywhere (see
 * `dismissedNames`) — an observation rather than a setting nobody wants to maintain.
 *
 * `name` carries it because there is no item to link to. That's the whole reason the field
 * exists; see schema.ts.
 */
export async function dismissSuggestion({
  tripId,
  householdId,
  name,
  kind = 'dismissed',
}: {
  tripId: string;
  householdId: string;
  name: string;
  /** `replaced` when it was swapped for something else; see `dismissedNames`. */
  kind?: 'dismissed' | 'replaced';
}) {
  return db.insert(t.reflections).values({
    id: id(),
    kind,
    name,
    resolved: false,
    tripId,
    householdId,
    createdAt: new Date(),
  });
}

/**
 * Records what happened on a trip, in one write.
 *
 * One transaction because it's one sitting: the user answered a screenful of questions and
 * pressed done, and half of it landing would leave the app having asked for nothing.
 *
 * `mistracked` answers are dropped on the floor rather than stored. They're a fact about the
 * checkbox, not the item — see the VERDICT table in lib/reflections.ts — and writing rows the
 * engine is required to ignore is how a table fills with noise nobody can later tell apart from
 * signal.
 *
 * @param answers one per never-packed item: what actually happened to it
 * @param wished things nobody had, named freely; the only input that can add something no list
 *               has ever held
 */
export async function recordReflections({
  tripId,
  householdId,
  answers,
  wished,
}: {
  tripId: string;
  householdId: string;
  answers: { itemId: string; kind: string }[];
  wished: string[];
}) {
  const now = new Date();
  const base = { resolved: false, tripId, householdId, createdAt: now };
  const rows = [
    ...answers
      .filter((answer) => answer.kind !== 'mistracked')
      .map((answer) => ({ ...base, id: id(), kind: answer.kind, itemId: answer.itemId })),

    ...wished
      .map((name) => name.trim())
      .filter(Boolean)
      // No item to link to, which is the whole reason `reflections.name` exists.
      .map((name) => ({ ...base, id: id(), kind: 'wished_had', name })),
  ];

  if (rows.length) await db.insert(t.reflections).values(rows);
}

/**
 * Notes that a household was left behind on this device, so the offer to merge it survives.
 *
 * Deliberately additive and deduplicated: someone can strand a household on their phone AND on
 * their laptop, and finishing one must not forget the other.
 */
export function addPendingMerge({
  profileId,
  pending,
  stranded,
}: {
  profileId: string;
  pending: StrandedHousehold[];
  stranded: StrandedHousehold;
}) {
  if (pending.some((entry) => entry.household === stranded.household)) return Promise.resolve();
  return setProfile(profileId, { pendingMerge: [...pending, stranded] });
}

/**
 * Forgets one pending entry without moving anything, for a household that turned out to be empty.
 *
 * SELF-HEALING, and that is the point. Notes written before the emptiness check existed are already
 * sitting on real profiles, and every one of them shows a home screen row offering to rescue data
 * followed by a screen saying there is none. Nothing can be lost by dropping the note: the check
 * that gets us here has already read the household and found no trips, and the household itself is
 * untouched either way.
 *
 * Distinct from `mergeHousehold`, which clears the same entry as the last step of actually moving
 * things — this is the branch where there was nothing to move.
 *
 * @param from the stranded household id to stop offering
 */
export function forgetPendingMerge({
  profileId,
  pending,
  from,
}: {
  profileId: string;
  pending: StrandedHousehold[];
  from: string;
}) {
  if (!pending.some((entry) => entry.household === from)) return Promise.resolve();
  return setProfile(profileId, {
    pendingMerge: pending.filter((entry) => entry.household !== from),
  });
}

/**
 * Carries out a merge plan: everything a guest made becomes part of the signed-in household.
 *
 * ONE TRANSACTION, and that isn't an optimization. A half-applied merge is the worst state this
 * data can be in — some rows re-stamped and visible, others left behind and unreachable, one
 * trip's items split across two households with no way for the user to tell which. Atomicity is
 * the only thing that makes the operation safe to retry after a dropped connection.
 *
 * `pendingMerge` is cleared in the same transaction, so the offer can't reappear for a household
 * that's already been drained, and can't disappear for one that hasn't.
 *
 * @param plan what to move; see `planMerge`
 * @param into the household id everything becomes part of
 */
export function mergeHousehold({
  plan,
  from,
  into,
  profileId,
  pending,
}: {
  plan: MergePlan;
  from: string;
  into: string;
  profileId: string;
  pending: StrandedHousehold[];
}) {
  return db.transaction(async (tx) => {
    // The household stamp is what the server checks and what sync filters on. Miss one and the
    // row is unreachable.
    for (const group of plan.restamp) {
      const table = MERGE_TABLES[group.entity];
      await tx.update(table).set({ householdId: into }).where(inArray(table.id, group.ids));
    }

    // The guest's own person folds into the person who already exists, so anything that pointed
    // at them has to point somewhere real before they're deleted.
    if (plan.absorbPerson) {
      const { from: guestPerson, to: selfPerson } = plan.absorbPerson;
      if (plan.reownLists.length) {
        await tx
          .update(t.lists)
          .set({ ownerId: selfPerson })
          .where(inArray(t.lists.id, plan.reownLists));
      }
      if (plan.reattributeReflections.length) {
        await tx
          .update(t.reflections)
          .set({ personId: selfPerson })
          .where(inArray(t.reflections.id, plan.reattributeReflections));
      }
      await tx.delete(t.people).where(eq(t.people.id, guestPerson));
    }

    await tx
      .update(t.profiles)
      .set({ pendingMerge: pending.filter((entry) => entry.household !== from) })
      .where(eq(t.profiles.id, profileId));
  });
}

/** The table behind each entity a merge re-stamps. */
const MERGE_TABLES = {
  people: t.people,
  trips: t.trips,
  lists: t.lists,
  items: t.items,
  itemGroups: t.itemGroups,
  groupItems: t.groupItems,
  reflections: t.reflections,
  tasks: t.tasks,
} satisfies Record<MergeEntity, unknown>;

/**
 * Adds a to-do to a list. Starts not done.
 *
 * @param sortOrder caller passes max+1, like `addItem`
 */
export async function addTask({
  listId,
  householdId,
  name,
  sortOrder,
}: {
  listId: string;
  householdId: string;
  name: string;
  sortOrder: number;
}) {
  return db.insert(t.tasks).values({
    id: id(),
    name,
    done: false,
    sortOrder,
    householdId,
    createdAt: new Date(),
    listId,
  });
}

export async function updateTask(taskId: string, patch: { name?: string; done?: boolean }) {
  return db.update(t.tasks).set(patch).where(eq(t.tasks.id, taskId));
}

export async function deleteTask(taskId: string) {
  return db.delete(t.tasks).where(eq(t.tasks.id, taskId));
}

/** Removes an item and, if it's a kit, everything inside it. */
export async function deleteItem(itemId: string, childIds: string[] = []) {
  return db.delete(t.items).where(inArray(t.items.id, [itemId, ...childIds]));
}

export async function updateItem(
  itemId: string,
  patch: {
    name?: string;
    note?: string;
    qty?: number;
    consumable?: boolean;
    /** See lib/checkReasons.ts. Only meaningful alongside `consumable`. */
    checkReason?: string;
    sharing?: string;
    oneOff?: boolean;
  },
) {
  return db.update(t.items).set(patch).where(eq(t.items.id, itemId));
}

/** Persists a list's open/closed state onto the profile. See listPrefs.ts for the rules. */
export function setListExpanded({
  profileId,
  prefs,
  listId,
  expanded,
  ownerPersonId,
  myPersonId,
}: {
  profileId: string;
  prefs: ListPrefs;
  listId: string;
  expanded: boolean;
  ownerPersonId?: string;
  myPersonId?: string;
}) {
  const next = withExpanded(prefs, listId, expanded, ownerPersonId, myPersonId);
  return setProfile(profileId, { listPrefs: next });
}

/**
 * Adds someone to the household.
 *
 * People are not logins: Walker gets a list without ever getting an account. Adding a person
 * does NOT retroactively give them lists on existing trips — those were seeded when the trip
 * was created, and silently mutating a trip you already packed would be worse than the gap.
 */
export async function addPerson({
  householdId,
  name,
  stage,
}: {
  householdId: string;
  name: string;
  stage?: t.Stage;
}) {
  return db.insert(t.people).values({ id: id(), name, householdId, stage, createdAt: new Date() });
}

export async function setPersonStage(personId: string, stage: t.Stage) {
  return db.update(t.people).set({ stage }).where(eq(t.people.id, personId));
}

/**
 * Renames the household. Worth having its own name because invitations will quote it: "Jared
 * invited you to My household" reads like a bug.
 */
export async function renameHousehold(householdId: string, name: string) {
  return db.update(t.households).set({ name }).where(eq(t.households.id, householdId));
}

/** Records that first-run onboarding is done, so no device asks again. */
export function finishOnboarding(profileId: string) {
  return setProfile(profileId, { onboardedAt: new Date() });
}

/**
 * Renames a person, and the lists that still carry the name they were given.
 *
 * A person's list is titled with their name when it's made, so it follows the rename when it
 * still holds the old name, or a name the app wrote ("Me", the email the server stands in with).
 * A list somebody retitled keeps its title.
 */
export async function renamePerson(personId: string, name: string) {
  return db.transaction(async (tx) => {
    const [person] = await tx.select().from(t.people).where(eq(t.people.id, personId));
    await tx.update(t.people).set({ name }).where(eq(t.people.id, personId));

    const owned = await tx.select().from(t.lists).where(eq(t.lists.ownerId, personId));
    const follow = owned.filter((list) => list.name === person?.name || isUnchosenName(list.name));
    if (follow.length) {
      await tx
        .update(t.lists)
        .set({ name })
        .where(
          inArray(
            t.lists.id,
            follow.map((list) => list.id),
          ),
        );
    }
  });
}

/**
 * Brings one person onto a trip: attendee link and a list, together.
 *
 * Both halves, always. Giving someone a list without recording that they went would leave the
 * trip describing itself wrongly to the suggestion engine — and "who was on it" is one of the
 * few signals strong enough to matter.
 */
export function addListForPerson({
  tripId,
  householdId,
  person,
  sortOrder,
}: {
  tripId: string;
  householdId: string;
  person: { id: string; name: string };
  sortOrder: number;
}) {
  return db.transaction(async (tx) => {
    await linkAttendees(tx, tripId, [person.id], householdId);
    await tx.insert(t.lists).values({
      id: id(),
      name: person.name,
      kind: 'outbound',
      sortOrder,
      tripId,
      ownerId: person.id,
      householdId,
      createdAt: new Date(),
    });
  });
}

/** Updates fields on the user's own profile. */
async function setProfile(profileId: string, patch: Partial<typeof t.profiles.$inferInsert>) {
  return db.update(t.profiles).set(patch).where(eq(t.profiles.id, profileId));
}
