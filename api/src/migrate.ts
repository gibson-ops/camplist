/**
 * Brings the database up to the model. Safe to re-run; runs on every deploy before the server.
 *
 * Steps:
 * 1. Better Auth's tables (user, session, account, verification, jwks).
 * 2. The app's tables from schema.ts (see ddl.ts).
 * 3. The publication PowerSync replicates, kept in step with the tables.
 */
import { getMigrations } from 'better-auth/db/migration';
import { auth } from './auth.js';
import { pool } from './db.js';
import { ddl, PUBLICATION, replicatedTables } from './ddl.ts';

// Step 1.
const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(auth.options);
console.log('auth tables to create:', toBeCreated.map((t) => t.table).join(', ') || 'none');
console.log('auth tables to alter:', toBeAdded.map((t) => t.table).join(', ') || 'none');
await runMigrations();

// Step 2.
for (const statement of ddl()) await pool.query(statement);
console.log('app tables up to date');

// Step 3.
const { rowCount } = await pool.query('SELECT 1 FROM pg_publication WHERE pubname = $1', [
  PUBLICATION,
]);
if (!rowCount) await pool.query(`CREATE PUBLICATION ${PUBLICATION}`);
const { rows } = await pool.query<{ tablename: string }>(
  "SELECT tablename FROM pg_publication_tables WHERE pubname = $1 AND schemaname = 'public'",
  [PUBLICATION],
);
const published = new Set(rows.map((r) => r.tablename));
for (const table of replicatedTables()) {
  if (!published.has(table)) {
    await pool.query(`ALTER PUBLICATION ${PUBLICATION} ADD TABLE "${table}"`);
    console.log(`published ${table}`);
  }
}

await pool.end();
