/**
 * Applies one PowerSync transaction from a phone's upload queue, checking every write.
 *
 * The rules, per table (`RULES` below):
 * - household-scoped tables: the stored row and the incoming row must both be in one of the
 *   caller's households (`household_access`). Moving a row between two households the caller
 *   reaches is allowed; that's how a guest household is merged (mobile/lib/merge.ts);
 * - households: anyone signed in may create one, and creating it grants them access; changing
 *   one needs access; nobody deletes one;
 * - profiles: only your own (`user_id`), and nobody deletes one;
 * - household_members: household-scoped, and only rows about your own profile. The server keeps
 *   `profile_households` (what the app reads to find a profile's households) in step with it;
 * - profile_households, invitations: written by the server only.
 */
import { eq, getTableColumns } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { db, type Tx } from './db.ts';
import { accessRow } from './link.ts';
import {
  householdAccess,
  householdMembers,
  profileHouseholds,
  profiles,
  syncedTables,
  type SyncedTableName,
} from './schema.ts';

/** One entry of PowerSync's CRUD queue, as the app forwards it. */
export type CrudOp = {
  op: 'PUT' | 'PATCH' | 'DELETE';
  /** Table name, snake_case. */
  type: string;
  id: string;
  /** Changed columns (PATCH) or the whole row (PUT), by snake_case column name. */
  data?: Record<string, unknown>;
};

export type Rejected = { id: string; type: string; reason: string };

type Rule = 'scoped' | 'household' | 'profile' | 'membership' | 'server';

/** How each synced table is checked. Every table must be named: a new one fails to typecheck. */
const RULES: Record<SyncedTableName, Rule> = {
  households: 'household',
  profiles: 'profile',
  household_members: 'membership',
  profile_households: 'server',
  invitations: 'server',
  people: 'scoped',
  trips: 'scoped',
  lists: 'scoped',
  items: 'scoped',
  tasks: 'scoped',
  item_groups: 'scoped',
  group_items: 'scoped',
  reflections: 'scoped',
  reminders: 'scoped',
  trip_attendees: 'scoped',
  item_assignees: 'scoped',
};

/** Thrown for a write the caller isn't allowed or that can't be stored. Rejects that op only. */
class Refused extends Error {}

type Row = Record<string, unknown>;
type AnyTable = PgTable & { id: PgColumn };

/**
 * Converts a value as SQLite on the phone holds it into what the Drizzle column takes.
 * Booleans arrive as 1/0, JSON and timestamps as text.
 */
function coerce(column: PgColumn, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  switch (column.columnType) {
    case 'PgBoolean':
      return value === true || value === 1 || value === '1' || value === 'true';
    case 'PgDoublePrecision': {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Refused(`${column.name}: not a number`);
      return n;
    }
    case 'PgJsonb':
      if (typeof value !== 'string') return value;
      try {
        return JSON.parse(value);
      } catch {
        throw new Refused(`${column.name}: not valid JSON`);
      }
    case 'PgTimestamp': {
      const date = new Date(String(value).replace(' ', 'T'));
      if (Number.isNaN(+date)) throw new Refused(`${column.name}: not a date`);
      return date;
    }
    default:
      return String(value);
  }
}

/** The incoming columns this table stores, by property name and converted; the rest is dropped. */
function cleanData(table: AnyTable, data: Row = {}): Row {
  const clean: Row = {};
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    if (key !== 'id' && column.name in data) clean[key] = coerce(column, data[column.name]);
  }
  return clean;
}

/** What one upload knows about its caller. Kept current as its own ops grant access. */
type Caller = { userId: string; households: Set<string>; profiles: Set<string> };

async function loadCaller(tx: Tx, userId: string): Promise<Caller> {
  const access = await tx
    .select({ householdId: householdAccess.householdId })
    .from(householdAccess)
    .where(eq(householdAccess.userId, userId));
  const own = await tx
    .select({ id: profiles.id })
    .from(profiles)
    .where(eq(profiles.userId, userId));
  return {
    userId,
    households: new Set(access.map((r) => r.householdId)),
    profiles: new Set(own.map((r) => r.id)),
  };
}

async function grantAccess(tx: Tx, caller: Caller, householdId: string) {
  await tx
    .insert(householdAccess)
    .values(accessRow(caller.userId, householdId))
    .onConflictDoNothing();
  caller.households.add(householdId);
}

/**
 * Keeps `profile_households` in step with one membership row: drops the link the stored row
 * made, adds the one the new row makes.
 */
async function syncProfileLink(tx: Tx, stored: Row | undefined, next: Row | undefined) {
  const link = (row: Row | undefined) =>
    row && typeof row.profileId === 'string' && typeof row.householdId === 'string'
      ? { id: `${row.profileId}:${row.householdId}`, fromId: row.profileId, toId: row.householdId }
      : undefined;
  const before = link(stored);
  const after = link(next);
  if (before && before.id !== after?.id) {
    await tx.delete(profileHouseholds).where(eq(profileHouseholds.id, before.id));
  }
  if (after) {
    await tx
      .insert(profileHouseholds)
      .values({ ...after, householdId: after.toId })
      .onConflictDoNothing();
  }
}

/**
 * Checks one op against the rules at the top of this file, and records any access it grants.
 *
 * @param stored the row as it is now (property names), or undefined when it doesn't exist yet
 * @param data the incoming columns, already cleaned
 */
async function authorize(
  tx: Tx,
  caller: Caller,
  rule: Rule,
  op: CrudOp,
  stored: Row | undefined,
  data: Row,
): Promise<void> {
  const merged = { ...stored, ...data };
  const reach = (householdId: unknown) =>
    typeof householdId === 'string' && caller.households.has(householdId);

  switch (rule) {
    case 'server':
      throw new Refused(`${op.type} is written by the server`);

    case 'household':
      if (op.op === 'DELETE') throw new Refused('households are never deleted from a phone');
      if (stored) {
        if (!reach(op.id)) throw new Refused('not your household');
        return;
      }
      if (op.op === 'PUT') {
        // A new household belongs to whoever made it, unless somebody else already holds its id.
        const others = await tx
          .select({ id: householdAccess.id })
          .from(householdAccess)
          .where(eq(householdAccess.householdId, op.id))
          .limit(1);
        if (others.length && !reach(op.id)) throw new Refused('not your household');
        await grantAccess(tx, caller, op.id);
      }
      return;

    case 'profile':
      if (op.op === 'DELETE') throw new Refused('profiles are never deleted from a phone');
      // A profile may pass through "nobody's" for one op: a PUT, then a PATCH linking the user.
      if (stored?.userId != null && stored.userId !== caller.userId) {
        throw new Refused('not your profile');
      }
      if (merged.userId != null && merged.userId !== caller.userId) {
        throw new Refused('a profile can only belong to you');
      }
      if (merged.userId === caller.userId) caller.profiles.add(op.id);
      return;
  }

  // 'scoped' and 'membership': both sides of the write must be in a household the caller reaches.
  if (stored && !reach(stored.householdId)) throw new Refused('not your household');
  if (op.op !== 'DELETE' && !reach(merged.householdId)) throw new Refused('not your household');

  if (rule === 'membership') {
    for (const row of [stored, op.op === 'DELETE' ? undefined : merged]) {
      if (row && !(typeof row.profileId === 'string' && caller.profiles.has(row.profileId))) {
        throw new Refused('membership rows are only writable for your own profile');
      }
    }
    await syncProfileLink(tx, stored, op.op === 'DELETE' ? undefined : merged);
  }
}

/** Writes one op that has passed its checks. PUT upserts the row; PATCH updates columns. */
async function write(tx: Tx, table: AnyTable, op: CrudOp, data: Row) {
  if (op.op === 'DELETE') {
    await tx.delete(table).where(eq(table.id, op.id));
  } else if (op.op === 'PUT') {
    const insert = tx.insert(table).values({ ...data, id: op.id });
    await (Object.keys(data).length
      ? insert.onConflictDoUpdate({ target: table.id, set: data })
      : insert.onConflictDoNothing());
  } else if (Object.keys(data).length) {
    await tx.update(table).set(data).where(eq(table.id, op.id));
  }
}

/**
 * Applies one queued transaction for one user.
 *
 * Steps:
 * 1. Load the households and profiles the caller already has.
 * 2. For each op, in order: clean the payload, check it against the stored row, write it. Each op
 *    runs inside a savepoint, so a refused or failing op is skipped without losing the others.
 * 3. Commit everything that passed.
 *
 * A refused op is reported, not thrown: answering 4xx would leave it at the head of the phone's
 * queue forever (https://docs.powersync.com/handling-writes/writing-client-changes).
 *
 * @returns the ops that were refused, with why
 */
export async function applyUpload(userId: string, ops: CrudOp[]): Promise<Rejected[]> {
  const rejected: Rejected[] = [];
  await db.transaction(async (tx) => {
    // Step 1: who is asking.
    const caller = await loadCaller(tx, userId);

    // Step 2: each op on its own savepoint (a nested Drizzle transaction).
    for (const op of ops) {
      const rule = RULES[op.type as SyncedTableName];
      if (!rule) {
        rejected.push({ id: op.id, type: op.type, reason: `no table ${op.type}` });
        continue;
      }
      const table = syncedTables[op.type as SyncedTableName] as AnyTable;
      // A rolled-back op must not leave access it granted in the caller's cache.
      const reached = {
        households: new Set(caller.households),
        profiles: new Set(caller.profiles),
      };
      try {
        await tx.transaction(async (sp) => {
          const data = op.op === 'DELETE' ? {} : cleanData(table, op.data);
          const [stored] = await sp.select().from(table).where(eq(table.id, op.id)).for('update');
          await authorize(sp, caller, rule, op, stored as Row | undefined, data);
          await write(sp, table, op, data);
        });
      } catch (error) {
        Object.assign(caller, reached);
        const reason =
          error instanceof Refused ? error.message : `database error: ${(error as Error).message}`;
        if (!(error instanceof Refused)) console.error('upload op failed', op, error);
        rejected.push({ id: op.id, type: op.type, reason });
      }
    }
    // Step 3: returning commits what passed.
  });
  if (rejected.length) console.warn('rejected ops', userId, rejected);
  return rejected;
}
