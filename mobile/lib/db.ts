import { useEffect, useState } from 'react';
import { NativeModules } from 'react-native';
import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import { SQLJSOpenFactory } from '@powersync/adapter-sql-js';
import { DrizzleAppSchema, wrapPowerSyncWithDrizzle } from '@powersync/drizzle-driver';
import { PowerSyncDatabase } from '@powersync/react-native';
import * as schema from './schema';
import { createSession } from './session';

/**
 * The ONLY module that opens the database. Screens and `lib/` import `db`, `useLive`, `session`
 * and `id` from here, and never touch PowerSync or SQLite directly.
 *
 * - `db` is Drizzle over the phone's SQLite. Reads are plain Drizzle queries; writes apply
 *   locally at once and PowerSync uploads them when it can, so offline is the normal case.
 * - `useLive` re-runs a Drizzle query whenever a table it reads changes.
 *
 * Storage: a real SQLite file through op-sqlite, which survives killing the app. A build without
 * the op-sqlite native module (an old dev client, or web) falls back to SQL.js in memory rather
 * than crashing. A release never ships that way.
 */
const hasNativeSqlite = NativeModules.OPSQLite != null;
const DB_FILENAME = 'camplist.db';
const appSchema = new DrizzleAppSchema(schema);

export const powersync = hasNativeSqlite
  ? new PowerSyncDatabase({ schema: appSchema, database: { dbFilename: DB_FILENAME } })
  : new PowerSyncDatabase({
      schema: appSchema,
      factory: new SQLJSOpenFactory({ dbFilename: DB_FILENAME }),
    });

export const db = wrapPowerSyncWithDrizzle(powersync, { schema });
export type Db = typeof db;

const extra = Constants.expoConfig?.extra ?? {};
export const session = createSession(powersync, {
  api: extra.apiUrl as string,
  sync: extra.syncUrl as string,
});

/** A new random id. Rows are created on the phone, often offline, so ids are UUIDs. */
export const id = () => Crypto.randomUUID();

/** Anything Drizzle can both compile and run: a select, or a `db.query` relational query. */
type LiveQuery<T> = {
  toSQL(): { sql: string; params: unknown[] };
  execute(): Promise<T>;
};

/**
 * A Drizzle query kept current: re-run whenever PowerSync reports a change to a table it reads.
 *
 * Not PowerSync's own `useQuery`, for two reasons:
 * - It accepts `null` to skip, which screens need while an id is still loading.
 * - `isLoading` stays true until the device has completed a first sync, and goes true again
 *   for the re-run after it. Without that, a fresh install answers "no profile" from an empty
 *   database a moment before the real one arrives, and the bootstrap makes a second household
 *   (see useHousehold).
 *
 * - Empty columns come back as `undefined`, not SQLite's `null` (see `withoutNulls`).
 *
 * The query is keyed by its compiled SQL and parameters, so building it inline on every render
 * is fine: it only re-subscribes when the SQL actually changes.
 *
 * @param query a Drizzle query, or null to skip
 */
export function useLive<T>(query: LiveQuery<T> | null) {
  const compiled = query?.toSQL();
  const key = compiled ? JSON.stringify([compiled.sql, compiled.params]) : null;
  const synced = session.useSynced();
  const [state, setState] = useState<{
    key: string | null;
    synced: boolean;
    data?: WithoutNulls<T>;
    error?: Error;
  }>({ key: null, synced: false });

  useEffect(() => {
    if (!query || !compiled || !key) return;
    let cancelled = false;
    let dispose = () => {};
    const run = () =>
      query.execute().then(
        (data) => !cancelled && setState({ key, synced, data: withoutNulls(data) }),
        (error: Error) => !cancelled && setState({ key, synced, error }),
      );
    void run();
    void powersync.resolveTables(compiled.sql, compiled.params).then((tables) => {
      if (cancelled) return;
      dispose = powersync.onChange({ onChange: () => void run() }, { tables, throttleMs: 30 });
    });
    return () => {
      cancelled = true;
      dispose();
    };
    // `query` is rebuilt every render; `key` is what identifies it.
  }, [key, synced]);

  if (!key) return { isLoading: false, data: undefined, error: undefined };
  const current = state.key === key && state.synced === synced;
  return {
    isLoading: !current || !synced,
    data: state.key === key ? state.data : undefined,
    error: state.key === key ? state.error : undefined,
  };
}

/** `T` with every `null` replaced by `undefined`, at any depth. Dates are left whole. */
export type WithoutNulls<T> = T extends null
  ? undefined
  : T extends Date
    ? T
    : T extends readonly (infer Item)[]
      ? WithoutNulls<Item>[]
      : T extends object
        ? { [K in keyof T]: WithoutNulls<T[K]> }
        : T;

/**
 * Replaces every `null` in query results with `undefined`.
 *
 * SQLite says `null` for an empty column; the app's types and logic say "absent" with
 * `undefined` (an optional field), as they did before PowerSync. Converting once here keeps that
 * one convention everywhere instead of `string | null | undefined` in every module.
 *
 * @param value rows as Drizzle returns them: arrays, plain objects, Dates and scalars
 */
function withoutNulls<T>(value: T): WithoutNulls<T> {
  if (value === null) return undefined as WithoutNulls<T>;
  if (Array.isArray(value)) return value.map(withoutNulls) as WithoutNulls<T>;
  if (typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as object).map(([key, field]) => [key, withoutNulls(field)]),
    ) as WithoutNulls<T>;
  }
  return value as WithoutNulls<T>;
}
