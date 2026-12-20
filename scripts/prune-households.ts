/**
 * Deletes households and everything scoped to them. DRY RUN unless `--apply`.
 *
 * Browser-driven testing leaves a household behind every time the app is opened as a fresh guest,
 * and the bootstrap race that used to double-create them left more. They are indistinguishable
 * from real ones in the app, and they are noise in `scripts/loop.ts` — which is the actual reason
 * to care, since a replay is only as honest as the household it reads.
 *
 * KEEPS ARE NAMED, NOT INFERRED. There is no heuristic here for "looks like test data", on purpose:
 * the cost of guessing wrong is somebody's real trip, and a name like "Weekend at the lake" is
 * exactly as plausible real as it is fixture. The caller says what to keep and everything else goes.
 *
 * Usage:
 *   npm run prune -- --keep <id>,<id>            # dry run, prints what would go
 *   npm run prune -- --keep <id>,<id> --apply
 *
 * Reads Postgres at DATABASE_URL (default: the local docker compose database).
 *
 * Exit codes: 0 fine · 1 bad usage or a database error
 */
import { count, db, eq, getTableName, pool } from '../api/src/db.ts';
import * as t from '../api/src/schema.ts';

const argv = process.argv.slice(2);
const at = argv.indexOf('--keep');
const keep = new Set(
  at === -1
    ? []
    : (argv[at + 1] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
);
const apply = argv.includes('--apply');

/**
 * Every table whose rows carry `household_id`, plus the server-only access rows. `profiles` is
 * deliberately NOT here: a profile belongs to a user, not to a household, and an orphaned one
 * costs nothing.
 */
const SCOPED = [
  t.householdMembers,
  t.profileHouseholds,
  t.people,
  t.invitations,
  t.trips,
  t.lists,
  t.items,
  t.itemGroups,
  t.groupItems,
  t.reflections,
  t.reminders,
  t.tripAttendees,
  t.itemAssignees,
  t.householdAccess,
  // One table's type for all of them: each has the `householdId` column, which is all this uses.
] as unknown as (typeof t.people)[];

async function main() {
  if (!keep.size) {
    console.error('Refusing to run without --keep. Name the households to preserve.');
    process.exitCode = 1;
    return;
  }
  const all = await db
    .select({ id: t.households.id, name: t.households.name })
    .from(t.households)
    .orderBy(t.households.createdAt);
  const doomed = all.filter((h) => !keep.has(h.id));
  console.log(`${all.length} households · keeping ${keep.size} · removing ${doomed.length}\n`);

  let total = 0;
  for (const h of doomed) {
    const counts: string[] = [];
    await db.transaction(async (tx) => {
      for (const table of SCOPED) {
        const where = eq(table.householdId, h.id);
        const rows = apply
          ? (await tx.delete(table).where(where).returning()).length
          : (await tx.select({ n: count() }).from(table).where(where))[0].n;
        if (rows) counts.push(`${getTableName(table)} ${rows}`);
        total += rows;
      }
      if (apply) await tx.delete(t.households).where(eq(t.households.id, h.id));
      total += 1;
    });
    console.log(
      `${apply ? 'deleted' : 'would delete'}  ${h.id}  ${(h.name ?? '').padEnd(16)} ${counts.join(', ') || 'empty'}`,
    );
  }

  console.log(
    `\n${apply ? 'deleted' : 'would delete'} ${total} rows across ${doomed.length} households.`,
  );
  if (!apply) console.log('Dry run. Re-run with --apply to do it.');
}

main()
  .catch((err) => {
    console.error(String(err?.message ?? err));
    process.exitCode = 1;
  })
  .finally(() => pool.end());
