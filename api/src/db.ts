/**
 * The one database handle, shared by Better Auth and the app's tables.
 *
 * Two drivers, picked by where the database lives:
 * - Neon (host ends in `neon.tech`): `drizzle-orm/neon-serverless`, a Pool over WebSockets.
 *   Plain TCP Postgres isn't reachable that way, which is why local dev keeps node-postgres.
 * - anything else (the Docker Postgres on finn): `drizzle-orm/node-postgres`.
 * Both support the interactive transactions `/upload` and Better Auth need (Neon's HTTP driver
 * doesn't).
 *
 * NO CONNECTION OUTLIVES A BURST OF REQUESTS. Railway sleeps the API after 10 minutes with no
 * OUTBOUND traffic, and an idle pooled connection sends keepalives that would hold it awake
 * forever. So idle connections close after a few seconds and nothing is kept warm (`min: 0`).
 */
import { Pool as NeonPool } from '@neondatabase/serverless';
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-serverless';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

const connectionString =
  process.env.DATABASE_URL ?? 'postgresql://postgres:dev@localhost:5440/camplist';

const isNeon = new URL(connectionString).hostname.endsWith('neon.tech');

const options = { connectionString, min: 0, max: 5, idleTimeoutMillis: 3_000 };

export const pool = isNeon ? new NeonPool(options) : new pg.Pool(options);

/** Typed as node-postgres; the Neon database is the same PgDatabase with another session. */
export const db = isNeon
  ? (drizzleNeon({ client: pool as NeonPool, schema }) as unknown as ReturnType<
      typeof drizzlePg<typeof schema>
    >)
  : drizzlePg({ client: pool as pg.Pool, schema });

export type Db = typeof db;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * For scripts outside api/ (`scripts/`): the repo root has its own drizzle-orm copy (the app's),
 * and SQL built with one copy doesn't typecheck against tables from the other.
 */
export { count, eq, getTableName } from 'drizzle-orm';
