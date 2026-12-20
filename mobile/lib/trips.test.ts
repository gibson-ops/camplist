/**
 * These assert the SHAPE of what gets written, not that sync works.
 *
 * The shapes are load-bearing and invisible at the call site: a kit's contents must link to
 * their parent and never to a list, or forty kitchen utensils spill onto the trip screen; a
 * trip must arrive with lists already on it, or a new trip asks the user to make an
 * organizational decision before they can write down "sleeping bag". Both are the kind of
 * thing a well-meaning refactor "tidies" away.
 *
 * `lib/db` opens the phone's database and a sync connection at import, so it's swapped for a real
 * Drizzle database over Node's SQLite (test/drizzleDb.ts). Every test reads back the rows a write
 * left behind.
 */
jest.mock('./db', () => {
  const test = require('../test/drizzleDb').createTestDb();
  let counter = 0;
  return { __test: test, db: test.db, id: () => `id-${++counter}` };
});

import { eq } from 'drizzle-orm';
import type { TestDb } from '../test/drizzleDb';
import * as t from './schema';
import {
  addItem,
  addKit,
  addKitContent,
  addListForPerson,
  addPerson,
  addTask,
  advanceItem,
  createTrip,
  deleteTask,
  deleteTrip,
  nextContentState,
  nextState,
  renamePerson,
  setListExpanded,
  setTripAttendees,
  updateTask,
  updateTrip,
} from './trips';

const { __test: test } = jest.requireMock('./db') as { __test: TestDb };
const { db } = test;

/** Statements that changed data, as opposed to reads and BEGIN/COMMIT. */
const writes = () => test.statements.filter((s) => /^(insert|update|delete)/i.test(s.sql));

beforeEach(() => test.clear());

describe('nextState', () => {
  it('advances unpacked to packed to loaded', () => {
    expect(nextState('unpacked')).toBe('packed');
    expect(nextState('packed')).toBe('loaded');
  });

  // Things genuinely come back out of the car. Dead-ending at `loaded` would need a separate
  // undo affordance on every row, which costs more than the occasional extra tap.
  it('wraps from loaded back to unpacked', () => {
    expect(nextState('loaded')).toBe('unpacked');
  });

  it('recovers from an unrecognized state rather than sticking', () => {
    expect(nextState('nonsense' as never)).toBe('packed');
  });
});

describe('advanceItem', () => {
  it('writes only the next state', async () => {
    await db.insert(t.items).values(item({ id: 'item-1', name: 'Tent', state: 'packed' }));
    await advanceItem('item-1', 'packed');

    const [row] = await db.select().from(t.items).where(eq(t.items.id, 'item-1'));
    expect(row).toEqual({ ...rowOf(item({ id: 'item-1', name: 'Tent' })), state: 'loaded' });
  });
});

describe('createTrip', () => {
  const attendees = [
    { id: 'p-jared', name: 'Jared' },
    { id: 'p-walker', name: 'Walker' },
  ];
  const listsOf = (tripId: string) =>
    db.select().from(t.lists).where(eq(t.lists.tripId, tripId)).orderBy(t.lists.sortOrder);

  it('seeds a shared list plus one per attendee', async () => {
    const tripId = await createTrip({ householdId: 'hh-1', name: 'Uintas', attendees });
    const lists = await listsOf(tripId);

    expect(lists).toHaveLength(3);
    expect(lists.map((l) => l.name)).toEqual(['Shared', 'Jared', 'Walker']);
  });

  // Shared sorts first because it holds the expensive, easy-to-forget things (tent, stove)
  // that ruin a trip in a way a forgotten toothbrush does not.
  it('sorts the shared list above the personal ones', async () => {
    const tripId = await createTrip({ householdId: 'hh-1', name: 'Uintas', attendees });
    const lists = await listsOf(tripId);
    expect(lists.map((l) => [l.name, l.sortOrder])).toEqual([
      ['Shared', 0],
      ['Jared', 1],
      ['Walker', 2],
    ]);
  });

  it('leaves the shared list unowned and gives each personal list its owner', async () => {
    const tripId = await createTrip({ householdId: 'hh-1', name: 'Uintas', attendees });
    const [shared, jared, walker] = await listsOf(tripId);

    expect(shared.ownerId).toBeNull();
    expect(jared.ownerId).toBe('p-jared');
    expect(walker.ownerId).toBe('p-walker');
  });

  // The server checks each uploaded row on its own, so a row without its household is refused.
  it('stamps householdId on every record for the permission rules', async () => {
    await createTrip({ householdId: 'hh-1', name: 'Uintas', attendees });
    for (const table of ['trips', 'lists', 'trip_attendees']) {
      const rows = test.rows(table);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.household_id).toBe('hh-1');
    }
  });

  it('creates a planning trip, never a template', async () => {
    const tripId = await createTrip({ householdId: 'hh-1', name: 'Uintas', attendees });
    const [trip] = await db.select().from(t.trips).where(eq(t.trips.id, tripId));
    expect(trip).toMatchObject({ name: 'Uintas', status: 'planning', isTemplate: false });
  });

  it('still produces a usable trip for a one-person household', async () => {
    const tripId = await createTrip({ householdId: 'hh-1', name: 'Solo', attendees: [] });
    expect(await listsOf(tripId)).toHaveLength(1);
  });

  /**
   * Attendance is recorded as trip metadata, not merely implied by which lists exist. Who went
   * is one of the axes past trips get matched on, and it would be lost the moment someone's
   * empty list got tidied away.
   */
  it('records who is going on the trip itself, not just as lists', async () => {
    const tripId = await createTrip({ householdId: 'hh-1', name: 'Uintas', attendees });
    expect(await db.select().from(t.tripAttendees)).toEqual([
      { id: `${tripId}:p-jared`, fromId: tripId, toId: 'p-jared', householdId: 'hh-1' },
      { id: `${tripId}:p-walker`, fromId: tripId, toId: 'p-walker', householdId: 'hh-1' },
    ]);
  });

  it('omits the attendee link entirely when nobody is going', async () => {
    await createTrip({ householdId: 'hh-1', name: 'Solo', attendees: [] });
    expect(test.rows('trip_attendees')).toEqual([]);
  });
});

describe('setTripAttendees', () => {
  const names = new Map([
    ['p-jared', 'Jared'],
    ['p-walker', 'Walker'],
  ]);
  const base = { tripId: 'trip-1', householdId: 'hh-1', names };
  const attending = (...personIds: string[]) =>
    db.insert(t.tripAttendees).values(
      personIds.map((personId) => ({
        id: `trip-1:${personId}`,
        fromId: 'trip-1',
        toId: personId,
        householdId: 'hh-1',
      })),
    );
  const list = (id: string, ownerId?: string) => ({
    id,
    name: id,
    kind: 'outbound',
    tripId: 'trip-1',
    ownerId,
    householdId: 'hh-1',
    createdAt: new Date('2027-01-01T00:00:00Z'),
  });
  const attendeeIds = async () =>
    (await db.select().from(t.tripAttendees)).map((row) => row.toId).sort();

  it('links the newcomer and seeds them a list in one transaction', async () => {
    await attending('p-jared');
    await db.insert(t.lists).values([list('l-shared'), list('l-jared', 'p-jared')]);
    test.statements.length = 0;

    await setTripAttendees({
      ...base,
      current: ['p-jared'],
      next: ['p-jared', 'p-walker'],
      lists: [
        { id: 'l-shared', itemCount: 0 },
        { id: 'l-jared', ownerId: 'p-jared', itemCount: 2 },
      ],
    });

    expect(await attendeeIds()).toEqual(['p-jared', 'p-walker']);
    const [walkers] = await db.select().from(t.lists).where(eq(t.lists.ownerId, 'p-walker'));
    expect(walkers).toMatchObject({ name: 'Walker', tripId: 'trip-1', householdId: 'hh-1' });
    // One transaction: both writes sit between a single BEGIN and COMMIT.
    expect(test.statements.filter((s) => /^begin/i.test(s.sql))).toHaveLength(1);
  });

  // See lib/attendees.test.ts for the rule; this proves the transaction carries it out.
  it('deletes a departing attendee’s list only when it is empty', async () => {
    await attending('p-jared', 'p-walker');
    await db.insert(t.lists).values([list('l-jared', 'p-jared'), list('l-walker', 'p-walker')]);

    await setTripAttendees({
      ...base,
      current: ['p-jared', 'p-walker'],
      next: ['p-jared'],
      lists: [
        { id: 'l-jared', ownerId: 'p-jared', itemCount: 2 },
        { id: 'l-walker', ownerId: 'p-walker', itemCount: 0 },
      ],
    });

    expect(await attendeeIds()).toEqual(['p-jared']);
    expect((await db.select().from(t.lists)).map((l) => l.id)).toEqual(['l-jared']);
  });

  it('leaves a packed list alone when its owner comes off the trip', async () => {
    await attending('p-jared', 'p-walker');
    await db.insert(t.lists).values([list('l-jared', 'p-jared'), list('l-walker', 'p-walker')]);

    await setTripAttendees({
      ...base,
      current: ['p-jared', 'p-walker'],
      next: ['p-jared'],
      lists: [
        { id: 'l-jared', ownerId: 'p-jared', itemCount: 2 },
        { id: 'l-walker', ownerId: 'p-walker', itemCount: 6 },
      ],
    });

    expect((await db.select().from(t.lists)).map((l) => l.id)).toEqual(['l-jared', 'l-walker']);
  });

  // An empty plan must not produce writes: each one is a row PowerSync would upload.
  it('writes nothing when there is nothing to change', async () => {
    await attending('p-jared');
    test.statements.length = 0;

    await setTripAttendees({
      ...base,
      current: ['p-jared'],
      next: ['p-jared'],
      lists: [{ id: 'l-jared', ownerId: 'p-jared', itemCount: 2 }],
    });

    expect(writes()).toEqual([]);
  });

  // The join row's id is `${trip}:${person}`, so linking someone already on the trip is a no-op
  // rather than a duplicate the server would refuse.
  it('does not link someone twice', async () => {
    await attending('p-walker');

    await setTripAttendees({
      ...base,
      current: [],
      next: ['p-walker'],
      lists: [{ id: 'l-walker', ownerId: 'p-walker', itemCount: 0 }],
    });

    expect(await attendeeIds()).toEqual(['p-walker']);
  });
});

describe('addListForPerson', () => {
  /**
   * Both halves, always. A list without the attendee link would leave the trip describing
   * itself wrongly to the matcher, and "who was on it" is one of the few strong signals.
   */
  it('records attendance as well as building the list', async () => {
    await addListForPerson({
      tripId: 'trip-1',
      householdId: 'hh-1',
      person: { id: 'p-walker', name: 'Walker' },
      sortOrder: 3,
    });

    expect((await db.select().from(t.tripAttendees)).map((row) => row.id)).toEqual([
      'trip-1:p-walker',
    ]);
    const [list] = await db.select().from(t.lists);
    expect(list).toMatchObject({
      name: 'Walker',
      kind: 'outbound',
      sortOrder: 3,
      tripId: 'trip-1',
      ownerId: 'p-walker',
    });
  });
});

describe('renamePerson', () => {
  /** A list named after its owner is a copy of the name, so it follows; a retitled one doesn't. */
  it('renames the lists still carrying the old name or the email stand-in', async () => {
    const now = new Date();
    await db
      .insert(t.people)
      .values({ id: 'p-me', name: 'me@example.com', householdId: 'hh-1', createdAt: now });
    const list = {
      kind: 'outbound',
      tripId: 'trip-1',
      ownerId: 'p-me',
      householdId: 'hh-1',
      createdAt: now,
    };
    await db.insert(t.lists).values([
      { ...list, id: 'l-1', name: 'me@example.com' },
      { ...list, id: 'l-2', name: 'Me' },
      { ...list, id: 'l-3', name: 'Camera bag' },
    ]);

    await renamePerson('p-me', 'Sam');

    const names = (await db.select().from(t.lists)).map((row) => [row.id, row.name]);
    expect(names).toEqual([
      ['l-1', 'Sam'],
      ['l-2', 'Sam'],
      ['l-3', 'Camera bag'],
    ]);
    expect((await db.select().from(t.people))[0].name).toBe('Sam');
  });
});

describe('updateTrip', () => {
  const trip = {
    id: 'trip-1',
    name: 'Uintas',
    destination: 'Mirror Lake',
    status: 'planning',
    isTemplate: false,
    householdId: 'hh-1',
    createdAt: new Date('2027-01-01T00:00:00Z'),
  };

  it('writes only the fields it was handed', async () => {
    await db.insert(t.trips).values(trip);
    await updateTrip('trip-1', { lodgings: ['Tent'], activities: ['Hiking'] });

    const [row] = await db.select().from(t.trips);
    expect(row).toMatchObject({
      ...trip,
      lodgings: ['Tent'],
      activities: ['Hiking'],
    });
  });

  /**
   * Cleared text is stored as `''`, not removed, so there is exactly one falsy representation
   * of "not filled in" for `metadataCompleteness` to read. Dates get `null` instead — an empty
   * string is not a date.
   */
  it('clears text with an empty string and dates with null', async () => {
    await db
      .insert(t.trips)
      .values({ ...trip, departAt: new Date('2027-07-01T00:00:00Z'), returnAt: new Date() });
    await updateTrip('trip-1', { destination: '', departAt: null, returnAt: null });

    const [row] = await db.select().from(t.trips);
    expect(row).toMatchObject({ destination: '', departAt: null, returnAt: null });
  });
});

describe('writes nobody awaits', () => {
  /**
   * Screens fire most writes and move on. A Drizzle builder only runs when something awaits it,
   * so a helper that returned the bare builder looked fine in every awaited test and wrote
   * nothing on a device: adding a person during onboarding silently did nothing.
   */
  it('still land', async () => {
    void addPerson({ householdId: 'hh-1', name: 'Alex' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((await db.select().from(t.people)).map((p) => p.name)).toEqual(['Alex']);
  });
});

describe('addItem', () => {
  const only = async () => (await db.select().from(t.items))[0];

  // `sharing` only means anything on the shared list. One cooler covers everybody, so 'one'
  // is right there; on a personal list the value is inert and 'each' is literally true.
  it('defaults to one-for-all on the shared list', async () => {
    await addItem({
      listId: 'l-1',
      householdId: 'hh-1',
      name: 'Cooler',
      shared: true,
      sortOrder: 0,
    });
    expect((await only()).sharing).toBe('one');
  });

  it('defaults to each on a personal list', async () => {
    await addItem({
      listId: 'l-2',
      householdId: 'hh-1',
      name: 'Boots',
      shared: false,
      sortOrder: 0,
    });
    expect((await only()).sharing).toBe('each');
  });

  it('starts unpacked and links to its list', async () => {
    await addItem({ listId: 'l-1', householdId: 'hh-1', name: 'Tent', shared: true, sortOrder: 3 });
    expect(await only()).toMatchObject({
      name: 'Tent',
      state: 'unpacked',
      qty: 1,
      sortOrder: 3,
      listId: 'l-1',
      parentId: null,
      householdId: 'hh-1',
    });
  });
});

describe('addKit', () => {
  it('creates the reusable template and the item that sits on the list', async () => {
    addKit({ listId: 'l-1', householdId: 'hh-1', name: 'Kitchen box', sortOrder: 4 });
    await test.settled();

    const [group] = await db.select().from(t.itemGroups);
    const [item] = await db.select().from(t.items);
    expect(group.name).toBe('Kitchen box');
    expect(item).toMatchObject({ listId: 'l-1', groupId: group.id, householdId: 'hh-1' });
  });

  /**
   * The id has to come back out, because creating a kit is a statement of intent to fill it: the
   * add sheet aims itself inside the box it just made rather than leaving you to close it, find
   * the new row and open it again. Return the wrong id and the next thing typed lands in a
   * different kit, or nowhere.
   */
  it('hands back the id of the row it created, so the caller can aim inside it', async () => {
    const returned = addKit({
      listId: 'l-1',
      householdId: 'hh-1',
      name: 'Starlink kit',
      sortOrder: 0,
    });
    await test.settled();

    const [item] = await db.select().from(t.items);
    expect(returned).toBe(item.id);
  });

  it('makes the kit packable like any other item', async () => {
    addKit({ listId: 'l-1', householdId: 'hh-1', name: 'Kitchen box', sortOrder: 0 });
    await test.settled();
    const [item] = await db.select().from(t.items);
    expect(item.state).toBe('unpacked');
  });

  // Contents arrive in the same transaction as the box, inside it and never on the list.
  it('puts its contents inside the box it just made', async () => {
    const kitId = addKit({
      listId: 'l-1',
      householdId: 'hh-1',
      name: 'Kitchen box',
      sortOrder: 0,
      contents: [
        { name: 'Propane', consumable: true, checkReason: 'refill' },
        { name: 'Skillet', consumable: false, checkReason: 'ignored' },
      ],
    });
    await test.settled();

    const contents = await db.select().from(t.items).where(eq(t.items.parentId, kitId));
    expect(contents.map((c) => [c.name, c.listId, c.consumable, c.checkReason])).toEqual([
      ['Propane', null, true, 'refill'],
      ['Skillet', null, false, null],
    ]);
  });
});

describe('addKitContent', () => {
  // THE load-bearing one. Contents belong to the box, not to the list; linking them to a list
  // would spill every utensil onto the trip screen as a top-level row.
  it('links to the parent item and NEVER to a list', async () => {
    await addKitContent({
      parentId: 'item-kit',
      householdId: 'hh-1',
      name: 'Propane',
      consumable: true,
      sortOrder: 0,
    });
    const [row] = await db.select().from(t.items);
    expect(row.parentId).toBe('item-kit');
    expect(row.listId).toBeNull();
  });

  it('carries the consumable flag through, since that is what gates the parent', async () => {
    await addKitContent({
      parentId: 'k',
      householdId: 'hh-1',
      name: 'Propane',
      consumable: true,
      sortOrder: 0,
    });
    await addKitContent({
      parentId: 'k',
      householdId: 'hh-1',
      name: 'Skillet',
      consumable: false,
      sortOrder: 1,
    });

    const rows = await db.select().from(t.items).orderBy(t.items.sortOrder);
    expect(rows.map((r) => [r.name, r.consumable])).toEqual([
      ['Propane', true],
      ['Skillet', false],
    ]);
  });
});

describe('deleteTrip', () => {
  /** A trip with one list: a plain item and a kit holding two things. */
  async function seed() {
    await db.insert(t.trips).values({
      id: 'trip-1',
      name: 'Uintas',
      status: 'planning',
      isTemplate: false,
      householdId: 'hh-1',
      createdAt: new Date(),
    });
    await db.insert(t.tripAttendees).values({
      id: 'trip-1:p-jared',
      fromId: 'trip-1',
      toId: 'p-jared',
      householdId: 'hh-1',
    });
    await db.insert(t.lists).values({
      id: 'l-1',
      name: 'Shared',
      kind: 'outbound',
      tripId: 'trip-1',
      householdId: 'hh-1',
      createdAt: new Date(),
    });
    await db.insert(t.itemGroups).values({
      id: 'g-kit',
      name: 'Kitchen box',
      householdId: 'hh-1',
      createdAt: new Date(),
    });
    await db
      .insert(t.items)
      .values([
        item({ id: 'i-1', name: 'Tent', listId: 'l-1' }),
        item({ id: 'i-kit', name: 'Kitchen box', listId: 'l-1', groupId: 'g-kit' }),
        item({ id: 'c-1', name: 'Propane', parentId: 'i-kit' }),
        item({ id: 'c-2', name: 'Skillet', parentId: 'i-kit' }),
      ]);
    test.statements.length = 0;
  }

  // Kit contents link to their parent, not to the list, so deleting the list's items alone
  // leaves them behind as unreachable rows.
  it('reaches into kits so no contents are orphaned', async () => {
    await seed();
    await deleteTrip('trip-1', [
      {
        id: 'l-1',
        items: [{ id: 'i-1' }, { id: 'i-kit', children: [{ id: 'c-1' }, { id: 'c-2' }] }],
      },
    ]);

    for (const table of ['items', 'lists', 'trips', 'trip_attendees']) {
      expect(test.rows(table)).toEqual([]);
    }
  });

  // Nothing is ever left pointing at a row that's already gone, even between statements.
  it('deletes items before their list, and the list before the trip', async () => {
    await seed();
    await deleteTrip('trip-1', [
      { id: 'l-1', items: [{ id: 'i-kit', children: [{ id: 'c-1' }] }] },
    ]);

    const order = writes().map((s) => s.sql.match(/^delete from "(\w+)"/i)?.[1]);
    expect(order.indexOf('items')).toBeLessThan(order.indexOf('lists'));
    expect(order.indexOf('lists')).toBeLessThan(order.indexOf('trips'));
  });

  it('handles a trip whose lists are empty', async () => {
    await seed();
    await db.delete(t.items);
    await deleteTrip('trip-1', [{ id: 'l-1' }]);
    expect(test.rows('lists')).toEqual([]);
    expect(test.rows('trips')).toEqual([]);
  });

  // To-dos hang off the list like items do; deleting the list alone would strand them.
  it('takes the trip’s to-dos with it', async () => {
    await seed();
    await addTask({ listId: 'l-1', householdId: 'hh-1', name: 'Stop the mail', sortOrder: 0 });
    const [task] = await db.select().from(t.tasks);
    await deleteTrip('trip-1', [{ id: 'l-1', items: [], tasks: [{ id: task.id }] }]);
    expect(test.rows('tasks')).toEqual([]);
  });

  // A kit is a reusable template that outlives any one trip.
  it('leaves itemGroups alone', async () => {
    await seed();
    await deleteTrip('trip-1', [{ id: 'l-1', items: [{ id: 'i-kit' }] }]);
    expect((await db.select().from(t.itemGroups)).map((g) => g.id)).toEqual(['g-kit']);
  });
});

describe('setListExpanded', () => {
  const profile = { id: 'prof-1', name: 'Jared', createdAt: new Date('2027-01-01T00:00:00Z') };
  const prefs = async () => (await db.select().from(t.profiles))[0].listPrefs;

  it('writes the merged prefs onto the profile', async () => {
    await db.insert(t.profiles).values({ ...profile, listPrefs: { 'l-other': true } });
    await setListExpanded({
      profileId: 'prof-1',
      prefs: { 'l-other': true },
      listId: 'l-mine',
      expanded: false,
      ownerPersonId: 'p-jared',
      myPersonId: 'p-jared',
    });

    expect(await prefs()).toEqual({ 'l-other': true, 'l-mine': false });
  });

  it('clears the key when the toggle lands back on the default', async () => {
    await db.insert(t.profiles).values({ ...profile, listPrefs: { 'l-mine': false } });
    await setListExpanded({
      profileId: 'prof-1',
      prefs: { 'l-mine': false },
      listId: 'l-mine',
      expanded: true,
      ownerPersonId: 'p-jared',
      myPersonId: 'p-jared',
    });
    expect(await prefs()).toEqual({});
  });
});

/** An item row with the required columns filled, for seeding. */
function item(fields: Partial<typeof t.items.$inferInsert> & { id: string; name: string }) {
  return {
    qty: 1,
    consumable: false,
    state: 'unpacked',
    sharing: 'one',
    householdId: 'hh-1',
    createdAt: new Date('2027-01-01T00:00:00Z'),
    ...fields,
  };
}

/** What `item()` reads back as: every column present, empty ones null. */
function rowOf(fields: ReturnType<typeof item>) {
  const empty = Object.fromEntries(Object.keys(t.items).map((key) => [key, null]));
  return { ...empty, ...fields };
}

/**
 * Kit contents are two-state, unlike anything else on a list.
 *
 * `loaded` is a place for a thing you carry and meaningless for a spatula in a box — the kit gets
 * loaded, not its contents. Jared: "maybe it should just have two states: good to go, or not."
 */
describe('nextContentState', () => {
  it('confirms an unchecked content', () => {
    expect(nextContentState('unpacked')).toBe('packed');
  });

  it('lets a confirmed content be taken back', () => {
    expect(nextContentState('packed')).toBe('unpacked');
  });

  /**
   * Rows written by the old three-state cycle are still out there. Treating `loaded` as confirmed
   * is what lets them keep working without a migration.
   */
  it('treats a row left over from the three-state cycle as confirmed', () => {
    expect(nextContentState('loaded')).toBe('unpacked');
  });

  it('never reaches loaded, which kit contents cannot be', () => {
    const reachable = (['unpacked', 'packed', 'loaded'] as const).map(nextContentState);
    expect(reachable).not.toContain('loaded');
  });
});

describe('to-dos', () => {
  it('adds one not done, then ticks, renames and removes it', async () => {
    await addTask({ listId: 'l-1', householdId: 'hh-1', name: 'Stop the mail', sortOrder: 3 });
    const [task] = await db.select().from(t.tasks);
    expect(task).toMatchObject({
      name: 'Stop the mail',
      done: false,
      listId: 'l-1',
      householdId: 'hh-1',
      sortOrder: 3,
    });

    await updateTask(task.id, { done: true, name: 'Hold the mail' });
    expect((await db.select().from(t.tasks))[0]).toMatchObject({
      done: true,
      name: 'Hold the mail',
    });

    await deleteTask(task.id);
    expect(test.rows('tasks')).toEqual([]);
  });

  // Uploads are checked a row at a time, so a to-do must arrive whole (see lib/db.ts).
  it('writes the whole row in one insert', async () => {
    await addTask({ listId: 'l-1', householdId: 'hh-1', name: 'Fill the propane', sortOrder: 0 });
    expect(writes().map((w) => w.sql.split(' ')[0].toLowerCase())).toEqual(['insert']);
  });
});
