/**
 * The Postgres schema: the source of truth for every table.
 *
 * Conventions the phone depends on (`mobile/lib/schema.ts` holds the SQLite side, and
 * `test/schema.test.ts` fails when the two drift):
 * - Tables and columns are snake_case; every id is text.
 * - A one-to-one or many-to-one link is a `<label>_id` column on the row that holds it.
 * - A many-to-many link is a join table named after the link, with columns `from_id`, `to_id`
 *   and `household_id`, and id `<from_id>:<to_id>`.
 * - Every household-scoped row carries `household_id`: the sync streams and the upload checks
 *   both key on it.
 * - Apart from join tables' three columns, nothing is NOT NULL and nothing has a default: rows
 *   come from phones as written.
 *
 * Property names are the app's camelCase attribute names, so relational queries return rows
 * shaped the way `mobile/lib/` logic reads them. What each table and column means is documented
 * in `mobile/lib/schema.ts`.
 *
 * A new synced table also needs adding to the `powersync` publication (in its migration) and
 * to `powersync/sync-config.yaml`.
 */
import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  type PgColumn,
} from 'drizzle-orm/pg-core';

export * from './authSchema.ts';

const id = () => text('id').primaryKey();
const date = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** One index per link column, named `<table>_<column>_idx` (`<column>` without its quotes). */
const indexes = (table: string, columns: PgColumn[]) =>
  columns.map((column) => index(`${table}_${column.name}_idx`).on(column));

/** A many-to-many link's join table. */
const joinTable = <Name extends string>(name: Name) =>
  pgTable(
    name,
    {
      id: id(),
      fromId: text('from_id').notNull(),
      toId: text('to_id').notNull(),
      householdId: text('household_id').notNull(),
    },
    (t) => indexes(name, [t.fromId, t.toId, t.householdId]),
  );

// --- tables ----------------------------------------------------------------------------------

export const profiles = pgTable(
  'profiles',
  {
    id: id(),
    name: text('name'),
    avatarUrl: text('avatar_url'),
    pushToken: text('push_token'),
    listPrefs: jsonb('list_prefs'),
    pendingMerge: jsonb('pending_merge'),
    onboardedAt: date('onboarded_at'),
    createdAt: date('created_at'),
    /** Better Auth's user id. Not a foreign key: a guest's user row is deleted when it links. */
    userId: text('user_id'),
  },
  (t) => indexes('profiles', [t.userId]),
);

export const households = pgTable('households', {
  id: id(),
  name: text('name'),
  createdAt: date('created_at'),
});

export const householdMembers = pgTable(
  'household_members',
  {
    id: id(),
    role: text('role'),
    joinedAt: date('joined_at'),
    profileId: text('profile_id'),
    householdId: text('household_id'),
  },
  (t) => indexes('household_members', [t.profileId, t.householdId]),
);

export const people = pgTable(
  'people',
  {
    id: id(),
    name: text('name'),
    color: text('color'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    profileId: text('profile_id'),
    stage: text('stage'),
  },
  (t) => indexes('people', [t.householdId, t.profileId]),
);

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    email: text('email'),
    token: text('token'),
    status: text('status'),
    createdAt: date('created_at'),
    householdId: text('household_id'),
    /** The person the invitee becomes: signing in links this person to their profile. */
    personId: text('person_id'),
  },
  (t) => indexes('invitations', [t.householdId]),
);

export const trips = pgTable(
  'trips',
  {
    id: id(),
    name: text('name'),
    destination: text('destination'),
    notes: text('notes'),
    departAt: date('depart_at'),
    returnAt: date('return_at'),
    tripTypes: jsonb('trip_types'),
    travelModes: jsonb('travel_modes'),
    lodgings: jsonb('lodgings'),
    tripType: text('trip_type'),
    travel: text('travel'),
    lodging: text('lodging'),
    setting: text('setting'),
    activities: jsonb('activities'),
    conditions: jsonb('conditions'),
    status: text('status'),
    isTemplate: boolean('is_template'),
    tags: jsonb('tags'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    clonedFromId: text('cloned_from_id'),
  },
  (t) => indexes('trips', [t.householdId, t.clonedFromId]),
);

export const lists = pgTable(
  'lists',
  {
    id: id(),
    name: text('name'),
    kind: text('kind'),
    sortOrder: doublePrecision('sort_order'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    tripId: text('trip_id'),
    ownerId: text('owner_id'),
  },
  (t) => indexes('lists', [t.householdId, t.tripId, t.ownerId]),
);

export const items = pgTable(
  'items',
  {
    id: id(),
    name: text('name'),
    note: text('note'),
    qty: doublePrecision('qty'),
    category: text('category'),
    tags: jsonb('tags'),
    consumable: boolean('consumable'),
    checkReason: text('check_reason'),
    checked: boolean('checked'),
    oneOff: boolean('one_off'),
    state: text('state'),
    sharing: text('sharing'),
    sortOrder: doublePrecision('sort_order'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    listId: text('list_id'),
    groupId: text('group_id'),
    parentId: text('parent_id'),
  },
  (t) => indexes('items', [t.householdId, t.listId, t.groupId, t.parentId]),
);

/** Things to do before the trip, on a list beside its packing items. Done or not; see ROADMAP.md. */
export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    name: text('name'),
    done: boolean('done'),
    sortOrder: doublePrecision('sort_order'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    listId: text('list_id'),
  },
  (t) => indexes('tasks', [t.householdId, t.listId]),
);

export const itemGroups = pgTable(
  'item_groups',
  {
    id: id(),
    name: text('name'),
    description: text('description'),
    tags: jsonb('tags'),
    lastVerifiedAt: date('last_verified_at'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
  },
  (t) => indexes('item_groups', [t.householdId]),
);

export const groupItems = pgTable(
  'group_items',
  {
    id: id(),
    name: text('name'),
    qty: doublePrecision('qty'),
    category: text('category'),
    consumable: boolean('consumable'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    groupId: text('group_id'),
  },
  (t) => indexes('group_items', [t.householdId, t.groupId]),
);

export const reflections = pgTable(
  'reflections',
  {
    id: id(),
    kind: text('kind'),
    name: text('name'),
    note: text('note'),
    resolved: boolean('resolved'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    tripId: text('trip_id'),
    itemId: text('item_id'),
    personId: text('person_id'),
    authorId: text('author_id'),
    groupId: text('group_id'),
  },
  (t) =>
    indexes('reflections', [t.householdId, t.tripId, t.itemId, t.personId, t.authorId, t.groupId]),
);

export const reminders = pgTable(
  'reminders',
  {
    id: id(),
    kind: text('kind'),
    scheduledFor: date('scheduled_for'),
    sentAt: date('sent_at'),
    externalId: text('external_id'),
    householdId: text('household_id'),
    createdAt: date('created_at'),
    tripId: text('trip_id'),
  },
  (t) => indexes('reminders', [t.householdId, t.tripId]),
);

/** profiles ↔ households. Written by the server alongside `household_members`; phones read it. */
export const profileHouseholds = joinTable('profile_households');
/** trips ↔ people: who is going. */
export const tripAttendees = joinTable('trip_attendees');
/** items ↔ people: who an item covers (none = the whole household). */
export const itemAssignees = joinTable('item_assignees');

/**
 * Server only, never synced as data: which users reach which households. The sync streams and
 * the upload checks both read it. Id `<user_id>:<household_id>`.
 */
export const householdAccess = pgTable(
  'household_access',
  {
    id: id(),
    userId: text('user_id').notNull(),
    householdId: text('household_id').notNull(),
  },
  (t) => [unique().on(t.userId, t.householdId), ...indexes('household_access', [t.householdId])],
);

/** The tables phones hold, by name. `mobile/lib/schema.ts` must match these exactly. */
export const syncedTables = {
  profiles,
  households,
  household_members: householdMembers,
  people,
  invitations,
  trips,
  lists,
  items,
  tasks,
  item_groups: itemGroups,
  group_items: groupItems,
  reflections,
  reminders,
  profile_households: profileHouseholds,
  trip_attendees: tripAttendees,
  item_assignees: itemAssignees,
};
export type SyncedTableName = keyof typeof syncedTables;

// --- relations (the app's links, for relational queries) ------------------------------------

export const profilesRelations = relations(profiles, ({ many }) => ({
  households: many(profileHouseholds),
  householdMemberships: many(householdMembers),
  personas: many(people),
  reflections: many(reflections),
}));

export const householdsRelations = relations(households, ({ many }) => ({
  members: many(householdMembers),
  memberProfiles: many(profileHouseholds),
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

export const profileHouseholdsRelations = relations(profileHouseholds, ({ one }) => ({
  profile: one(profiles, { fields: [profileHouseholds.fromId], references: [profiles.id] }),
  household: one(households, { fields: [profileHouseholds.toId], references: [households.id] }),
}));

export const peopleRelations = relations(people, ({ one, many }) => ({
  household: one(households, { fields: [people.householdId], references: [households.id] }),
  profile: one(profiles, { fields: [people.profileId], references: [profiles.id] }),
  trips: many(tripAttendees),
  ownedLists: many(lists),
  assignedItems: many(itemAssignees),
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
    relationName: 'tripClonedFrom',
  }),
  clones: many(trips, { relationName: 'tripClonedFrom' }),
  attendees: many(tripAttendees),
  lists: many(lists),
  reflections: many(reflections),
  reminders: many(reminders),
}));

export const tripAttendeesRelations = relations(tripAttendees, ({ one }) => ({
  trip: one(trips, { fields: [tripAttendees.fromId], references: [trips.id] }),
  person: one(people, { fields: [tripAttendees.toId], references: [people.id] }),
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
    relationName: 'itemParent',
  }),
  children: many(items, { relationName: 'itemParent' }),
  assignees: many(itemAssignees),
  reflections: many(reflections),
}));

export const itemAssigneesRelations = relations(itemAssignees, ({ one }) => ({
  item: one(items, { fields: [itemAssignees.fromId], references: [items.id] }),
  person: one(people, { fields: [itemAssignees.toId], references: [people.id] }),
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
