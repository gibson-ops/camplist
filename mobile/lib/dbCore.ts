/**
 * Camp List's data layer: PowerSync underneath, InstantDB's API on top.
 *
 * The app was written against Instant (`db.useQuery`, `db.transact`, `db.tx`, `db.auth`), and
 * Instant Cloud shuts down in 2027. Rather than rewrite every screen, this module answers the
 * same calls from the PowerSync SQLite database on the phone, so screens and `lib/` logic did
 * not change when the backend did. Only the subset of Instant the app actually uses exists:
 * equality `where`, nested links, `update` / `link` / `unlink` / `delete`, and magic-code auth.
 *
 * How it fits together:
 * - Reads: `useQuery` turns an InstaQL-shaped object into SQL against local SQLite, and re-runs
 *   whenever PowerSync reports a change to a table it read. Nothing waits on the network.
 * - Writes: `transact` applies ops to local SQLite in one PowerSync transaction. PowerSync
 *   queues it and the connector uploads it to the API, which checks permissions and writes
 *   Postgres. Offline writes simply wait in that queue.
 * - Auth: Better Auth on the API. A guest (anonymous) account on first launch, upgraded by an
 *   emailed code later. The session token lives on the device; PowerSync gets short-lived JWTs.
 *
 * Platform-agnostic: `db.ts` (native) and `db.web.ts` construct the PowerSync database and hand
 * it to `createDb`.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {
  Schema,
  Table,
  column,
  SyncStreamConnectionMethod,
  type AbstractPowerSyncDatabase,
  type PowerSyncBackendConnector,
  type SyncStatus,
  type Transaction,
} from '@powersync/react-native';
import appSchema, { type AppSchema } from '../../schema';
import {
  columnOf,
  columnsOf,
  joinTables,
  linkStorage,
  tableEntities,
  tableOf,
  type AttrType,
  type ValueOf,
} from '../../schemaDsl';

// --- schema -------------------------------------------------------------------------------------

const SQLITE_TYPE: Record<AttrType, typeof column.text> = {
  string: column.text,
  number: column.real,
  boolean: column.integer,
  date: column.text,
  json: column.text,
};

/** The PowerSync client schema, derived from schema.ts. PowerSync adds `id` itself. */
export function powersyncSchema(): Schema {
  const tables: Record<string, Table> = {};
  for (const entity of tableEntities(appSchema)) {
    tables[tableOf(entity)] = new Table(
      Object.fromEntries(columnsOf(appSchema, entity).map((c) => [c.column, SQLITE_TYPE[c.type]])),
    );
  }
  for (const join of joinTables(appSchema)) {
    tables[join.table] = new Table({
      from_id: column.text,
      to_id: column.text,
      household_id: column.text,
    });
  }
  return new Schema(tables);
}

/** Attribute types by entity, and the reverse column → attribute map used to read rows. */
const attrTypes = (entity: string): Record<string, AttrType> =>
  Object.fromEntries(
    Object.entries(appSchema.entities[entity as keyof AppSchema['entities']].attrs).map(
      ([name, attr]) => [name, (attr as { type: AttrType }).type],
    ),
  );

// --- values -------------------------------------------------------------------------------------

/**
 * Turns a stored timestamp back into a Date.
 *
 * Values written on this phone are ISO strings; values synced from Postgres arrive in Postgres'
 * text form (`2026-12-19 17:00:00.123+00`), which Hermes won't parse as written. Normalizing the
 * separator and the offset covers both.
 */
export function parseDate(value: string): Date {
  const iso = value.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
  return new Date(iso);
}

/** A JS value as SQLite stores it. */
function toSql(type: AttrType, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'date':
      return value instanceof Date
        ? value.toISOString()
        : new Date(value as string | number).toISOString();
    case 'boolean':
      return value ? 1 : 0;
    case 'json':
      return JSON.stringify(value);
    default:
      return value;
  }
}

/** A stored value as the app reads it. Null comes back as undefined, as Instant's did. */
function fromSql(type: AttrType, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  switch (type) {
    case 'date':
      return parseDate(String(value));
    case 'boolean':
      return value === 1 || value === true || value === '1' || value === 'true';
    case 'json':
      return typeof value === 'string' ? JSON.parse(value) : value;
    default:
      return value;
  }
}

/** A row from SQLite as an entity object: camelCase attributes plus `id`. */
function toEntity(entity: string, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { id: row.id };
  for (const [name, type] of Object.entries(attrTypes(entity))) {
    const value = fromSql(type, row[columnOf(name)]);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

// --- query types --------------------------------------------------------------------------------

type Entities = AppSchema['entities'];
type Links = AppSchema['links'];
type EntityName = Exclude<keyof Entities, `$${string}`> & string;

type AttrsOf<E extends keyof Entities> = { id: string } & {
  [K in keyof Entities[E]['attrs']]: ValueOf<Entities[E]['attrs'][K]>;
};

/** Every link label an entity can follow, with where it leads and how many it returns. */
type LinkMap<E extends string> = {
  [
    L in keyof Links as Links[L]['forward']['on'] extends E ? Links[L]['forward']['label'] : never
  ]: {
    target: Links[L]['reverse']['on'];
    has: Links[L]['forward']['has'];
  };
} & {
  [
    L in keyof Links as Links[L]['reverse']['on'] extends E ? Links[L]['reverse']['label'] : never
  ]: {
    target: Links[L]['forward']['on'];
    has: Links[L]['reverse']['has'];
  };
};

type Node = { $?: { where?: Record<string, unknown> } } & { [label: string]: unknown };

type ResultOf<E extends keyof Entities & string, Q> = AttrsOf<E> & {
  [K in keyof Q & keyof LinkMap<E>]: LinkMap<E>[K] extends { target: infer T; has: infer H }
    ? T extends keyof Entities & string
      ? H extends 'one'
        ? ResultOf<T, Q[K]> | undefined
        : ResultOf<T, Q[K]>[]
      : never
    : never;
};

export type QueryResult<Q> = { [E in keyof Q & EntityName]: ResultOf<E, Q[E]>[] };
export type Query = { [E in EntityName]?: Node };

// --- reads --------------------------------------------------------------------------------------

type Db = AbstractPowerSyncDatabase;

/** SQL placeholders for a list of values. */
const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/**
 * A `where` object as SQL. Only equality is supported, which is all the app uses.
 *
 * Keys are attribute names, `id`, or `<link>.id` for a link the entity holds itself
 * (`'$user.id'` → `user_id`).
 */
function whereSql(entity: string, where: Record<string, unknown>): [string, unknown[]] {
  const types = attrTypes(entity);
  const clauses: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(where)) {
    let col: string;
    let type: AttrType = 'string';
    if (key === 'id') col = 'id';
    else if (key.endsWith('.id')) {
      const storage = linkStorage(appSchema, entity, key.slice(0, -3));
      if (storage?.kind !== 'fk' || !storage.own)
        throw new Error(`Unsupported where key ${entity}.${key}`);
      col = storage.column;
    } else if (key in types) {
      col = columnOf(key);
      type = types[key];
    } else throw new Error(`Unknown attribute ${entity}.${key}`);
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      throw new Error(`Only equality is supported in where (${entity}.${key})`);
    }
    clauses.push(`${col} = ?`);
    params.push(toSql(type, value));
  }
  return [clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params];
}

/** Every table a query reads, so it re-runs when any of them changes. */
function tablesOf(entity: string, node: Node, into = new Set<string>()): Set<string> {
  into.add(tableOf(entity));
  for (const [label, child] of Object.entries(node)) {
    if (label === '$') continue;
    const storage = linkStorage(appSchema, entity, label);
    if (!storage) continue;
    if (storage.kind === 'join') into.add(storage.table);
    tablesOf(storage.target, child as Node, into);
  }
  return into;
}

async function rowsById(db: Db, entity: string, ids: unknown[]) {
  const unique = [...new Set(ids.filter((v) => v != null))];
  if (!unique.length) return [];
  return db.getAll<Record<string, unknown>>(
    `SELECT * FROM ${tableOf(entity)} WHERE id IN (${marks(unique.length)})`,
    unique,
  );
}

/**
 * Converts rows to entities and fills in each requested link, recursively.
 *
 * Steps per link: find where it is stored (a column on either side, or a join table), fetch
 * every target for all parent rows in one query, resolve the targets' own links, then hand
 * each parent its targets — one object for `has: 'one'`, an array for `has: 'many'`.
 */
async function attach(db: Db, entity: string, rows: Record<string, unknown>[], node: Node) {
  const objects = rows.map((row) => toEntity(entity, row));
  for (const [label, child] of Object.entries(node)) {
    if (label === '$') continue;
    const storage = linkStorage(appSchema, entity, label);
    if (!storage) throw new Error(`Unknown link ${entity}.${label}`);

    // Pairs of (parent index, target row), however the link is stored.
    let pairs: [number, Record<string, unknown>][];
    if (storage.kind === 'fk' && storage.own) {
      const targets = await rowsById(
        db,
        storage.target,
        rows.map((r) => r[storage.column]),
      );
      const byId = new Map(targets.map((t) => [t.id, t]));
      pairs = rows.flatMap((r, at) => {
        const t = byId.get(r[storage.column]);
        return t ? [[at, t] as [number, Record<string, unknown>]] : [];
      });
    } else if (storage.kind === 'fk') {
      const ids = rows.map((r) => r.id);
      const targets = ids.length
        ? await db.getAll<Record<string, unknown>>(
            `SELECT * FROM ${tableOf(storage.holder)} WHERE ${storage.column} IN (${marks(ids.length)})`,
            ids,
          )
        : [];
      const at = new Map(rows.map((r, index) => [r.id, index]));
      pairs = targets.map((t) => [at.get(t[storage.column])!, t]);
    } else {
      const ids = rows.map((r) => r.id);
      const joins = ids.length
        ? await db.getAll<{ self: string; other: string }>(
            `SELECT ${storage.selfColumn} AS self, ${storage.otherColumn} AS other FROM ${storage.table}
             WHERE ${storage.selfColumn} IN (${marks(ids.length)})`,
            ids,
          )
        : [];
      const targets = await rowsById(
        db,
        storage.target,
        joins.map((j) => j.other),
      );
      const byId = new Map(targets.map((t) => [t.id, t]));
      const at = new Map(rows.map((r, index) => [r.id, index]));
      pairs = joins.flatMap((j) => {
        const t = byId.get(j.other);
        return t ? [[at.get(j.self)!, t] as [number, Record<string, unknown>]] : [];
      });
    }

    // Each target row once, even when several parents share it.
    const uniqueTargets = [...new Map(pairs.map(([, t]) => [t.id, t])).values()];
    const resolved = await attach(db, storage.target, uniqueTargets, child as Node);
    const resolvedById = new Map(resolved.map((o) => [o.id, o]));
    for (const object of objects) object[label] = storage.many ? [] : undefined;
    for (const [at, target] of pairs) {
      const value = resolvedById.get(target.id);
      if (storage.many) (objects[at][label] as unknown[]).push(value);
      else objects[at][label] = value;
    }
  }
  return objects;
}

/** Runs an InstaQL-shaped query against local SQLite. */
export async function runQuery<Q extends Query>(db: Db, query: Q): Promise<QueryResult<Q>> {
  const out: Record<string, unknown> = {};
  for (const [entity, node] of Object.entries(query) as [string, Node][]) {
    const [where, params] = whereSql(entity, node.$?.where ?? {});
    const rows = await db.getAll<Record<string, unknown>>(
      `SELECT * FROM ${tableOf(entity)}${where}`,
      params,
    );
    out[entity] = await attach(db, entity, rows, node);
  }
  return out as QueryResult<Q>;
}

// --- writes -------------------------------------------------------------------------------------

type Op =
  | { kind: 'update'; entity: string; id: string; value: Record<string, unknown> }
  | {
      kind: 'link' | 'unlink';
      entity: string;
      id: string;
      value: Record<string, string | string[]>;
    }
  | { kind: 'delete'; entity: string; id: string };

/** One entity's chain of changes: `db.tx.items[id].update({...}).link({...})`. */
export class TxChunk {
  readonly ops: Op[] = [];
  constructor(
    readonly entity: string,
    readonly id: string,
  ) {}
  update(value: Record<string, unknown>) {
    this.ops.push({ kind: 'update', entity: this.entity, id: this.id, value });
    return this;
  }
  link(value: Record<string, string | string[]>) {
    this.ops.push({ kind: 'link', entity: this.entity, id: this.id, value });
    return this;
  }
  unlink(value: Record<string, string | string[]>) {
    this.ops.push({ kind: 'unlink', entity: this.entity, id: this.id, value });
    return this;
  }
  delete() {
    this.ops.push({ kind: 'delete', entity: this.entity, id: this.id });
    return this;
  }
}

type TxBuilder = Record<EntityName, Record<string, TxChunk>> &
  Record<string, Record<string, TxChunk>>;

/** `db.tx.<entity>[<id>]` hands out a fresh chunk for that entity and id. */
export const tx = new Proxy({} as TxBuilder, {
  get: (_root, entity) =>
    new Proxy({}, { get: (_e, entityId) => new TxChunk(String(entity), String(entityId)) }),
});

const asList = (v: string | string[]) => (Array.isArray(v) ? v : [v]);

async function exists(t: Transaction, table: string, rowId: string) {
  return Boolean(await t.getOptional(`SELECT id FROM ${table} WHERE id = ?`, [rowId]));
}

/**
 * Writes columns to a row, inserting it if it isn't there yet.
 *
 * Check-then-write because PowerSync tables are SQLite views: there is no upsert, and
 * `rowsAffected` always reads 0.
 */
async function writeRow(
  t: Transaction,
  table: string,
  rowId: string,
  values: Record<string, unknown>,
) {
  const cols = Object.keys(values);
  if (await exists(t, table, rowId)) {
    if (!cols.length) return;
    await t.execute(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [
      ...Object.values(values),
      rowId,
    ]);
  } else {
    await t.execute(
      `INSERT INTO ${table} (id${cols.map((c) => `, ${c}`).join('')}) VALUES (?${', ?'.repeat(cols.length)})`,
      [rowId, ...Object.values(values)],
    );
  }
}

/** The household a join row belongs to, taken from whichever side has one. */
async function joinHousehold(t: Transaction, ends: [string, string][]) {
  for (const [entity, rowId] of ends) {
    if (entity === 'households') return rowId;
    if (!columnsOf(appSchema, entity).some((c) => c.column === 'household_id')) continue;
    const row = await t.getOptional<{ household_id: string | null }>(
      `SELECT household_id FROM ${tableOf(entity)} WHERE id = ?`,
      [rowId],
    );
    if (row?.household_id) return row.household_id;
  }
  return null;
}

/** Applies one op to local SQLite. Every write lands in PowerSync's upload queue. */
export async function applyOp(t: Transaction, op: Op) {
  const table = tableOf(op.entity);

  if (op.kind === 'update') {
    const types = attrTypes(op.entity);
    const values: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(op.value)) {
      if (value === undefined) continue;
      if (!(name in types)) throw new Error(`Unknown attribute ${op.entity}.${name}`);
      values[columnOf(name)] = toSql(types[name], value);
    }
    await writeRow(t, table, op.id, values);
    return;
  }

  if (op.kind === 'delete') {
    await t.execute(`DELETE FROM ${table} WHERE id = ?`, [op.id]);
    // Join rows go with it, as Instant dropped an entity's links. Columns pointing at it are left:
    // a link to a missing row reads as no link.
    for (const join of joinTables(appSchema)) {
      if (join.from === op.entity)
        await t.execute(`DELETE FROM ${join.table} WHERE from_id = ?`, [op.id]);
      if (join.to === op.entity)
        await t.execute(`DELETE FROM ${join.table} WHERE to_id = ?`, [op.id]);
    }
    return;
  }

  for (const [label, targets] of Object.entries(op.value)) {
    const storage = linkStorage(appSchema, op.entity, label);
    if (!storage) throw new Error(`Unknown link ${op.entity}.${label}`);
    const link = op.kind === 'link';

    if (storage.kind === 'fk' && storage.own) {
      const [target] = asList(targets);
      if (link) await writeRow(t, table, op.id, { [storage.column]: target });
      else
        await t.execute(
          `UPDATE ${table} SET ${storage.column} = NULL WHERE id = ? AND ${storage.column} = ?`,
          [op.id, target],
        );
    } else if (storage.kind === 'fk') {
      const holder = tableOf(storage.holder);
      for (const target of asList(targets)) {
        if (link) await writeRow(t, holder, target, { [storage.column]: op.id });
        else
          await t.execute(
            `UPDATE ${holder} SET ${storage.column} = NULL WHERE id = ? AND ${storage.column} = ?`,
            [target, op.id],
          );
      }
    } else {
      const selfIsFrom = storage.selfColumn === 'from_id';
      for (const target of asList(targets)) {
        const [fromId, toId] = selfIsFrom ? [op.id, target] : [target, op.id];
        const joinId = `${fromId}:${toId}`;
        if (!link) {
          await t.execute(`DELETE FROM ${storage.table} WHERE id = ?`, [joinId]);
          continue;
        }
        if (await exists(t, storage.table, joinId)) continue;
        const ends: [string, string][] = selfIsFrom
          ? [
              [op.entity, op.id],
              [storage.target, target],
            ]
          : [
              [storage.target, target],
              [op.entity, op.id],
            ];
        await t.execute(
          `INSERT INTO ${storage.table} (id, from_id, to_id, household_id) VALUES (?, ?, ?, ?)`,
          [joinId, fromId, toId, await joinHousehold(t, ends)],
        );
      }
    }
  }
}

// --- auth ---------------------------------------------------------------------------------------

export type User = { id: string; email?: string; isGuest: boolean };
type AuthState = { isLoading: boolean; user?: User; error?: Error };

const SESSION_KEY = 'camplist.session';

/** SecureStore on the phone; the browser has no keychain, so web keeps it in local storage. */
const storage =
  Platform.OS === 'web'
    ? { get: AsyncStorage.getItem, set: AsyncStorage.setItem, remove: AsyncStorage.removeItem }
    : {
        get: SecureStore.getItemAsync,
        set: SecureStore.setItemAsync,
        remove: SecureStore.deleteItemAsync,
      };

type Session = { token: string; user: User };

/** The PowerSync status as Instant's connection-status strings, which the bootstrap gates on. */
export type ConnectionStatus = 'connecting' | 'authenticated' | 'closed';

/**
 * Builds the `db` object the app imports.
 *
 * @param powersync an un-connected PowerSync database for this platform
 * @param urls the API (auth + uploads) and the PowerSync service
 */
export function createDb(powersync: Db, urls: { api: string; sync: string }) {
  // Auth state, as a tiny external store so `useAuth` re-renders every subscriber.
  let auth: AuthState = { isLoading: true };
  let session: Session | undefined;
  const authListeners = new Set<() => void>();
  const setAuth = (next: AuthState) => {
    auth = next;
    authListeners.forEach((l) => l());
  };

  async function api<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
    const { token, ...rest } = init;
    const res = await fetch(`${urls.api}${path}`, {
      ...rest,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...rest.headers,
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw Object.assign(new Error(`${path} failed (${res.status}) ${body}`), {
        status: res.status,
      });
    }
    return res.json() as Promise<T>;
  }

  const connector: PowerSyncBackendConnector = {
    async fetchCredentials() {
      if (!session) return null;
      // Throwing (rather than returning null) makes the SDK retry: we're probably offline.
      const { token } = await api<{ token: string }>('/auth/token', { token: session.token });
      return { endpoint: urls.sync, token };
    },
    /**
     * Sends the oldest queued transaction to the API, then marks it done.
     * A throw leaves it queued and the SDK retries — that's how offline writes land later.
     */
    async uploadData(database) {
      const transaction = await database.getNextCrudTransaction();
      if (!transaction || !session) return;
      const ops = transaction.crud.map((entry) => ({
        op: entry.op,
        type: entry.table,
        id: entry.id,
        data: entry.opData,
      }));
      const { rejected } = await api<{ rejected?: { id: string; reason: string }[] }>('/upload', {
        method: 'POST',
        token: session.token,
        body: JSON.stringify({ ops }),
      });
      if (rejected?.length) console.warn('[sync] the server rejected some writes', rejected);
      await transaction.complete();
    },
  };

  /**
   * Keeps the sync connection in step with the phone's network.
   *
   * A WebSocket on a vanished network stays "connected" until a keepalive times out, and the
   * SDK then waits that dead socket out before reconnecting. Following the OS's network state
   * makes both transitions immediate. Queued writes survive a disconnect.
   */
  let online = true;
  NetInfo.addEventListener((state) => {
    const next = state.isConnected !== false && state.isInternetReachable !== false;
    if (next === online) return;
    online = next;
    if (!session) return;
    if (online) void connect();
    else void powersync.disconnect();
  });

  const connect = () =>
    powersync.connect(connector, { connectionMethod: SyncStreamConnectionMethod.WEB_SOCKET });

  async function startSession(next: Session) {
    session = next;
    await storage.set(SESSION_KEY, JSON.stringify(next));
    setAuth({ isLoading: false, user: next.user });
    if (online) await connect();
  }

  /** Waits briefly for queued writes to reach the server, so nothing is stranded by a sign-in. */
  async function flushUploads(timeoutMs = 5000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if ((await powersync.getUploadQueueStats()).count === 0) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** Restores the stored session on launch. Works offline: the token and user are on the phone. */
  void (async () => {
    try {
      const stored = await storage.get(SESSION_KEY);
      if (!stored) return setAuth({ isLoading: false });
      session = JSON.parse(stored) as Session;
      setAuth({ isLoading: false, user: session.user });
      if (online) await connect();
      // A session the server no longer knows (expired, or the database was reset) starts over.
      api('/me', { token: session.token }).catch(async (err: { status?: number }) => {
        if (err.status === 401) await authApi.signOut();
      });
    } catch (error) {
      setAuth({ isLoading: false, error: error as Error });
    }
  })();

  const authApi = {
    /** A guest account: no email, a real user id, data syncing from the first tap. */
    async signInAsGuest() {
      const res = await fetch(`${urls.api}/api/auth/sign-in/anonymous`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      // The bearer plugin hands the session token back in this header.
      const token = res.headers.get('set-auth-token');
      if (!res.ok || !token) throw new Error(`Guest sign-in failed (${res.status})`);
      const me = await api<{ id: string; email?: string; isGuest: boolean }>('/me', { token });
      await startSession({ token, user: { ...me, isGuest: true } });
    },

    sendMagicCode({ email }: { email: string }) {
      return api<{ ok: boolean }>('/auth/send-code', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    },

    /**
     * Signs in with an emailed code.
     *
     * Steps: let the guest's queued writes reach the server; exchange the code (the server
     * carries the guest's profile over when the email is new); clear the local database, since
     * what this device may see is about to change; then sync as the new identity.
     *
     * @returns `created`: true when the guest's data came along whole (nothing left to merge)
     */
    async signInWithMagicCode({ email, code }: { email: string; code: string }) {
      await flushUploads();
      const result = await api<{
        token: string;
        user: { id: string; email?: string };
        created: boolean;
      }>('/auth/verify-code', {
        method: 'POST',
        token: session?.token,
        body: JSON.stringify({ email, code }),
      });
      await powersync.disconnectAndClear();
      await startSession({ token: result.token, user: { ...result.user, isGuest: false } });
      return { created: result.created };
    },

    async signOut() {
      session = undefined;
      await powersync.disconnectAndClear();
      await storage.remove(SESSION_KEY);
      setAuth({ isLoading: false });
    },
  };

  // Sync status, for `useConnectionStatus` and for holding queries until the first sync lands.
  const statusListeners = new Set<() => void>();
  powersync.registerListener({ statusChanged: () => statusListeners.forEach((l) => l()) });
  const subscribeStatus = (l: () => void) => {
    statusListeners.add(l);
    return () => statusListeners.delete(l);
  };
  const hasSynced = () => powersync.currentStatus.hasSynced === true;

  function useSynced() {
    return useSyncExternalStore(subscribeStatus, hasSynced, hasSynced);
  }

  return {
    tx,
    auth: authApi,
    powersync,

    useAuth(): AuthState {
      return useSyncExternalStore(
        (l) => {
          authListeners.add(l);
          return () => authListeners.delete(l);
        },
        () => auth,
        () => auth,
      );
    },

    /**
     * Instant's statuses, from PowerSync's: `authenticated` only once connected AND the first full
     * sync has landed, because that's when an empty answer really means "nothing there".
     */
    useConnectionStatus(): ConnectionStatus {
      const status = useSyncExternalStore(
        subscribeStatus,
        () => statusKey(powersync.currentStatus),
        () => statusKey(powersync.currentStatus),
      );
      return status;
    },

    /**
     * Applies changes locally at once; PowerSync uploads them when it can.
     *
     * @param chunks one chain or a list of them, applied in order in one transaction
     */
    transact(chunks: TxChunk | TxChunk[]) {
      const ops = (Array.isArray(chunks) ? chunks : [chunks]).flatMap((c) => c.ops);
      return powersync.writeTransaction(async (t) => {
        for (const op of ops) await applyOp(t, op);
      });
    },

    /**
     * Live query, re-run whenever a table it reads changes.
     *
     * `isLoading` stays true until the device has completed a first sync, and goes true again
     * for the re-run that follows it. Without that, a fresh install answers "no profile" from an
     * empty database a moment before the real one arrives, and the bootstrap makes a second
     * household (see useHousehold).
     *
     * @param query an InstaQL-shaped object, or null to skip
     */
    useQuery<Q extends Query>(query: Q | null) {
      const key = query ? JSON.stringify(query) : null;
      const synced = useSynced();
      const [state, setState] = useState<{
        key: string | null;
        synced: boolean;
        data?: QueryResult<Q>;
        error?: Error;
      }>({ key: null, synced: false });

      useEffect(() => {
        if (!key) return;
        const parsed = JSON.parse(key) as Q;
        let cancelled = false;
        const run = () =>
          runQuery(powersync, parsed).then(
            (data) => !cancelled && setState({ key, synced, data }),
            (error: Error) => !cancelled && setState({ key, synced, error }),
          );
        void run();
        const tables = new Set<string>();
        for (const [entity, node] of Object.entries(parsed)) tablesOf(entity, node as Node, tables);
        const dispose = powersync.onChange(
          { onChange: () => void run() },
          { tables: [...tables], throttleMs: 30 },
        );
        return () => {
          cancelled = true;
          dispose();
        };
      }, [key, synced]);

      if (!key) return { isLoading: false, data: undefined, error: undefined };
      const current = state.key === key && state.synced === synced;
      return {
        isLoading: !current || !synced,
        data: state.key === key ? state.data : undefined,
        error: state.key === key ? state.error : undefined,
      };
    },
  };
}

function statusKey(status: SyncStatus): ConnectionStatus {
  if (status.connected && status.hasSynced) return 'authenticated';
  return status.connecting ? 'connecting' : 'closed';
}

/** A new random id, in the UUID form Instant used. */
export const id = () => Crypto.randomUUID();
