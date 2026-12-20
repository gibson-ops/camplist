import { asc, eq } from 'drizzle-orm';
import { db } from './db';
import * as t from './schema';

/**
 * The reads several screens share, built once so they can't drift apart.
 *
 * Each returns a Drizzle query for `useLive`. Build them inline in a render: `useLive` keys on
 * the compiled SQL, so a fresh object every render costs nothing.
 */

/**
 * Every trip in a household, with what the screens and the suggestion engine read off it:
 * - `attendees`: the people going, flattened from the trip_attendees join rows.
 * - `lists`, each with its `owner`, `items` and `tasks`; each item with its kit `children` and
 *   `group`.
 *
 * `children` always comes along, because deleting a trip without them would strand every
 * kit's contents.
 *
 * @param where which trips: a household's, or one trip by id
 */
export function tripsQuery(where: { householdId: string } | { id: string }) {
  const query = db.query.trips.findMany({
    where: 'id' in where ? eq(t.trips.id, where.id) : eq(t.trips.householdId, where.householdId),
    orderBy: asc(t.trips.createdAt),
    with: {
      attendeeLinks: { with: { person: true } },
      lists: {
        orderBy: asc(t.lists.createdAt),
        with: {
          owner: true,
          items: {
            orderBy: asc(t.items.createdAt),
            with: { children: { orderBy: asc(t.items.createdAt) }, group: true },
          },
          tasks: { orderBy: asc(t.tasks.createdAt) },
        },
      },
    },
  });
  return mapped(query, (trips) =>
    trips.map(({ attendeeLinks, ...trip }) => ({
      ...trip,
      attendees: attendeeLinks.flatMap((link) => (link.person ? [link.person] : [])),
    })),
  );
}

/** A trip as `tripsQuery` returns it. */
export type TripWithLists = Awaited<ReturnType<ReturnType<typeof tripsQuery>['execute']>>[number];

/** A household's people, oldest first, so "Me" (made at bootstrap) leads. */
export function peopleQuery(householdId: string) {
  return db.query.people.findMany({
    where: eq(t.people.householdId, householdId),
    orderBy: asc(t.people.createdAt),
  });
}

/**
 * Every reflection in a household, with the trip and item each one is about.
 *
 * Household-wide on purpose: a note is scoped by the SHAPE of the trip it came from, and the
 * matcher decides which trips that covers.
 */
export function reflectionsQuery(householdId: string) {
  return db.query.reflections.findMany({
    where: eq(t.reflections.householdId, householdId),
    with: { trip: true, item: true },
  });
}

/**
 * A query whose rows are reshaped after they're read. Keeps `toSQL`, so `useLive` still keys and
 * subscribes on the underlying SQL.
 */
function mapped<T, U>(
  query: { toSQL(): { sql: string; params: unknown[] }; execute(): Promise<T> },
  map: (rows: T) => U,
) {
  return { toSQL: () => query.toSQL(), execute: () => query.execute().then(map) };
}
