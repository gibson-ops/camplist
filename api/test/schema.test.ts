/**
 * The contract between the server and the phone: the same tables and columns on both sides.
 *
 * - `src/schema.ts` (Postgres) is the source of truth;
 * - `mobile/lib/schema.ts` (SQLite on the phone) must match it table for table, column for column;
 * - every synced table must be in the `powersync` publication and in the sync config, or its rows
 *   never reach a phone. The publication check reads the local database.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { is, sql } from 'drizzle-orm';
import { getTableConfig as pgConfig } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as phone from '../../mobile/lib/schema.ts';
import { db, pool } from '../src/db.ts';
import { syncedTables } from '../src/schema.ts';

after(() => pool.end());

/** How each Postgres type is stored on the phone. */
const SQLITE_TYPE: Record<string, string> = {
  text: 'text',
  boolean: 'integer',
  'timestamp with time zone': 'text',
  jsonb: 'text',
  'double precision': 'real',
};

const columnsOf = (columns: { name: string; getSQLType(): string }[], map = (t: string) => t) =>
  Object.fromEntries(columns.map((c) => [c.name, map(c.getSQLType())]).sort());

test('the phone has every synced table, with the same columns and matching types', () => {
  const server = Object.fromEntries(
    Object.values(syncedTables).map((table) => {
      const { name, columns } = pgConfig(table);
      return [name, columnsOf(columns, (type) => SQLITE_TYPE[type] ?? `unmapped ${type}`)];
    }),
  );
  const device = Object.fromEntries(
    (Object.values(phone) as unknown[])
      .filter((value): value is SQLiteTable => is(value, SQLiteTable))
      .map((table) => {
        const { name, columns } = sqliteConfig(table);
        return [name, columnsOf(columns)];
      }),
  );
  assert.deepEqual(device, server);
});

test('every synced table is published to PowerSync and has a sync query', async () => {
  const names = Object.values(syncedTables).map((table) => pgConfig(table).name);

  const { rows } = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_publication_tables WHERE pubname = 'powersync'`,
  );
  assert.deepEqual(
    rows.map((r) => r.tablename).sort(),
    [...names, 'household_access'].sort(),
    'the powersync publication',
  );

  const syncConfig = readFileSync(
    new URL('../../powersync/sync-config.yaml', import.meta.url),
    'utf8',
  );
  for (const name of names) {
    assert.match(syncConfig, new RegExp(`FROM ${name} WHERE`), `sync-config.yaml queries ${name}`);
  }
});
