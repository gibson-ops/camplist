# Camplist API and sync

Two services sit behind the app:

| Service       | What it does                                                          | Code                       |
| ------------- | --------------------------------------------------------------------- | -------------------------- |
| **API**       | Sign-in (Better Auth), JWTs for PowerSync, and the checked write path | `api/` (Hono, Node 26)     |
| **PowerSync** | Streams each user's rows from Postgres into SQLite on their phone     | `powersync/` (stock image) |

Reads never touch the API: they come from SQLite on the phone, which PowerSync keeps current.
Writes go into PowerSync's upload queue on the phone, which posts them to `POST /upload`.

## Schema and migrations

`src/schema.ts` (Drizzle) is the source of truth for every table; `src/authSchema.ts` holds
Better Auth's, as its CLI generates them. The phone's copy is `mobile/lib/schema.ts`, and
`test/schema.test.ts` fails when the two disagree on a table, a column or a type.

To change a table:

1. Edit `src/schema.ts` and `mobile/lib/schema.ts`.
2. `npm run db:generate -- --name <what changed>` writes a migration into `drizzle/`; commit it.
3. A new synced table also needs `ALTER PUBLICATION powersync ADD TABLE <name>;` appended to
   that migration, and a query in `powersync/sync-config.yaml`. The schema test checks both.
4. `npm run migrate` applies it locally; Railway's pre-deploy command does the same.

## Endpoints

All JSON. "Bearer" is the Better Auth session token the app stores.

| Route                              | Body / auth                                 | Answer                                                        |
| ---------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| `POST /api/auth/sign-in/anonymous` | `{}`                                        | guest; token in the `set-auth-token` header                   |
| `GET /api/auth/jwks`               |                                             | the keys PowerSync verifies JWTs with                         |
| `POST /auth/send-code`             | `{ email }`                                 | `{ ok: true }`, or 400 with Better Auth's error               |
| `POST /auth/verify-code`           | `{ email, code }`, Bearer optional          | `{ token, user: { id, email }, created }`, or 400 `{ error }` |
| `GET /auth/token`                  | Bearer                                      | `{ token }`: a 15-minute JWT for PowerSync                    |
| `GET /me`                          | Bearer                                      | `{ id, email, isGuest }` (`email` null for a guest)           |
| `POST /invitations`                | Bearer (not a guest), `{ personId, email }` | `{ ok: true }`, 400 `{ error }`, or 403 for a guest           |
| `POST /upload`                     | Bearer, `{ ops: [{ op, type, id, data }] }` | `{ ok: true, rejected: [{ id, type, reason }] }`              |
| `GET /dev/last-code?email=`        | only without `RESEND_API_KEY`               | `{ code }`, for tests                                         |

- `verify-code` with a guest's Bearer token links the guest. `created` is true when the account
  is new (it takes over the guest's profile), false when an existing account now also reaches
  the guest's households and the app should offer the merge.
- An invitation names a person, not just an address. Signing in with the address (`verify-code`,
  or `/me` on launch) makes the account that person and joins their household; see
  `src/invite.ts`.
- `upload` applies one PowerSync transaction. A refused op is rolled back alone and listed in
  `rejected`; the rest commit. Only a database error answers 5xx, which PowerSync retries.
- The write rules are at the top of `src/upload.ts`. In short: every row is checked against the
  caller's households; creating a household grants access to it; `household_members` rows are
  only for your own profile, and the server keeps `profile_households` in step with them;
  `profile_households` and `invitations` are never written by a phone.

## How PowerSync hands values to the phone

| Postgres           | On the phone (SQLite)                                           |
| ------------------ | --------------------------------------------------------------- |
| `boolean`          | integer `1` / `0`                                               |
| `timestamptz`      | text, ISO 8601 with microseconds: `2027-03-01T15:30:00.000000Z` |
| `jsonb`            | text: the JSON, serialized                                      |
| `double precision` | real                                                            |
| `text`             | text                                                            |

The timestamp form is what sync config edition 3 sends; the test in `test/upload.test.ts` pins it.

## Environment

### API

| Variable             | Required in production | Default (dev)                                                 |
| -------------------- | ---------------------- | ------------------------------------------------------------- |
| `DATABASE_URL`       | yes                    | `postgresql://postgres:dev@localhost:5440/camplist`           |
| `BETTER_AUTH_SECRET` | yes                    | a fixed dev string                                            |
| `RESEND_API_KEY`     | yes                    | unset: codes go to stdout and `/dev/last-code`                |
| `EMAIL_FROM`         | no                     | `Camplist <hello@mail.getcamplist.com>`                       |
| `API_URL`            | yes                    | `https://cl-api-powersync.argo.gibsonops.com` (JWT issuer)    |
| `SYNC_URL`           | yes                    | `https://cl-sync-powersync.argo.gibsonops.com` (JWT audience) |
| `WEB_ORIGINS`        | for a web build        | `https://cl-metro-powersync.argo.gibsonops.com` (comma list)  |
| `PORT`               | set by Railway         | `3001`                                                        |
| `NODE_ENV`           | `production`           |                                                               |

**Postgres driver, chosen by host.** When `DATABASE_URL`'s host ends in `neon.tech`, the API uses
`@neondatabase/serverless`'s `Pool` (WebSockets); otherwise plain `pg`. Both are pg-compatible
and support the interactive transaction `/upload` and Better Auth need, which Neon's HTTP
driver doesn't.

### PowerSync

| Variable                 | Example                                                                 |
| ------------------------ | ----------------------------------------------------------------------- |
| `PS_DATA_SOURCE_URI`     | the app database, **direct** (unpooled) Neon host: replication needs it |
| `PS_DATA_SOURCE_SSLMODE` | `verify-full` on Neon, `disable` locally                                |
| `PS_STORAGE_URI`         | a second Postgres database for PowerSync's own state                    |
| `PS_STORAGE_SSLMODE`     | as above                                                                |
| `PS_PORT`                | `8080`                                                                  |
| `PS_JWKS_URI`            | `https://<api host>/api/auth/jwks`                                      |
| `PS_JWT_AUDIENCE`        | the API's `SYNC_URL`                                                    |

## Railway and Neon

**The API sleeps** (Railway serverless). Railway puts a service to sleep after 10 minutes with
no _outbound_ traffic, so the API sends nothing while idle:

- the pool keeps no idle connections (`min: 0`, closed after 3 seconds idle; `src/db.ts`);
- no telemetry SDK, no timers: nothing in the server's dependencies calls `setInterval`;
- logs go to stdout.

Production runs in the Railway project `camplist` (Gibson Ops workspace, `us-west2`) on Neon
project `camplist` (`aws-us-west-2`). Secrets live in Infisical project `camplist`, env `prod`.

| Service     | Host                           | Sleeps |
| ----------- | ------------------------------ | ------ |
| `api`       | `https://api.getcamplist.com`  | yes    |
| `powersync` | `https://sync.getcamplist.com` | no     |

Deploy: Dockerfile `api/Dockerfile`, pre-deploy command `npm run migrate` (applies the committed
migrations in `drizzle/`; a no-op when there are none). The services aren't linked to GitHub, so
a deploy is a `railway up`, authenticated by the project token `RAILWAY_TOKEN` in Infisical.
Uploading from the repo root fails ("prefix not found"), so upload a clean copy holding only
`api/` (the service's `RAILWAY_DOCKERFILE_PATH` is `api/Dockerfile`):

```bash
rm -rf /tmp/cl-api-ctx && mkdir /tmp/cl-api-ctx && git archive HEAD api | tar -x -C /tmp/cl-api-ctx
railway up /tmp/cl-api-ctx --path-as-root --service api --environment production --detach
railway up powersync --path-as-root --service powersync --environment production --detach
```

**PowerSync is always on.** It holds Postgres' logical replication stream open, so it can't
sleep, and it keeps Neon's compute awake too. Budget for both running all the time.
Dockerfile `powersync/Dockerfile`, build context `powersync/`.

Neon setup: create the project on **Postgres 18** (Neon's default, and what the local stack runs),
enable **logical replication** (project settings), then create the `powersync` storage database
alongside the app database. The migrations create the publication.

One caveat, not yet measured: PowerSync fetches `PS_JWKS_URI` to verify tokens and caches the
keys. Each refetch is an inbound request that wakes a sleeping API (a cold start, not a
keep-alive). If that shows up in the bill, paste the JWKS into `service.yaml` as a static key.

## Local stack (finn)

| Piece                             | Where                                                          |
| --------------------------------- | -------------------------------------------------------------- |
| Postgres 18 (`wal_level=logical`) | `localhost:5440`, database `camplist`, user `postgres` / `dev` |
| PowerSync 1.31.1                  | `https://cl-sync-powersync.argo.gibsonops.com` (`:5172`)       |
| API                               | `https://cl-api-powersync.argo.gibsonops.com` (`:3001`)        |

```bash
docker compose up -d                 # from the repo root: Postgres + PowerSync
cd api && npm install && npm run migrate
argo run cl-api-powersync -- ./node_modules/.bin/tsx watch src/index.ts
npm test                             # needs the stack above, without RESEND_API_KEY
```

PowerSync reports "Publication 'powersync' does not exist" until the first `npm run migrate`;
`docker compose restart powersync` after it. `docker compose down -v` resets everything.
