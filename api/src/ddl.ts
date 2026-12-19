/**
 * Postgres DDL generated from the model, idempotent so it can run on every deploy.
 *
 * Additive only: it creates missing tables, columns and indexes and never drops or retypes
 * anything. A rename or a type change needs a hand-written migration.
 */
import type { AttrType } from '../../schemaDsl.ts';
import { TABLES } from './model.ts';

const PG_TYPE: Record<AttrType, string> = {
  string: 'text',
  number: 'double precision',
  boolean: 'boolean',
  date: 'timestamptz',
  json: 'jsonb',
};

/** The publication PowerSync replicates from. Named in the PowerSync docs' default setup. */
export const PUBLICATION = 'powersync';

const q = (name: string) => `"${name}"`;

/** Statements that bring the database up to the model, in order. */
export function ddl(): string[] {
  const statements: string[] = [];

  // Step 1: the app's tables, their columns and an index on every link column.
  for (const { table, columns } of TABLES) {
    statements.push(`CREATE TABLE IF NOT EXISTS ${q(table)} (id text PRIMARY KEY)`);
    for (const { column, type } of columns) {
      statements.push(
        `ALTER TABLE ${q(table)} ADD COLUMN IF NOT EXISTS ${q(column)} ${PG_TYPE[type]}`,
      );
      if (column.endsWith('_id')) {
        statements.push(
          `CREATE INDEX IF NOT EXISTS ${q(`${table}_${column}_idx`)} ON ${q(table)} (${q(column)})`,
        );
      }
    }
  }

  // Step 2: the access table. Server-written only; it is what the sync streams and the upload
  // checks read to answer "which households can this user see".
  statements.push(
    `CREATE TABLE IF NOT EXISTS household_access (
       id text PRIMARY KEY,
       user_id text NOT NULL,
       household_id text NOT NULL,
       UNIQUE (user_id, household_id)
     )`,
    'CREATE INDEX IF NOT EXISTS household_access_household_id_idx ON household_access (household_id)',
  );

  return statements;
}

/** Every table PowerSync must replicate: the app's tables plus the access table. */
export function replicatedTables(): string[] {
  return [...TABLES.map((t) => t.table), 'household_access'];
}
