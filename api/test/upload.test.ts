/**
 * End-to-end test against the local stack (docker compose up, npm run migrate, API running
 * without RESEND_API_KEY so /dev/last-code exists).
 *
 * Covers: guest sign-in, a first-launch upload, refused writes from another user, PowerSync
 * accepting the API's JWT and streaming the rows back, a guest signing in by email code,
 * merging a guest household into an existing account, and inviting someone into a household.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db, pool } from '../src/db.ts';
import {
  householdAccess,
  householdMembers,
  invitations,
  lists,
  people,
  profileHouseholds,
  profiles,
  trips,
} from '../src/schema.ts';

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

/**
 * The app's first launch, as it uploads it: whole-row PUTs of the profile, a household, the
 * membership and a person, in that order, in one transaction. Then a trip.
 */
async function bootstrap(token: string, userId: string) {
  const householdId = randomUUID();
  const profileId = randomUUID();
  const personId = randomUUID();
  const tripId = randomUUID();
  const now = '2026-12-19T10:00:00.000Z';
  const { res, json } = await call('/upload', token, {
    ops: [
      {
        op: 'PUT',
        type: 'profiles',
        id: profileId,
        data: { name: 'Me', created_at: now, user_id: userId },
      },
      {
        op: 'PUT',
        type: 'households',
        id: householdId,
        data: { name: 'My household', created_at: now },
      },
      {
        op: 'PUT',
        type: 'household_members',
        id: randomUUID(),
        data: { role: 'owner', joined_at: now, profile_id: profileId, household_id: householdId },
      },
      {
        op: 'PUT',
        type: 'people',
        id: personId,
        data: { name: 'Me', household_id: householdId, created_at: now, profile_id: profileId },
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
  return { householdId, profileId, personId, tripId };
}

const accessOf = async (userId: string) =>
  (
    await db
      .select({ householdId: householdAccess.householdId })
      .from(householdAccess)
      .where(eq(householdAccess.userId, userId))
  ).map((r) => r.householdId);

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

test("a fresh guest's first launch is accepted whole, and the server links the profile", async () => {
  const alice = await guest();
  const mine = await bootstrap(alice.token, alice.userId);

  assert.deepEqual(await accessOf(alice.userId), [mine.householdId], 'creating it granted access');
  const links = await db
    .select()
    .from(profileHouseholds)
    .where(eq(profileHouseholds.fromId, mine.profileId));
  assert.deepEqual(links, [
    {
      id: `${mine.profileId}:${mine.householdId}`,
      fromId: mine.profileId,
      toId: mine.householdId,
      householdId: mine.householdId,
    },
  ]);
});

test('other users are refused, and PowerSync streams each user only their own', async () => {
  const alice = await guest();
  const mine = await bootstrap(alice.token, alice.userId);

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
        type: 'household_members',
        id: randomUUID(),
        data: { role: 'member', profile_id: theirs.profileId, household_id: mine.householdId },
      },
      { op: 'PUT', type: 'households', id: mine.householdId, data: { name: 'hijacked' } },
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
  assert.equal(json.rejected.length, 8, JSON.stringify(json.rejected));
  const names = await db
    .select({ name: trips.name })
    .from(trips)
    .where(inArray(trips.id, [mine.tripId, theirs.tripId]))
    .orderBy(trips.name);
  assert.deepEqual(
    names.map((r) => r.name),
    ['Moab', 'Zion'],
  );

  // PowerSync replicates asynchronously; give it a moment, then read Alice's stream.
  await sleep(1000);
  const rows = await syncedRows(alice.token);
  const types = new Set(rows.map((r) => r.object_type));
  for (const t of [
    'households',
    'profiles',
    'profile_households',
    'household_members',
    'people',
    'trips',
  ]) {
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

  // A list made for the guest's person, titled "Me" like the person it was copied from.
  const listId = randomUUID();
  const list = await call('/upload', alice.token, {
    ops: [
      {
        op: 'PUT',
        type: 'lists',
        id: listId,
        data: {
          name: 'Me',
          kind: 'outbound',
          sort_order: 1,
          trip_id: mine.tripId,
          household_id: mine.householdId,
          owner_id: mine.personId,
          created_at: new Date().toISOString(),
        },
      },
    ],
  });
  assert.deepEqual(list.json, { ok: true, rejected: [] });

  const wrong = await call('/auth/verify-code', alice.token, { email, code: '000000' });
  assert.equal(wrong.res.status, 400);

  const { res, json } = await call('/auth/verify-code', alice.token, { email, code });
  assert.equal(res.status, 200);
  assert.equal(json.user.email, email);
  assert.equal(json.created, true, 'a new account takes the guest over');
  assert.ok(json.token);

  const me = await call('/me', json.token);
  assert.deepEqual(me.json, { id: json.user.id, email, isGuest: false });
  const [profile] = await db.select().from(profiles).where(eq(profiles.id, mine.profileId));
  assert.equal(profile.userId, json.user.id, 'the profile moved to the account');

  // "Me" means nothing to anyone else in the household, so the email takes its place.
  assert.equal(profile.name, email);
  const [person] = await db.select().from(people).where(eq(people.id, mine.personId));
  assert.equal(person.name, email);
  const [renamedList] = await db.select().from(lists).where(eq(lists.id, listId));
  assert.equal(renamedList.name, email);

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
  const personId = left.personId;
  const listId = randomUUID();
  const setup = await call('/upload', secondGuest.token, {
    ops: [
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
  assert.deepEqual(
    new Set(await accessOf(account.user.id)),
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
  const [moved] = await db.select().from(trips).where(eq(trips.id, left.tripId));
  assert.equal(moved.householdId, home.householdId);
  const [list] = await db
    .select({ householdId: lists.householdId, ownerId: lists.ownerId })
    .from(lists)
    .where(eq(lists.id, listId));
  assert.deepEqual(list, { householdId: home.householdId, ownerId: homePerson });
});

test('an invited person signs in, joins the household as that person, and keeps their trips', async () => {
  // The household, with an account and a person who doesn't have one yet.
  const owner = await guest();
  const home = await bootstrap(owner.token, owner.userId);
  const ownerAccount = await signInByEmail(owner.token, `test-${randomUUID()}@example.com`);
  const brooke = randomUUID();
  const added = await call('/upload', ownerAccount.token, {
    ops: [
      {
        op: 'PUT',
        type: 'people',
        id: brooke,
        data: {
          name: 'Brooke',
          household_id: home.householdId,
          created_at: '2026-12-19T10:00:00Z',
        },
      },
    ],
  });
  assert.deepEqual(added.json.rejected, []);

  // Only a signed-in member of the person's household may invite, and only by a real address.
  const email = `Test-${randomUUID()}@Example.com`;
  const stranger = await guest();
  assert.equal(
    (await call('/invitations', stranger.token, { personId: brooke, email })).res.status,
    403,
  );
  const bad = await call('/invitations', ownerAccount.token, { personId: brooke, email: 'nope' });
  assert.equal(bad.res.status, 400);
  // Inviting again replaces the open invitation rather than adding a second.
  for (let i = 0; i < 2; i++) {
    const sent = await call('/invitations', ownerAccount.token, { personId: brooke, email });
    assert.deepEqual(sent.json, { ok: true });
  }
  const sent = await db.select().from(invitations).where(eq(invitations.personId, brooke));
  assert.deepEqual(sent.map((i) => i.status).sort(), ['pending', 'revoked']);

  // Brooke has been using the app as a guest on her own phone, with a trip of her own.
  const theirs = await guest();
  const before = await bootstrap(theirs.token, theirs.userId);
  const account = await signInByEmail(theirs.token, email.toLowerCase());
  assert.equal(account.created, true);

  // She is now Brooke in the household, and it is the only one she is a member of.
  const [person] = await db.select().from(people).where(eq(people.id, brooke));
  assert.equal(person.profileId, before.profileId);
  const memberships = await db
    .select({ householdId: householdMembers.householdId })
    .from(householdMembers)
    .where(eq(householdMembers.profileId, before.profileId));
  assert.deepEqual(memberships, [{ householdId: home.householdId }]);
  const [profile] = await db.select().from(profiles).where(eq(profiles.id, before.profileId));
  assert.equal(profile.name, 'Brooke', 'a profile still called "Me" takes the person\'s name');
  assert.ok(profile.onboardedAt, 'joining a set-up household skips the welcome flow');

  // Her own trip is still hers to bring across: readable, and offered for merging.
  assert.deepEqual(
    new Set(await accessOf(account.user.id)),
    new Set([home.householdId, before.householdId]),
  );
  assert.deepEqual(profile.pendingMerge, [
    { household: before.householdId, person: before.personId },
  ]);
  const [accepted] = await db
    .select({ status: invitations.status })
    .from(invitations)
    .where(and(eq(invitations.personId, brooke), eq(invitations.status, 'accepted')));
  assert.ok(accepted);

  // And the household syncs to her: the owner's trip, and both profiles.
  const rows = await syncedRows(account.token);
  const ids = new Set(rows.map((r) => r.object_id));
  assert.ok(ids.has(home.tripId), "the owner's trip reaches the invitee");
  assert.ok(ids.has(home.profileId) && ids.has(before.profileId));

  // Signing in again later accepts nothing twice.
  assert.deepEqual((await call('/me', account.token)).json.isGuest, false);
  const again = await db
    .select({ id: householdMembers.id })
    .from(householdMembers)
    .where(eq(householdMembers.profileId, before.profileId));
  assert.equal(again.length, 1);
});
