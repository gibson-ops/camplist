/**
 * Camplist's data model as the phone stores it: Drizzle tables over PowerSync's SQLite.
 *
 * The server's Postgres schema (`api/src/schema.ts`) is the source of truth for tables and
 * columns, and a test in `api/` fails if the two drift. What things MEAN is documented here,
 * because this is where the app's rules live.
 *
 * Model in one breath:
 *   household → people + trips → lists → items, with reusable kits and post-trip reflections.
 *
 * Tenancy:
 *   - A HOUSEHOLD is the sharing unit (Jared + Brooke + Walker). Everything is scoped to one.
 *   - A PROFILE is a login (a Better Auth user, guest or signed in). A PERSON is who an item is
 *     FOR — Walker is a person with no login, so people are deliberately NOT profiles.
 *   - Every household-scoped row carries `householdId`, which is what the server checks
 *     uploads against and what the sync streams filter on.
 *
 * How "who is this for" works, and why it is NOT a per-item badge:
 *   - A LIST is owned by a person (`lists.ownerId`), so on Jared's list every item is Jared's.
 *     Showing a per-item person marker there is pure noise, which is why rows don't carry one.
 *   - The SHARED list holds only what belongs to nobody in particular. Anything each of you
 *     brings your own of is MATERIALIZED PER PERSON — three sleeping bags are three rows on
 *     three lists, not one row with a badge. One row covering three people means Jared ticking
 *     his own marks it packed while Walker's is still by the door.
 *   - `items.sharing` survives as a property of a SUGGESTION — 'one' goes to the shared list,
 *     'each' is copied to every person's — and is inert once an item is stored.
 *   - `itemAssignees` survives for the narrower case ("each of the adults"), but it is a
 *     refinement of a shared item, not the primary way the app answers "whose is this".
 *
 * Storage rules PowerSync imposes (it only has text, integer and real):
 *   - Booleans are integers 1/0; Drizzle's boolean mode converts them.
 *   - Dates are ISO text (`isoDate` below); JSON is text (`json` below).
 *   - Many-to-many links are join tables with id `${fromId}:${toId}` and the household on
 *     every row, so a join row syncs to exactly the people who can see both ends.
 *   - Constraints (foreign keys, unique) are not enforced on the phone; the server enforces them.
 */
import { relations } from 'drizzle-orm';
import { customType, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Reads an ISO timestamp as PowerSync stores it: `2027-03-01T15:30:00.000000Z`, microseconds
 * included. Older rows written by the app itself have milliseconds; both parse.
 */
function parseDate(value: string): Date {
  return new Date(value.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'));
}

/** A timestamp stored as ISO text and read back as a `Date`. */
const isoDate = customType<{ data: Date; driverData: string }>({
  dataType: () => 'text',
  toDriver: (value) => value.toISOString(),
  fromDriver: (value) => parseDate(value),
});

/** JSON stored as text. Typed `unknown` unless a column says otherwise. */
const json = <T = unknown>(name: string) => text(name, { mode: 'json' }).$type<T>();

// --- identity -------------------------------------------------------------
// One profile per identity, including a GUEST identity — the app creates a profile on
// first launch before any sign-in exists (see mobile/lib/useSession.ts).
export const profiles = sqliteTable('profiles', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  avatarUrl: text('avatar_url'),
  // Expo push token, refreshed on launch; the engine reads these to send trip reminders.
  pushToken: text('push_token'),
  /**
   * Explicit list expand/collapse OVERRIDES only: `{ [listId]: boolean }`.
   *
   * Deliberately not a full map of every list's state. The default is "my list and the
   * shared list open, everyone else's closed", and the app can't know that Walker's list
   * is actually Jared's job. Recording only the lists the user has explicitly toggled
   * means untouched lists keep following the default, and changing that default later
   * won't fight stale stored values. Lives on the profile (not device storage) so the
   * choice follows the user across devices.
   */
  listPrefs: json<Record<string, boolean>>('list_prefs'),
  /**
   * Household ids this account left behind as a guest, waiting to be merged in: `string[]`.
   *
   * Written when someone who packed trips as a guest signs in with an email that ALREADY has
   * an account. The account becomes theirs and the server grants it the guest's households, so
   * the guest's trips are still readable but belong to a household the app no longer shows. Without a note of where they went they are, as far as
   * anyone can tell, gone.
   *
   * ON THE PROFILE RATHER THAN THE DEVICE, which is the part that isn't obvious. The guest's
   * households belong to the USER, not to the phone it was created on, so any device signed into
   * this account can finish the merge — including a replacement phone, after the original is
   * lost. Device storage would strand the data on the one machine that can no longer see it.
   *
   * Cleared entry by entry as each household is drained. See mobile/lib/merge.ts.
   */
  pendingMerge: json('pending_merge'),
  /**
   * When first-run onboarding was finished, or skipped. Absent means show it.
   *
   * A flag rather than an inference ("do they have trips yet?"), because the two answers
   * differ for the person this exists to help: someone reinstalling, or opening the app on a
   * second device, is brand new as far as the device is concerned and has no trips on it. An
   * inference would make them introduce themselves again every time.
   *
   * It also makes the short-circuit automatic. A new device starts as a guest with no flag
   * and gets onboarding; the moment they sign in, their real profile arrives with the flag
   * already set and onboarding disappears — without anyone having to declare up front that
   * they're a returning user, which is the one thing a new user can't be asked to know.
   */
  onboardedAt: isoDate('onboarded_at'),
  createdAt: isoDate('created_at').notNull(),
  // Better Auth user id; guest or signed in.
  userId: text('user_id'),
});
// --- tenancy --------------------------------------------------------------
export const households = sqliteTable('households', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: isoDate('created_at').notNull(),
});
// profile ↔ household join. Server-only writes (invites are privileged).
export const householdMembers = sqliteTable('household_members', {
  id: text('id').primaryKey(),
  role: text('role').notNull(), // 'owner' | 'member'
  joinedAt: isoDate('joined_at').notNull(),
  profileId: text('profile_id'),
  householdId: text('household_id'),
});
// Who an item can be FOR. Not every person has a login (kids), so this is its own entity.
export const people = sqliteTable('people', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  color: text('color'), // UI accent so lists scan fast
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  // A person MAY correspond to a login (Jared, Brooke) or not (Walker).
  profileId: text('profile_id'),
  /**
   * Adult, teen or kid; empty is an adult. Decides which per-person suggestions reach their list:
   * a toddler needs a toothbrush, not a phone charger or a passport check.
   */
  stage: text('stage').$type<Stage>(),
});

export type Stage = 'adult' | 'teen' | 'kid';
export const invitations = sqliteTable('invitations', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  token: text('token'), // unused: an invitation is accepted by signing in with its email
  status: text('status').notNull(), // 'pending' | 'accepted' | 'revoked'
  createdAt: isoDate('created_at').notNull(),
  householdId: text('household_id'),
  /** The person the invitee becomes when they sign in with this email. */
  personId: text('person_id'),
});
// --- trips & lists --------------------------------------------------------
/**
 * A trip is also THE QUERY that drives suggestions.
 *
 * Every optional field below exists to be cross-referenced against past trips: "what did
 * we take the last time these four went car camping somewhere cold with a fishing rod".
 * That's the product. So the metadata is not decoration on a packing list — a trip with
 * only a name can't be matched to anything, and the app has nothing to suggest.
 *
 * Every axis below is OPEN — the user can add to any of them, and the app ships seeds
 * rather than a closed set (see mobile/lib/seeds.ts). What keeps that from wrecking
 * matching isn't a vocabulary, it's canonicalization: a new value adopts a spelling already
 * in play, so "cold" / "Cold nights" / "COLD NIGHTS" converge on one instead of becoming
 * three facts. Free text that ISN'T asked to match still exists — that's `notes`.
 */
export const trips = sqliteTable('trips', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  // Free text, but the form suggests previous destinations so repeat trips converge on one
  // spelling instead of "Uintas" / "the Uintas" / "Uinta Mtns".
  destination: text('destination'),
  notes: text('notes'),
  // When you LEAVE HOME (not a flight time) — drives the pre-departure reminder, and is
  // the source for time-of-year. Season is DERIVED from this, never stored: a stored
  // season silently goes stale the moment a trip gets rescheduled.
  departAt: isoDate('depart_at'),
  // When you get back — drives the post-trip reflection prompt.
  returnAt: isoDate('return_at'),
  /**
   * THREE MULTI-VALUE AXES, each predicting a different chunk of the list. Stored as the
   * LABELS the user sees, exactly like activities and conditions — the app ships seeds for
   * each, not a closed set.
   *
   * These were briefly closed sets of stable ids, justified as structural. Nothing branched
   * on them, and no such list is ever finished: the travel axis shipped with "Train or boat"
   * as a single option, which is what an incomplete enumeration looks like. There is no
   * complete list of ways to sleep somewhere either.
   *
   * `tripTypes` is the seed key — it decides which lodging, activities and conditions get
   * offered FIRST, and falls back to a generic set for a type nobody seeded. `travelModes`
   * is separate because flying constrains a list harder than almost anything (bag weight,
   * liquids, nothing with fuel in it) and none of that follows from where you sleep.
   *
   * Multiple values weaken a rule rather than compounding it: seeds UNION across them, but
   * a rule that DROPS something only fires when its axis holds nothing else. One leg of a
   * trip must not suppress another leg's gear.
   */
  tripTypes: json<string[]>('trip_types'), // string[] — 'Camping' | 'Vacation' | ... | anything
  travelModes: json<string[]>('travel_modes'), // string[] — 'Driving' | 'Flying' | ... | anything
  lodgings: json<string[]>('lodgings'), // string[] — 'Tent' | 'Hotel' | ... | anything
  /**
   * DEPRECATED, all four. Two generations of the same three axes:
   *
   *   setting                          camping-only, one value
   *   tripType / travel / lodging      widened past camping, still one value each
   *
   * A trip has legs. It can be camping AND visiting people, driving out and flying back,
   * a tent one night and a spare room the next — so every axis holds a LIST now. These are
   * still read as a fallback so existing trips keep their answers; drop all four in one
   * pass once nothing writes them (see mobile/lib/tripMeta.ts, LEGACY_AXIS_LABELS).
   */
  tripType: text('trip_type'),
  travel: text('travel'),
  lodging: text('lodging'),
  setting: text('setting'),
  /**
   * The multi-value axes. Same rules as the three above.
   *
   * Labels, not ids: a slug round-trip mangles real text ("OHV" comes back "Ohv", along
   * with every place name and brand). Slugs are used only to compare, and a new tag adopts
   * the spelling already in play so a household converges on one. The lists in tripMeta.ts
   * are SEEDS — they make the first trip useful before there's history to learn from, and
   * history outranks them after that.
   */
  activities: json<string[]>('activities'), // string[]
  conditions: json<string[]>('conditions'), // string[] — expected weather and constraints
  status: text('status').notNull(), // 'planning' | 'active' | 'archived'
  // Any trip can be reused as a starting point; templates are the explicitly curated ones.
  isTemplate: integer('is_template', { mode: 'boolean' }).notNull(),
  tags: json<string[]>('tags'), // string[] — free-form escape hatch, not part of matching
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  // Clone lineage: which past trip this one was generated from.
  clonedFromId: text('cloned_from_id'),
});
export const lists = sqliteTable('lists', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /**
   * 'outbound' = what to bring · 'return' = what to re-pack so it doesn't get left behind.
   *
   * A return list is EARNED, never a copy of the outbound one. Breaking camp is the worst
   * moment this app will ever be used in — tired, dirty, half-packed, no signal — and a
   * ninety-item re-check there is the bloat problem at its most expensive. It holds only
   * what actually gets left: things unpacked and used on site, and whatever a
   * `leave_behind` reflection has named before.
   */
  kind: text('kind').notNull(),
  sortOrder: real('sort_order'),
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  tripId: text('trip_id'),
  // null owner = a shared list everyone works from.
  ownerId: text('owner_id'),
});
export const items = sqliteTable('items', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  note: text('note'),
  qty: real('qty').notNull(),
  category: text('category'), // 'shelter' | 'kitchen' | 'clothing' | ...
  tags: json<string[]>('tags'), // string[] — feeds the offline suggestion engine
  /**
   * Runs out and needs restocking (propane, garbage bags, soap).
   *
   * ONLY MEANINGFUL INSIDE A KIT, which is where its single consequence lives: a kit can't be
   * marked packed while its consumable children are unverified. On a top-level row there is no
   * gate to fail and ticking the item is already the check — you cannot pack zero diapers. A
   * diaper BAG you can pack while the diapers in it ran out months ago, and that gap is the
   * entire reason the flag exists. So it isn't offered, shown, or written outside a kit.
   */
  consumable: integer('consumable', { mode: 'boolean' }).notNull(),

  /**
   * WHY it needs a look — 'empty' | 'charged' | 'clean' | 'serviced' | 'expired'.
   *
   * `consumable` says a kit gates on this item; this says what the gate should ask. Depletion
   * was only ever one instance of the real idea: a thing can be sitting in the box and still not
   * usable. Batteries need charging, towels need washing, a stove needs its jet cleaned, a first
   * aid kit goes out of date. All of them are "it's in there and it isn't ready", which is
   * exactly the failure a packing list should catch, and none of them are running out.
   *
   * The reason is what the check screen says out loud, which is why it's a word and not a set of
   * flags — "Lantern — charged?" is a different instruction from "Lantern — check".
   *
   * OPTIONAL, AND ABSENT MEANS 'empty'. Every item flagged before this field existed means
   * depletion, because that is all `consumable` could mean. `reasonOf` in lib/checkReasons.ts is
   * the single place that collapses the two, so nothing else needs to know the history.
   */
  checkReason: text('check_reason'),

  /**
   * Whether this kit content is good to go. Two states, unlike `state`'s three.
   *
   * A SEPARATE FIELD BECAUSE `state` CANNOT ANSWER IT. Contents that need no verifying are
   * green by default, and they can still be unticked by hand — "sometimes I want to mark an
   * item that doesn't usually need checking as needing to be checked". Stored as `unpacked`
   * those two are indistinguishable: untouched-and-fine looks exactly like
   * deliberately-flagged. So the check is recorded on its own rather than inferred.
   *
   * ABSENT MEANS "WORK IT OUT", which is what keeps this migration-free: an item nobody has
   * ticked either way is good if it needs no look, and otherwise takes whatever the old
   * three-state cycle left behind. `isContentChecked` in lib/kitChecks.ts is the one place
   * that chain lives.
   */
  checked: integer('checked', { mode: 'boolean' }),

  /**
   * Kept out of the learning loop: a thing this trip needed and no future trip will.
   *
   * A wedding gift on the way to a campsite, a permit for one river, a costume for one party.
   * Without this they are packed once and then offered forever, because history is the whole
   * basis of suggestion and history cannot tell "we needed this" from "we need this".
   *
   * Read in exactly one place — `itemsOf` in lib/itemHistory.ts, the funnel every
   * history-derived suggestion passes through — so anything built on that history later
   * inherits the opt-out rather than having to remember it.
   *
   * NOT the same as dismissing. Dismissal is the same judgement made a trip too late, after
   * the bad suggestion has already been offered; this is it made while the thing is in your
   * hand and you know.
   */
  oneOff: integer('one_off', { mode: 'boolean' }),
  // Packing progress: unpacked → packed → loaded (in the car).
  state: text('state').notNull(),
  // 'each' = every assignee brings their own · 'one' = one covers all assignees.
  sharing: text('sharing').notNull(),
  sortOrder: real('sort_order'),
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  // Unset on kit contents, which hang off `parentId` instead.
  listId: text('list_id'),
  // Set when this item IS a kit on a list.
  groupId: text('group_id'),
  // The kit item this is packed inside, for this trip only.
  parentId: text('parent_id'),
});
// --- reusable kits (the camp kitchen box) ---------------------------------
/**
 * Something to do before the trip ("stop the mail", "fill the propane"), on a list beside its
 * packing items.
 *
 * ITS OWN TABLE, NOT AN ITEM WITH A FLAG. An item moves unpacked → packed → loaded, which is a
 * question of where a thing is; a to-do is done or it isn't. Folding them into `items` would put
 * to-dos into the pack cycle, the kit gate and the suggestion history, none of which fit them.
 * See ROADMAP.md, "To-do lists".
 */
export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  done: integer('done', { mode: 'boolean' }).notNull(),
  sortOrder: real('sort_order'),
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  listId: text('list_id').notNull(),
});

export const itemGroups = sqliteTable('item_groups', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  tags: json<string[]>('tags'), // string[]
  // Last time its consumables were confirmed stocked — drives the restock nudge.
  lastVerifiedAt: isoDate('last_verified_at'),
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
});
// The template contents of a kit (not tied to any one trip).
export const groupItems = sqliteTable('group_items', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  qty: real('qty').notNull(),
  category: text('category'),
  consumable: integer('consumable', { mode: 'boolean' }).notNull(),
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  groupId: text('group_id'),
});
// --- the learning loop ----------------------------------------------------
/**
 * Post-trip notes that make the NEXT trip's list better. Captured offline, synced later.
 *
 * A reflection is a DISAMBIGUATION, not a journal entry. The app finishes every trip
 * holding signals it can't interpret — above all, items that were on the list and never
 * got packed. That single fact means four different things, and two of them point the
 * opposite way from the other two:
 *
 *   forgot    → suggest it HARDER next time
 *   skipped   → decided against it; demote for trips shaped like this one
 *   didnt_fit → wasn't relevant; demote for this trip TYPE
 *   mistracked→ it went in the car, nobody ticked it. Learn nothing.
 *
 * Guessing between them is worse than not asking, which is why the reflection prompt is a
 * tap per item rather than a blank box. Anything the app can already answer for itself
 * must not be asked.
 *
 * Scope matters as much as the answer: "didn't need camp chairs" while BACKPACKING must
 * not take chairs off a car-camping list. The trip link carries the shape, so a demotion
 * can always be scoped to trips like the one it came from.
 */
export const reflections = sqliteTable('reflections', {
  id: text('id').primaryKey(),
  /**
   * 'wished_had'   — should have brought it (→ suggest next time). The ONLY input that can
   *                  add something never packed before; history alone can't produce it.
   * 'didnt_need'   — brought it, never used it (→ demote for this trip shape)
   * 'forgot'       — was on the list, never packed, and should have been
   * 'skipped'      — was on the list, deliberately left home (→ demote, do NOT flag)
   * 'didnt_fit'    — was on the list and irrelevant to this kind of trip
   * 'mistracked'   — was packed; the checkbox is what failed. Carries no learning signal.
   * 'dismissed'    — a suggestion turned down before the trip. Recorded because otherwise
   *                  "offered and ignored" is indistinguishable from "never offered", and
   *                  a suggestion nobody ever takes has to be able to stop appearing.
   * 'leave_behind' — tends to get left at the campsite (→ earns a place on the return list)
   * 'restock'      — a consumable ran out (→ flag the kit)
   */
  kind: text('kind').notNull(),
  /**
   * What it's ABOUT, when there's no item to link to.
   *
   * `wished_had` and `dismissed` are the cases: you can't link to the sleeping pad you
   * didn't bring. Without this the only record is free-text `note`, which cannot be matched
   * — "2nd lantern" / "another lantern" / "spare lantern" is one fact typed three ways, and
   * three ways is the same as zero. Stored and canonicalized exactly like a trip tag: the
   * label the user sees, compared by slug, adopting a spelling already in play.
   */
  name: text('name'),
  note: text('note'),
  // Cleared once it has been acted on (folded into a list or kit).
  resolved: integer('resolved', { mode: 'boolean' }).notNull(),
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  tripId: text('trip_id'),
  // The item this is about, absent for "wished I had X".
  itemId: text('item_id'),
  personId: text('person_id'),
  // The profile that wrote it.
  authorId: text('author_id'),
  groupId: text('group_id'),
});
// Scheduled nudges. The engine mirrors these into QStash and stamps sentAt on delivery.
export const reminders = sqliteTable('reminders', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // 'pre_departure' | 'reflection' | 'restock'
  scheduledFor: isoDate('scheduled_for').notNull(),
  sentAt: isoDate('sent_at'),
  // QStash message id, so a rescheduled trip can cancel the old message.
  externalId: text('external_id'),
  householdId: text('household_id').notNull(),
  createdAt: isoDate('created_at').notNull(),
  tripId: text('trip_id'),
});

// --- many-to-many join tables ------------------------------------------------------------------

/** A join table row: `id` is `${fromId}:${toId}`, so linking twice is the same row. */
const joinTable = <Name extends string>(name: Name) =>
  sqliteTable(name, {
    id: text('id').primaryKey(),
    fromId: text('from_id').notNull(),
    toId: text('to_id').notNull(),
    householdId: text('household_id').notNull(),
  });

/** Which households a profile can see. Written by the server; the app only reads it. */
export const profileHouseholds = joinTable('profile_households');
/**
 * Who is actually GOING (trip → person). Deliberately not inferred from "who has a list on
 * this trip", because those are two different facts: Walker can come without owning a list,
 * and a list can outlive someone dropping out. Also the cleanest signal suggestions have —
 * "trips with roughly these people".
 */
export const tripAttendees = joinTable('trip_attendees');
/** Which people an item covers (item → person). None = the whole household. */
export const itemAssignees = joinTable('item_assignees');

// --- relations: what `db.query.<table>.findMany({ with })` can follow --------------------------

export const profilesRelations = relations(profiles, ({ many }) => ({
  householdMemberships: many(householdMembers),
  householdLinks: many(profileHouseholds),
  personas: many(people),
  reflections: many(reflections),
}));

export const householdsRelations = relations(households, ({ many }) => ({
  members: many(householdMembers),
  profileLinks: many(profileHouseholds),
  people: many(people),
  invitations: many(invitations),
  trips: many(trips),
  itemGroups: many(itemGroups),
}));

export const householdMembersRelations = relations(householdMembers, ({ one }) => ({
  profile: one(profiles, { fields: [householdMembers.profileId], references: [profiles.id] }),
  household: one(households, {
    fields: [householdMembers.householdId],
    references: [households.id],
  }),
}));

export const peopleRelations = relations(people, ({ one, many }) => ({
  household: one(households, { fields: [people.householdId], references: [households.id] }),
  profile: one(profiles, { fields: [people.profileId], references: [profiles.id] }),
  tripLinks: many(tripAttendees),
  ownedLists: many(lists),
  assignedItemLinks: many(itemAssignees),
  reflections: many(reflections),
}));

export const invitationsRelations = relations(invitations, ({ one }) => ({
  household: one(households, { fields: [invitations.householdId], references: [households.id] }),
}));

export const tripsRelations = relations(trips, ({ one, many }) => ({
  household: one(households, { fields: [trips.householdId], references: [households.id] }),
  clonedFrom: one(trips, {
    fields: [trips.clonedFromId],
    references: [trips.id],
    relationName: 'clones',
  }),
  clones: many(trips, { relationName: 'clones' }),
  attendeeLinks: many(tripAttendees),
  lists: many(lists),
  reflections: many(reflections),
  reminders: many(reminders),
}));

export const listsRelations = relations(lists, ({ one, many }) => ({
  trip: one(trips, { fields: [lists.tripId], references: [trips.id] }),
  owner: one(people, { fields: [lists.ownerId], references: [people.id] }),
  items: many(items),
  tasks: many(tasks),
}));

export const tasksRelations = relations(tasks, ({ one }) => ({
  list: one(lists, { fields: [tasks.listId], references: [lists.id] }),
}));

export const itemsRelations = relations(items, ({ one, many }) => ({
  list: one(lists, { fields: [items.listId], references: [lists.id] }),
  group: one(itemGroups, { fields: [items.groupId], references: [itemGroups.id] }),
  parent: one(items, {
    fields: [items.parentId],
    references: [items.id],
    relationName: 'children',
  }),
  children: many(items, { relationName: 'children' }),
  assigneeLinks: many(itemAssignees),
  reflections: many(reflections),
}));

export const itemGroupsRelations = relations(itemGroups, ({ one, many }) => ({
  household: one(households, { fields: [itemGroups.householdId], references: [households.id] }),
  items: many(items),
  contents: many(groupItems),
  reflections: many(reflections),
}));

export const groupItemsRelations = relations(groupItems, ({ one }) => ({
  group: one(itemGroups, { fields: [groupItems.groupId], references: [itemGroups.id] }),
}));

export const reflectionsRelations = relations(reflections, ({ one }) => ({
  trip: one(trips, { fields: [reflections.tripId], references: [trips.id] }),
  item: one(items, { fields: [reflections.itemId], references: [items.id] }),
  person: one(people, { fields: [reflections.personId], references: [people.id] }),
  author: one(profiles, { fields: [reflections.authorId], references: [profiles.id] }),
  group: one(itemGroups, { fields: [reflections.groupId], references: [itemGroups.id] }),
}));

export const remindersRelations = relations(reminders, ({ one }) => ({
  trip: one(trips, { fields: [reminders.tripId], references: [trips.id] }),
}));

export const profileHouseholdsRelations = relations(profileHouseholds, ({ one }) => ({
  profile: one(profiles, { fields: [profileHouseholds.fromId], references: [profiles.id] }),
  household: one(households, {
    fields: [profileHouseholds.toId],
    references: [households.id],
  }),
}));

export const tripAttendeesRelations = relations(tripAttendees, ({ one }) => ({
  trip: one(trips, { fields: [tripAttendees.fromId], references: [trips.id] }),
  person: one(people, { fields: [tripAttendees.toId], references: [people.id] }),
}));

export const itemAssigneesRelations = relations(itemAssignees, ({ one }) => ({
  item: one(items, { fields: [itemAssignees.fromId], references: [items.id] }),
  person: one(people, { fields: [itemAssignees.toId], references: [people.id] }),
}));
