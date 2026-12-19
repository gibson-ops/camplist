/**
 * End-to-end test against the local stack (docker compose up, npm run migrate, API running
 * without RESEND_API_KEY so /dev/last-code exists).
 *
 * Covers: guest sign-in, a first-launch upload, refused writes from another user, PowerSync
 * accepting the API's JWT and streaming the rows back, and a guest signing in by email code.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { pool } from '../src/db.ts';

const API = process.env.TEST_API_URL ?? 'http://localhost:3001';
const SYNC = process.env.TEST_SYNC_URL ?? 'http://localhost:5172';
// Node's fetch sends Sec-Fetch-Mode, which makes Better Auth require a trusted Origin.
// The phone's fetch sends neither, so it never hits this check.
const ORIGIN = new URL(process.env.API_URL ?? 'https://cl-api-powersync.argo.gibsonops.com').origin;

after(() => pool.end());

async function call(path: string, token?: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { res, json: (await res.json()) as any };
}

async function guest() {
  const { res, json } = await call('/api/auth/sign-in/anonymous', undefined, {});
  assert.equal(res.status, 200);
  const token = res.headers.get('set-auth-token');
  assert.ok(token);
  return { token, userId: json.user.id as string };
}

/** The first-launch upload: a household, the caller's profile, and the link between them. */
async function bootstrap(token: string, userId: string) {
  const householdId = randomUUID();
  const profileId = randomUUID();
  const tripId = randomUUID();
  const { res, json } = await call('/upload', token, {
    ops: [
      {
        op: 'PUT',
        type: 'households',
        id: householdId,
        data: { name: 'Camp', created_at: '2026-12-19 10:00:00.000Z' },
      },
      // PUT first, then PATCH user_id: the order the app's compat layer may produce.
      { op: 'PUT', type: 'profiles', id: profileId, data: { name: 'Me' } },
      { op: 'PATCH', type: 'profiles', id: profileId, data: { user_id: userId } },
      {
        op: 'PUT',
        type: 'profile_households',
        id: `${profileId}:${householdId}`,
        data: { from_id: profileId, to_id: householdId },
      },
      {
        op: 'PUT',
        type: 'household_members',
        id: randomUUID(),
        data: { profile_id: profileId, household_id: householdId, role: 'owner' },
      },
      {
        op: 'PUT',
        type: 'trips',
        id: tripId,
        data: {
          name: 'Moab',
          household_id: householdId,
          is_template: 1,
          tags: '["desert"]',
          depart_at: '2027-03-01 15:30:00.000Z',
        },
      },
    ],
  });
  assert.equal(res.status, 200);
  assert.deepEqual(json, { ok: true, rejected: [] });
  return { householdId, profileId, tripId };
}

/** Reads one PowerSync sync stream up to its first complete checkpoint; returns the rows. */
async function syncedRows(sessionToken: string) {
  const { json } = await call('/auth/token', sessionToken);
  assert.ok(json.token, 'GET /auth/token returns a JWT');
  const res = await fetch(`${SYNC}/sync/stream`, {
    method: 'POST',
    headers: { authorization: `Token ${json.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw_data: true }),
  });
  assert.equal(res.status, 200, 'PowerSync accepts the JWT');
  const rows: { object_type: string; object_id: string; data: Record<string, unknown> }[] = [];
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = res.body!.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    buffer += decoder.decode(chunk.value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      for (const op of line.data?.data ?? []) {
        if (op.op === 'PUT')
          rows.push({
            object_type: op.object_type,
            object_id: op.object_id,
            data: JSON.parse(op.data),
          });
      }
      if (line.checkpoint_complete) {
        await reader.cancel();
        return rows;
      }
    }
  }
  return rows;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a guest bootstraps, other users are refused, PowerSync streams it back', async () => {
  const alice = await guest();
  const mine = await bootstrap(alice.token, alice.userId);

  const access = await pool.query(
    'SELECT 1 FROM household_access WHERE user_id = $1 AND household_id = $2',
    [alice.userId, mine.householdId],
  );
  assert.equal(access.rowCount, 1, 'linking the profile granted access');

  const me = await call('/me', alice.token);
  assert.deepEqual(me.json, { id: alice.userId, email: null, isGuest: true });

  // Another guest can't touch Alice's household, and their refusals don't sink their good ops.
  const bob = await guest();
  const theirs = await bootstrap(bob.token, bob.userId);
  const { json } = await call('/upload', bob.token, {
    ops: [
      { op: 'PATCH', type: 'trips', id: mine.tripId, data: { name: 'hijacked' } },
      {
        op: 'PUT',
        type: 'trips',
        id: randomUUID(),
        data: { name: 'x', household_id: mine.householdId },
      },
      {
        op: 'PUT',
        type: 'profile_households',
        id: `${theirs.profileId}:${mine.householdId}`,
        data: { from_id: theirs.profileId, to_id: mine.householdId },
      },
      { op: 'PATCH', type: 'profiles', id: mine.profileId, data: { name: 'hijacked' } },
      {
        op: 'PUT',
        type: 'invitations',
        id: randomUUID(),
        data: { household_id: theirs.householdId },
      },
      { op: 'PATCH', type: 'trips', id: theirs.tripId, data: { tags: 'not json' } },
      { op: 'PATCH', type: 'trips', id: theirs.tripId, data: { name: 'Zion' } },
    ],
  });
  assert.equal(json.ok, true);
  assert.equal(json.rejected.length, 6, JSON.stringify(json.rejected));
  const trip = await pool.query('SELECT name FROM trips WHERE id = ANY($1) ORDER BY name', [
    [mine.tripId, theirs.tripId],
  ]);
  assert.deepEqual(
    trip.rows.map((r) => r.name),
    ['Moab', 'Zion'],
  );

  // PowerSync replicates asynchronously; give it a moment, then read Alice's stream.
  await sleep(1000);
  const rows = await syncedRows(alice.token);
  const types = new Set(rows.map((r) => r.object_type));
  for (const t of ['households', 'profiles', 'profile_households', 'household_members', 'trips']) {
    assert.ok(types.has(t), `streams ${t}`);
  }
  assert.ok(!rows.some((r) => r.object_id === theirs.tripId), "doesn't stream Bob's trip");
  const synced = rows.find((r) => r.object_id === mine.tripId)!.data;
  // How PowerSync serializes Postgres types to the phone.
  assert.equal(synced.is_template, 1);
  assert.equal(synced.tags, '["desert"]');
  // Sync config edition 3: ISO 8601 with a T and microseconds (not the older space-separated form).
  assert.equal(synced.depart_at, '2027-03-01T15:30:00.000000Z');
});

test('a guest signs in by email code and keeps their data', async () => {
  const alice = await guest();
  const mine = await bootstrap(alice.token, alice.userId);
  const email = `test-${randomUUID()}@example.com`;

  assert.deepEqual((await call('/auth/send-code', undefined, { email })).json, { ok: true });
  const { code } = (await call(`/dev/last-code?email=${encodeURIComponent(email)}`)).json;
  assert.match(code, /^\d{6}$/);

  const wrong = await call('/auth/verify-code', alice.token, { email, code: '000000' });
  assert.equal(wrong.res.status, 400);

  const { res, json } = await call('/auth/verify-code', alice.token, { email, code });
  assert.equal(res.status, 200);
  assert.equal(json.user.email, email);
  assert.equal(json.created, true, 'a new account takes the guest over');
  assert.ok(json.token);

  const me = await call('/me', json.token);
  assert.deepEqual(me.json, { id: json.user.id, email, isGuest: false });
  const profile = await pool.query('SELECT user_id FROM profiles WHERE id = $1', [mine.profileId]);
  assert.equal(profile.rows[0].user_id, json.user.id, 'the profile moved to the account');

  // The account can keep writing to the household the guest made.
  const write = await call('/upload', json.token, {
    ops: [{ op: 'PATCH', type: 'trips', id: mine.tripId, data: { notes: 'bring water' } }],
  });
  assert.deepEqual(write.json, { ok: true, rejected: [] });
});

/** Signs a guest in by emailed code; returns the account's session token and verify-code body. */
async function signInByEmail(guestToken: string, email: string) {
  await call('/auth/send-code', undefined, { email });
  const { code } = (await call(`/dev/last-code?email=${encodeURIComponent(email)}`)).json;
  const { res, json } = await call('/auth/verify-code', guestToken, { email, code });
  assert.equal(res.status, 200);
  return json as { token: string; user: { id: string }; created: boolean };
}

test('an existing account merges a guest household into its own (mobile/lib/merge.ts)', async () => {
  // The account, made on one phone.
  const firstGuest = await guest();
  const home = await bootstrap(firstGuest.token, firstGuest.userId);
  const email = `test-${randomUUID()}@example.com`;
  await signInByEmail(firstGuest.token, email);

  // A guest on another phone, with a person and a list of their own.
  const secondGuest = await guest();
  const left = await bootstrap(secondGuest.token, secondGuest.userId);
  const personId = randomUUID();
  const listId = randomUUID();
  const setup = await call('/upload', secondGuest.token, {
    ops: [
      {
        op: 'PUT',
        type: 'people',
        id: personId,
        data: { name: 'Me', household_id: left.householdId, profile_id: left.profileId },
      },
      {
        op: 'PUT',
        type: 'lists',
        id: listId,
        data: {
          name: 'Gear',
          household_id: left.householdId,
          trip_id: left.tripId,
          owner_id: personId,
        },
      },
    ],
  });
  assert.deepEqual(setup.json.rejected, []);

  // Signing in to the existing account leaves the guest household readable to it.
  const account = await signInByEmail(secondGuest.token, email);
  assert.equal(account.created, false, 'an existing account left a household to merge');
  const access = await pool.query('SELECT household_id FROM household_access WHERE user_id = $1', [
    account.user.id,
  ]);
  assert.deepEqual(
    new Set(access.rows.map((r) => r.household_id)),
    new Set([home.householdId, left.householdId]),
  );

  // The client moves rows between the two households: re-stamp, relink, re-own, absorb.
  const homePerson = randomUUID();
  const { json } = await call('/upload', account.token, {
    ops: [
      {
        op: 'PUT',
        type: 'people',
        id: homePerson,
        data: { name: 'Me', household_id: home.householdId },
      },
      { op: 'PATCH', type: 'trips', id: left.tripId, data: { household_id: home.householdId } },
      {
        op: 'PATCH',
        type: 'lists',
        id: listId,
        data: { household_id: home.householdId, owner_id: homePerson },
      },
      { op: 'DELETE', type: 'people', id: personId },
      // Still refused: moving a row into a household the account can't reach.
      { op: 'PATCH', type: 'trips', id: home.tripId, data: { household_id: randomUUID() } },
    ],
  });
  assert.equal(json.rejected.length, 1, JSON.stringify(json.rejected));
  assert.equal(json.rejected[0].id, home.tripId);
  const moved = await pool.query('SELECT household_id FROM trips WHERE id = $1', [left.tripId]);
  assert.equal(moved.rows[0].household_id, home.householdId);
  const list = await pool.query('SELECT household_id, owner_id FROM lists WHERE id = $1', [listId]);
  assert.deepEqual(list.rows[0], { household_id: home.householdId, owner_id: homePerson });
});
