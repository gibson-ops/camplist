/**
 * The Instant-shaped layer over PowerSync, run against a real SQLite database.
 *
 * Every screen reads and writes through `runQuery` and `applyOp`, so these suites pin down the
 * Instant behaviors the app was written against: has-one links come back as one object, has-many
 * as arrays, a join link is idempotent, deleting an entity drops its join rows, and dates,
 * booleans and JSON survive the round trip. Node's built-in SQLite stands in for the phone's;
 * the tables are plain tables built from the same schema PowerSync gets.
 */
jest.mock('@powersync/react-native', () => ({
  Schema: class {},
  Table: class {},
  column: { text: 'text', integer: 'integer', real: 'real' },
  SyncStreamConnectionMethod: {},
}));
jest.mock('@react-native-community/netinfo', () => ({ addEventListener: () => () => {} }));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'uuid' }));
jest.mock('@react-native-async-storage/async-storage', () => ({}));

import { DatabaseSync } from 'node:sqlite';
import schema from '../../schema';
import { columnsOf, joinTables, tableEntities, tableOf } from '../../schemaDsl';
import { applyOp, parseDate, runQuery, tx, type TxChunk } from './dbCore';

/** The subset of PowerSync's database and transaction API that dbCore uses, over node:sqlite. */
function fakeDb() {
  const sqlite = new DatabaseSync(':memory:');
  for (const entity of tableEntities(schema)) {
    const cols = columnsOf(schema, entity).map((c) => c.column);
    sqlite.exec(
      `CREATE TABLE ${tableOf(entity)} (id TEXT PRIMARY KEY${cols.map((c) => `, ${c}`).join('')})`,
    );
  }
  for (const join of joinTables(schema)) {
    sqlite.exec(`CREATE TABLE ${join.table} (id TEXT PRIMARY KEY, from_id, to_id, household_id)`);
  }
  const api = {
    getAll: async (sql: string, params: unknown[] = []) =>
      sqlite.prepare(sql).all(...(params as never[])) as Record<string, unknown>[],
    getOptional: async (sql: string, params: unknown[] = []) =>
      (sqlite.prepare(sql).get(...(params as never[])) as Record<string, unknown>) ?? null,
    execute: async (sql: string, params: unknown[] = []) =>
      sqlite.prepare(sql).run(...(params as never[])),
  };
  return {
    sqlite,
    db: api as never,
    transact: async (chunks: TxChunk[]) => {
      for (const op of chunks.flatMap((c) => c.ops)) await applyOp(api as never, op);
    },
  };
}

const at = new Date('2026-12-19T17:00:00.000Z');

/** The same writes the first-launch bootstrap makes (lib/useSession.ts). */
const bootstrap = [
  tx.profiles.p1
    .update({ name: 'Me', createdAt: at })
    .link({ $user: 'u1' })
    .link({ households: 'h1' }),
  tx.households.h1.update({ name: 'My household', createdAt: at }),
  tx.householdMembers.m1
    .update({ role: 'owner', joinedAt: at })
    .link({ profile: 'p1', household: 'h1' }),
  tx.people.me
    .update({ name: 'Me', householdId: 'h1', createdAt: at })
    .link({ household: 'h1', profile: 'p1' }),
];

describe('runQuery and applyOp', () => {
  it('finds the bootstrapped profile by user, with its household and persona', async () => {
    const { db, transact } = fakeDb();
    await transact(bootstrap);

    const { profiles } = await runQuery(db, {
      profiles: { $: { where: { '$user.id': 'u1' } }, households: {}, personas: {} },
    });

    expect(profiles).toHaveLength(1);
    expect(profiles[0].households.map((h) => h.id)).toEqual(['h1']);
    expect(profiles[0].personas.map((p) => p.id)).toEqual(['me']);
    expect(profiles[0].createdAt).toEqual(at);
  });

  it('gives a join row the household of whichever side has one', async () => {
    const { sqlite, transact } = fakeDb();
    await transact(bootstrap);
    expect(sqlite.prepare('SELECT * FROM profile_households').all()).toEqual([
      { id: 'p1:h1', from_id: 'p1', to_id: 'h1', household_id: 'h1' },
    ]);
  });

  it('nests trips, lists, owners and kit contents the way Instant did', async () => {
    const { db, transact } = fakeDb();
    await transact([
      ...bootstrap,
      tx.trips.t1
        .update({
          name: 'Uintas',
          status: 'planning',
          isTemplate: false,
          householdId: 'h1',
          createdAt: at,
          tripTypes: ['Camping'],
        })
        .link({ household: 'h1', attendees: ['me'] }),
      tx.lists.l1
        .update({ name: 'Me', kind: 'outbound', householdId: 'h1', createdAt: at })
        .link({ trip: 't1', owner: 'me' }),
      tx.lists.l2
        .update({ name: 'Shared', kind: 'outbound', householdId: 'h1', createdAt: at })
        .link({ trip: 't1' }),
      tx.items.kit
        .update({
          name: 'Kitchen box',
          qty: 1,
          consumable: false,
          state: 'unpacked',
          sharing: 'one',
          householdId: 'h1',
          createdAt: at,
        })
        .link({ list: 'l2' }),
      tx.items.gas
        .update({
          name: 'Propane',
          qty: 2,
          consumable: true,
          state: 'unpacked',
          sharing: 'one',
          householdId: 'h1',
          createdAt: at,
        })
        .link({ parent: 'kit' }),
    ]);

    const { trips } = await runQuery(db, {
      trips: {
        $: { where: { householdId: 'h1' } },
        attendees: {},
        lists: { owner: {}, items: { children: {} } },
      },
    });

    const [trip] = trips;
    expect(trip.tripTypes).toEqual(['Camping']);
    expect(trip.isTemplate).toBe(false);
    expect(trip.attendees.map((p) => p.name)).toEqual(['Me']);
    const shared = trip.lists.find((l) => l.id === 'l2')!;
    expect(shared.owner).toBeUndefined();
    expect(trip.lists.find((l) => l.id === 'l1')!.owner?.id).toBe('me');
    // Kit contents hang off their parent, never off the list.
    expect(shared.items.map((i) => i.id)).toEqual(['kit']);
    expect(shared.items[0].children.map((c) => [c.name, c.consumable, c.qty])).toEqual([
      ['Propane', true, 2],
    ]);
  });

  it('links idempotently and unlinks a join row', async () => {
    const { sqlite, transact } = fakeDb();
    await transact([
      ...bootstrap,
      tx.trips.t1.update({
        name: 'x',
        status: 'planning',
        isTemplate: false,
        householdId: 'h1',
        createdAt: at,
      }),
    ]);
    await transact([
      tx.trips.t1.link({ attendees: ['me'] }),
      tx.trips.t1.link({ attendees: ['me'] }),
    ]);
    expect(sqlite.prepare('SELECT count(*) AS n FROM trip_attendees').get()).toEqual({ n: 1 });
    await transact([tx.trips.t1.unlink({ attendees: ['me'] })]);
    expect(sqlite.prepare('SELECT count(*) AS n FROM trip_attendees').get()).toEqual({ n: 0 });
  });

  it("drops an entity's join rows when it is deleted", async () => {
    const { sqlite, transact } = fakeDb();
    await transact([
      ...bootstrap,
      tx.trips.t1
        .update({
          name: 'x',
          status: 'planning',
          isTemplate: false,
          householdId: 'h1',
          createdAt: at,
        })
        .link({ attendees: ['me'] }),
    ]);
    await transact([tx.trips.t1.delete()]);
    expect(sqlite.prepare('SELECT count(*) AS n FROM trip_attendees').get()).toEqual({ n: 0 });
  });

  it('moves an owner with unlink then link, as the guest merge does', async () => {
    const { db, transact } = fakeDb();
    await transact([
      ...bootstrap,
      tx.people.other.update({ name: 'Other', householdId: 'h1', createdAt: at }),
      tx.lists.l1
        .update({ name: 'Me', kind: 'outbound', householdId: 'h1', createdAt: at })
        .link({ owner: 'me' }),
    ]);
    await transact([tx.lists.l1.unlink({ owner: 'me' }).link({ owner: 'other' })]);
    const { lists } = await runQuery(db, { lists: { owner: {} } });
    expect(lists[0].owner?.id).toBe('other');
  });

  it('refuses attributes and links the schema does not have', async () => {
    const { transact } = fakeDb();
    await expect(transact([tx.trips.t1.update({ nmae: 'typo' })])).rejects.toThrow(
      'Unknown attribute trips.nmae',
    );
    await expect(transact([tx.trips.t1.link({ nope: 'x' })])).rejects.toThrow(
      'Unknown link trips.nope',
    );
  });
});

describe('parseDate', () => {
  it('reads both ISO strings and Postgres timestamp text', () => {
    expect(parseDate('2026-12-19T17:00:00.000Z')).toEqual(at);
    expect(parseDate('2026-12-19 17:00:00+00')).toEqual(at);
    expect(parseDate('2026-12-19 10:00:00-07')).toEqual(at);
  });
});
