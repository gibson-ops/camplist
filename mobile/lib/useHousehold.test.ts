/**
 * First-launch bootstrap: the one path every brand-new client runs exactly once, and therefore the
 * one nobody notices is broken.
 *
 * Separate file from `useSession.test.ts` because that one mocks `./db` down to a stub for pure
 * predicates, and a module gets one mock per file.
 *
 * What's real and what isn't:
 * - `db` is a real Drizzle database over Node's SQLite (test/drizzleDb.ts), so every test reads
 *   back the rows the bootstrap wrote.
 * - `useLive` is NOT real. The rules under test are about timing — an answer that isn't in yet, an
 *   empty answer before the server has spoken, a result that lags the write — and those are set
 *   directly through `state.query`. The query the hook asked for is kept in `state.asked`, so a
 *   test can run it against the database and prove it reads what the bootstrap wrote.
 * - `session` reports whatever connection status a test sets.
 *
 * The mock owns its own mutable state and hands it back through `__state`, rather than closing over
 * test-file variables. `jest.mock` is hoisted above the imports, so a `const` it captured would be
 * in its temporal dead zone. Reading the state off the mocked module sidesteps that.
 */
jest.mock('./db', () => {
  const test = require('../test/drizzleDb').createTestDb();
  const state = {
    query: { isLoading: true } as unknown,
    /** The last query handed to `useLive`, or null when the hook asked to skip. */
    asked: null as unknown,
    // 'authenticated' is the only status that means the server has answered; tests that care
    // override it.
    status: 'authenticated',
  };
  let counter = 0;
  return {
    __state: state,
    __test: test,
    db: test.db,
    id: () => `id-${++counter}`,
    session: { useConnectionStatus: () => state.status },
    useLive: (query: unknown) => {
      state.asked = query;
      return query ? state.query : { isLoading: false };
    },
  };
});

import { renderHook } from '@testing-library/react-native';
import type { TestDb } from '../test/drizzleDb';
import * as t from './schema';
import { useHousehold, useWorthMoving } from './useSession';

const { __state: state, __test: test } = jest.requireMock('./db') as {
  __state: {
    query: { data?: unknown; isLoading: boolean };
    asked: { execute(): Promise<unknown> } | null;
    status: string;
  };
  __test: TestDb;
};

/** A resolved query that found no profile — a client that has never written anything. */
const fresh = () => ({ data: [], isLoading: false });

/** A resolved query that found a profile with a household — a returning client. */
const settled = () => ({
  data: [
    {
      id: 'p1',
      householdMemberships: [{ household: { id: 'h1' } }],
      personas: [],
      onboardedAt: undefined,
    },
  ],
  isLoading: false,
});

/** How many bootstraps have reached the database: one household each. */
const households = () => test.rows('households').length;

/**
 * Renders, then waits for any transaction the render started. The bootstrap fires its write from an
 * effect without returning it, so the rows only exist once it settles.
 */
async function render<T>(hook: () => T) {
  const rendered = await renderHook(hook);
  await test.settled();
  return {
    ...rendered,
    rerender: async () => {
      await rendered.rerender(undefined);
      await test.settled();
    },
  };
}

/**
 * The guard is module state, so every test needs an identity of its own or the second one to run
 * finds the first one's key already set. Using a distinct id per test is what keeps them
 * order-independent — cheaper and less invasive than exporting a reset just for the suite.
 */
let nextUser = 0;
const someone = () => `user-${++nextUser}`;

describe('useHousehold', () => {
  beforeEach(() => {
    test.clear();
    state.status = 'authenticated';
  });

  // Someone who joined by invitation is a person in the new household AND still the person in
  // the one they came from, until it's merged. "Mine" is the one in the household on screen.
  it('picks the person in the current household, not one left behind', async () => {
    state.query = {
      data: [
        {
          id: 'p1',
          householdMemberships: [{ household: { id: 'family' } }],
          personas: [
            { id: 'me-before', householdId: 'own' },
            { id: 'brooke', householdId: 'family' },
          ],
        },
      ],
      isLoading: false,
    };
    const { result } = await render(() => useHousehold(someone()));
    expect(result.current.personId).toBe('brooke');
  });

  it('waits for the query before writing anything', async () => {
    state.query = { isLoading: true };
    await render(() => useHousehold(someone()));
    expect(households()).toBe(0);
  });

  it('does nothing at all until there is a signed-in identity', async () => {
    state.query = fresh();
    await render(() => useHousehold(undefined));
    expect(households()).toBe(0);
  });

  /**
   * The whole first launch, as rows: a profile for this identity, a household, the membership that
   * joins them, and a "Me" person so items have someone to be assigned to.
   *
   * NEVER `profile_households`: the server keeps that table in step with memberships and refuses
   * the phone's writes to it, so a bootstrap that wrote it would fail its whole upload.
   */
  it('creates the household for a client that has none', async () => {
    const userId = someone();
    state.query = fresh();
    await render(() => useHousehold(userId));

    const [profile] = await test.db.select().from(t.profiles);
    const [household] = await test.db.select().from(t.households);
    expect(profile).toMatchObject({ name: 'Me', userId });
    expect(household.name).toBe('My household');
    expect(await test.db.select().from(t.householdMembers)).toEqual([
      expect.objectContaining({ role: 'owner', profileId: profile.id, householdId: household.id }),
    ]);
    expect(await test.db.select().from(t.people)).toEqual([
      expect.objectContaining({ name: 'Me', profileId: profile.id, householdId: household.id }),
    ]);
    expect(test.rows('profile_households')).toEqual([]);
  });

  /**
   * The household the bootstrap writes must be the one its own query then finds, or every launch
   * makes another. Runs the hook's real query against what it just wrote.
   */
  it('reads back the household it wrote', async () => {
    const userId = someone();
    state.query = fresh();
    const { result, rerender } = await render(() => useHousehold(userId));

    state.query = { data: await state.asked!.execute(), isLoading: false };
    await rerender();

    const [household] = await test.db.select().from(t.households);
    expect(result.current.householdId).toBe(household.id);
    expect(result.current.personId).toBe(test.rows('people')[0].id);
    expect(households()).toBe(1);
  });

  /**
   * THE ONE THAT CAUGHT THE REAL BUG, and the reason the guard is module state rather than a ref.
   *
   * `useHousehold` has nine call sites and the first screen mounts two of them at once —
   * `useStrandedRecorder` at the app root and the screen itself. Each instance had its own ref, so
   * both saw no household, both wrote, and the second collided with the profile the first had just
   * created. Every genuinely new client met that error on first launch.
   */
  it('writes once even when two components ask at the same time', async () => {
    const shared = someone();
    state.query = fresh();

    await render(() => {
      useHousehold(shared);
      useHousehold(shared);
      return null;
    });

    expect(households()).toBe(1);
  });

  it('still bootstraps a different identity', async () => {
    state.query = fresh();
    await render(() => useHousehold(someone()));

    state.query = fresh();
    await render(() => useHousehold(someone()));
    expect(households()).toBe(2);
  });

  /**
   * THE REGRESSION THIS FILE EXISTS FOR.
   *
   * The write lands before the query reflects it, so there is a window where the bootstrap has
   * already succeeded and `household` is still undefined. Releasing the guard in a `finally` meant
   * the next query update re-entered the effect inside that window, minted a second profile id and
   * collided with the profile just created. Measured on a freshly cleared browser: one error on
   * first launch, none on any reload after.
   */
  it('does not write a second time while the query catches up', async () => {
    const shared = someone();
    state.query = fresh();
    const { rerender } = await render(() => useHousehold(shared));
    expect(households()).toBe(1);

    // A new result object still reporting no household: the state that used to re-trigger.
    state.query = fresh();
    await rerender();

    expect(households()).toBe(1);
  });

  /** A failure has to stay retryable, or one dropped connection leaves an account with no home. */
  it('tries again after a failed write', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failing = jest
      .spyOn(test.db, 'transaction')
      .mockImplementationOnce(() => Promise.reject(new Error('offline')));
    const retried = someone();
    state.query = fresh();

    const { rerender } = await render(() => useHousehold(retried));
    expect(households()).toBe(0);
    expect(error).toHaveBeenCalled();

    failing.mockRestore();
    state.query = fresh();
    await rerender();

    expect(households()).toBe(1);
    error.mockRestore();
  });

  it('leaves a returning client alone', async () => {
    state.query = settled();
    const { result } = await render(() => useHousehold(someone()));
    expect(households()).toBe(0);
    expect(result.current.householdId).toBe('h1');
  });

  /**
   * THE ONE THAT EXPLAINS THE ERROR ON JARED'S PHONE.
   *
   * The local database answers first and sync reconciles after, so a cold load can report an empty
   * result before the server has spoken — indistinguishable from "no household". Writing then
   * meant a device that had had a household for weeks tried to make another one on every load.
   */
  it('does not write on a cache-only answer, before the server has spoken', async () => {
    state.status = 'connecting';
    state.query = fresh();
    await render(() => useHousehold(someone()));
    expect(households()).toBe(0);
  });

  it('writes once the connection reaches authenticated', async () => {
    const late = someone();
    state.status = 'connecting';
    state.query = fresh();
    const { rerender } = await render(() => useHousehold(late));
    expect(households()).toBe(0);

    state.status = 'authenticated';
    state.query = fresh();
    await rerender();
    expect(households()).toBe(1);
  });

  /**
   * Repairing a missing household must not rewrite the person doing the repairing.
   *
   * A profile that exists gets a household, a membership and a person, and is itself left alone:
   * writing it again would rename somebody who had set their real name back to "Me".
   */
  it('leaves an existing profile untouched while giving it a household', async () => {
    const existing = { id: 'p-existing', name: 'Jared', userId: 'u-x', createdAt: new Date() };
    await test.db.insert(t.profiles).values(existing);
    state.query = {
      data: [{ ...existing, householdMemberships: [], personas: [] }],
      isLoading: false,
    };

    await render(() => useHousehold(someone()));

    expect(await test.db.select().from(t.profiles)).toEqual([
      expect.objectContaining({ id: 'p-existing', name: 'Jared' }),
    ]);
    expect(households()).toBe(1);
    expect(await test.db.select().from(t.householdMembers)).toEqual([
      expect.objectContaining({ profileId: 'p-existing' }),
    ]);
  });
});

/**
 * The guard on offering to move guest data, which had been offered for ANY guest household.
 *
 * Every cold launch mints a guest, so on a device where signing in was the only intention there is
 * still an empty guest household to hand over. Recording it gave Jared a home screen row offering to
 * rescue what he made before signing in, leading to a screen saying there was nothing to move.
 */
describe('useWorthMoving', () => {
  const guest = { household: 'h-guest', person: 'p-guest' };

  it('keeps a handoff whose household has trips', async () => {
    state.query = { data: [{ id: 't1' }], isLoading: false };
    const { result } = await render(() => useWorthMoving(guest));
    expect(result.current).toEqual(guest);
  });

  it('drops a handoff whose household is empty', async () => {
    state.query = { data: [], isLoading: false };
    const { result } = await render(() => useWorthMoving(guest));
    expect(result.current).toBeUndefined();
  });

  /** Skipping the offer beats recording a phantom one that then has to be cleaned up. */
  it('drops it while the query is still out', async () => {
    state.query = { isLoading: true };
    const { result } = await render(() => useWorthMoving(guest));
    expect(result.current).toBeUndefined();
  });

  it('has nothing to say when this was never a guest', async () => {
    state.query = { data: [{ id: 't1' }], isLoading: false };
    const { result } = await render(() => useWorthMoving(undefined));
    expect(result.current).toBeUndefined();
  });

  /** Somebody else's trips are not the guest's: the question is about one household only. */
  it('asks only about the guest household', async () => {
    test.clear();
    const trip = (id: string, householdId: string) => ({
      id,
      name: id,
      status: 'planning',
      isTemplate: false,
      householdId,
      createdAt: new Date(),
    });
    await test.db.insert(t.trips).values([trip('t-mine', 'h-signed-in')]);
    await render(() => useWorthMoving(guest));
    expect(await state.asked!.execute()).toEqual([]);

    await test.db.insert(t.trips).values([trip('t-guest', 'h-guest')]);
    expect(await state.asked!.execute()).toEqual([{ id: 't-guest' }]);
  });
});
