/**
 * Applies one PowerSync transaction from a phone's upload queue, checking every write.
 *
 * Model-driven: the tables, their columns and their types come from `schema.ts` (see model.ts),
 * so this file only holds the access rules, which are the part that needs reading carefully.
 *
 * The rules, per table:
 * - anything with `household_id`: the stored row and the incoming row must both be in one of the
 *   caller's households (`household_access`);
 * - households: anyone signed in may create one; changing one needs access; nobody deletes one;
 * - profiles: only your own (`user_id`), and nobody deletes one;
 * - profile_households: links one of YOUR profiles to a household you can already reach, or to a
 *   brand-new household nobody can reach yet (first launch). Linking grants access; unlinking
 *   takes it away;
 * - household_members: only rows about your own profile;
 * - invitations: never from a phone.
 */
import type { PoolClient } from 'pg';
import type { AttrType } from '../../schemaDsl.ts';
import { pool } from './db.js';
import { accessId } from './link.js';
import { TABLE_BY_NAME, type Table } from './model.ts';

/** One entry of PowerSync's CRUD queue, as the app forwards it. */
export type CrudOp = {
  op: 'PUT' | 'PATCH' | 'DELETE';
  /** Table name, snake_case. */
  type: string;
  id: string;
  /** Changed columns (PATCH) or the whole row (PUT), snake_case. */
  data?: Record<string, unknown>;
};

export type Rejected = { id: string; type: string; reason: string };

/** Thrown for a write the caller isn't allowed or that can't be stored. Rejects that op only. */
class Refused extends Error {}

const READ_ONLY = new Set(['invitations']);

/**
 * Converts what SQLite on the phone holds into what the Postgres column takes.
 * Values arrive as SQLite stored them: booleans as 1/0, JSON and dates as text.
 */
function coerce(type: AttrType, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'boolean':
      return value === true || value === 1 || value === '1' || value === 'true';
    case 'number': {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Refused(`not a number: ${String(value)}`);
      return n;
    }
    case 'json': {
      if (typeof value !== 'string') return JSON.stringify(value);
      try {
        JSON.parse(value);
      } catch {
        throw new Refused('not valid JSON');
      }
      return value;
    }
    case 'date': {
      const text = String(value);
      if (Number.isNaN(Date.parse(text.replace(' ', 'T'))))
        throw new Refused(`not a date: ${text}`);
      return text;
    }
    default:
      return String(value);
  }
}

/** The incoming columns this table stores, converted; anything else in the payload is dropped. */
function cleanData(table: Table, data: Record<string, unknown> = {}): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const { column, type } of table.columns) {
    if (column in data) clean[column] = coerce(type, data[column]);
  }
  return clean;
}

/** What one upload knows about its caller. Kept current as its own ops grant access. */
type Caller = { userId: string; households: Set<string>; profiles: Set<string> };

async function loadCaller(client: PoolClient, userId: string): Promise<Caller> {
  const access = await client.query<{ household_id: string }>(
    'SELECT household_id FROM household_access WHERE user_id = $1',
    [userId],
  );
  const profiles = await client.query<{ id: string }>(
    'SELECT id FROM profiles WHERE user_id = $1',
    [userId],
  );
  return {
    userId,
    households: new Set(access.rows.map((r) => r.household_id)),
    profiles: new Set(profiles.rows.map((r) => r.id)),
  };
}

/**
 * Checks one op against the rules at the top of this file, and records any access it grants.
 *
 * @param stored the row as it is now, or undefined when it doesn't exist yet
 * @param data the incoming columns, already cleaned
 * @returns the row as it will be, for the caller to write
 */
async function authorize(
  client: PoolClient,
  caller: Caller,
  table: Table,
  op: CrudOp,
  stored: Record<string, unknown> | undefined,
  data: Record<string, unknown>,
): Promise<void> {
  const merged = { ...stored, ...data };
  const reach = (householdId: unknown) =>
    typeof householdId === 'string' && caller.households.has(householdId);

  switch (table.table) {
    case 'households':
      if (op.op === 'DELETE') throw new Refused('households are never deleted from a phone');
      if (stored && !reach(op.id)) throw new Refused('not your household');
      return;

    case 'profiles':
      if (op.op === 'DELETE') throw new Refused('profiles are never deleted from a phone');
      // A profile may pass through "nobody's" for one op: the app inserts the row, then links
      // `$user` in a second op of the same transaction.
      if (stored?.user_id != null && stored.user_id !== caller.userId) {
        throw new Refused('not your profile');
      }
      if (merged.user_id != null && merged.user_id !== caller.userId) {
        throw new Refused('a profile can only belong to you');
      }
      if (merged.user_id === caller.userId) caller.profiles.add(op.id);
      return;

    case 'profile_households': {
      const profileId = merged.from_id;
      const householdId = merged.to_id;
      if (typeof profileId !== 'string' || !caller.profiles.has(profileId)) {
        throw new Refused('can only link your own profile');
      }
      if (op.op === 'DELETE') {
        await client.query(
          'DELETE FROM household_access WHERE user_id = $1 AND household_id = $2',
          [caller.userId, householdId],
        );
        caller.households.delete(householdId as string);
        return;
      }
      if (typeof householdId !== 'string') throw new Refused('to_id is required');
      if (!reach(householdId)) {
        // First launch: a household nobody can reach yet is the one this phone just made.
        const { rowCount } = await client.query(
          'SELECT 1 FROM household_access WHERE household_id = $1 LIMIT 1',
          [householdId],
        );
        if (rowCount) throw new Refused('not your household');
      }
      data.household_id = householdId;
      await client.query(
        `INSERT INTO household_access (id, user_id, household_id) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, household_id) DO NOTHING`,
        [accessId(caller.userId, householdId), caller.userId, householdId],
      );
      caller.households.add(householdId);
      return;
    }
  }

  // Everything else is scoped by household_id.
  if (!table.householdScoped) throw new Refused(`no write rule for ${table.table}`);
  if (stored && !reach(stored.household_id)) throw new Refused('not your household');
  if (op.op !== 'DELETE' && !reach(merged.household_id)) throw new Refused('not your household');

  if (table.table === 'household_members') {
    const profileId = op.op === 'DELETE' ? stored?.profile_id : merged.profile_id;
    if (typeof profileId !== 'string' || !caller.profiles.has(profileId)) {
      throw new Refused('membership rows are only writable for your own profile');
    }
  }
}

/** Writes one op that has passed its checks. PUT upserts the whole row; PATCH updates columns. */
async function write(client: PoolClient, table: Table, op: CrudOp, data: Record<string, unknown>) {
  const name = `"${table.table}"`;
  if (op.op === 'DELETE') {
    await client.query(`DELETE FROM ${name} WHERE id = $1`, [op.id]);
    return;
  }
  const keys = Object.keys(data);
  const values = Object.values(data);
  const cols = keys.map((k) => `"${k}"`);
  if (op.op === 'PUT') {
    const placeholders = ['$1', ...keys.map((_, i) => `$${i + 2}`)];
    const updates = cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');
    await client.query(
      `INSERT INTO ${name} (id${cols.map((c) => `, ${c}`).join('')}) VALUES (${placeholders.join(', ')})
       ON CONFLICT (id) DO ${updates ? `UPDATE SET ${updates}` : 'NOTHING'}`,
      [op.id, ...values],
    );
  } else if (keys.length > 0) {
    const sets = cols.map((c, i) => `${c} = $${i + 2}`).join(', ');
    await client.query(`UPDATE ${name} SET ${sets} WHERE id = $1`, [op.id, ...values]);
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
  const client = await pool.connect();
  const rejected: Rejected[] = [];
  try {
    await client.query('BEGIN');
    // Step 1: who is asking.
    const caller = await loadCaller(client, userId);

    // Step 2: each op on its own savepoint.
    for (const op of ops) {
      const table = TABLE_BY_NAME.get(op.type);
      if (!table || READ_ONLY.has(op.type)) {
        rejected.push({ id: op.id, type: op.type, reason: `table ${op.type} is not writable` });
        continue;
      }
      await client.query('SAVEPOINT op');
      try {
        const data = op.op === 'DELETE' ? {} : cleanData(table, op.data);
        const { rows } = await client.query(
          `SELECT * FROM "${table.table}" WHERE id = $1 FOR UPDATE`,
          [op.id],
        );
        await authorize(client, caller, table, op, rows[0], data);
        await write(client, table, op, data);
        await client.query('RELEASE SAVEPOINT op');
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT op');
        const reason =
          error instanceof Refused ? error.message : `database error: ${(error as Error).message}`;
        if (!(error instanceof Refused)) console.error('upload op failed', op, error);
        rejected.push({ id: op.id, type: op.type, reason });
      }
    }

    // Step 3: keep what passed.
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  if (rejected.length) console.warn('rejected ops', userId, rejected);
  return rejected;
}
