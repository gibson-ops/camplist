/**
 * The one connection pool, shared by Better Auth's tables and the app's tables.
 *
 * Two drivers, picked by where the database lives:
 * - Neon (host ends in `neon.tech`): `@neondatabase/serverless`'s Pool, over WebSockets. Plain
 *   TCP Postgres isn't reachable that way, which is why local dev keeps `pg`.
 * - anything else (the Docker Postgres on finn): `pg`'s Pool.
 * Both are node-postgres compatible, which is what Better Auth and the upload's interactive
 * transaction need.
 *
 * NO CONNECTION OUTLIVES A BURST OF REQUESTS. Railway sleeps the API after 10 minutes with no
 * OUTBOUND traffic, and an idle pooled connection sends keepalives that would hold it awake
 * forever. So idle connections close after a few seconds and nothing is kept warm (`min: 0`).
 */
import { Pool as NeonPool } from '@neondatabase/serverless';
import pg from 'pg';

const connectionString =
  process.env.DATABASE_URL ?? 'postgresql://postgres:dev@localhost:5440/camplist';

const isNeon = new URL(connectionString).hostname.endsWith('neon.tech');

const options = { connectionString, min: 0, max: 5, idleTimeoutMillis: 3_000 };

export const pool: pg.Pool = isNeon
  ? (new NeonPool(options) as unknown as pg.Pool)
  : new pg.Pool(options);
