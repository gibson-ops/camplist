/**
 * A real Drizzle database for tests, standing in for `lib/db`'s.
 *
 * - Drizzle's async `sqlite-proxy` driver over Node's built-in SQLite, in memory. Async on
 *   purpose: PowerSync's driver is async too, so code that forgets an `await` fails here the way
 *   it would on a phone.
 * - Tables are plain SQLite tables built from `lib/schema.ts`, so `db.query.*`, inserts,
 *   updates, deletes and transactions all run for real.
 * - NOT NULL is kept, because the server enforces it on upload: a write missing a required
 *   column fails here instead of being refused later. Foreign keys are left out, as on the phone.
 *
 * `jest.mock` factories are hoisted above imports, so build it inside the factory and read it back
 * with `jest.requireMock`:
 *
 *     jest.mock('./db', () => {
 *       const test = require('../test/drizzleDb').createTestDb();
 *       return { __test: test, db: test.db, id: () => ... };
 *     });
 */
import { DatabaseSync } from 'node:sqlite';
import { is } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from '../lib/schema';

/** One SQL statement as the database ran it, for tests that care about order. */
export type Statement = { sql: string; params: unknown[] };

/**
 * Opens a fresh in-memory database with every table in the schema.
 *
 * @returns
 * - `db`: the Drizzle database.
 * - `rows(table)`: a table read back as plain objects.
 * - `statements`: every statement run so far.
 * - `settled()`: waits for every transaction started so far, for callers that fire one without
 *   returning it.
 * - `clear()`: empties every table and the statement log, between tests.
 */
export function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  const tables = Object.values(schema).filter((value) => is(value, SQLiteTable));
  const names = tables.map((table) => getTableConfig(table).name);
  for (const table of tables) {
    const { name, columns } = getTableConfig(table);
    const defs = columns.map(
      (col) =>
        `"${col.name}" ${col.getSQLType()}${col.primary ? ' PRIMARY KEY' : ''}${col.notNull && !col.primary ? ' NOT NULL' : ''}`,
    );
    sqlite.exec(`CREATE TABLE "${name}" (${defs.join(', ')})`);
  }

  const statements: Statement[] = [];

  /**
   * The proxy contract (drizzle-orm/sqlite-proxy/session.js): rows come back as arrays of
   * values in column order, never as objects. `get` returns one such array (or undefined), `all`
   * and `values` a list of them, and `run` (including BEGIN/COMMIT/ROLLBACK) nothing.
   */
  const proxied = drizzle(
    async (sql, params, method) => {
      statements.push({ sql, params });
      const statement = sqlite.prepare(sql);
      if (method === 'run') {
        statement.run(...(params as never[]));
        return { rows: [] };
      }
      statement.setReturnArrays(true);
      const rows =
        method === 'get'
          ? statement.get(...(params as never[]))
          : statement.all(...(params as never[]));
      return { rows: rows as never };
    },
    { schema },
  );

  /**
   * Transactions run one at a time, as PowerSync's do behind its write lock.
   *
   * The proxy has no lock of its own: two overlapping transactions on one connection would nest
   * a second BEGIN inside the first and fail. Queuing them also gives `settled()` something to
   * wait on.
   */
  let queue: Promise<unknown> = Promise.resolve();
  const transaction = proxied.transaction.bind(proxied);
  proxied.transaction = ((run, config) => {
    const next = queue.then(() => transaction(run, config));
    queue = next.catch(() => {});
    return next;
  }) as typeof proxied.transaction;

  return {
    db: proxied,
    statements,
    settled: () => queue,
    clear: () => {
      for (const name of names) sqlite.exec(`DELETE FROM "${name}"`);
      statements.length = 0;
    },
    /** Every row of a table, as SQLite stores them (snake_case columns, JSON as text). */
    rows: (table: string) =>
      sqlite.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all() as Record<string, unknown>[],
  };
}

export type TestDb = ReturnType<typeof createTestDb>;
