/**
 * Replays the learning loop against real household data, from a terminal.
 *
 * WHY THIS EXISTS SEPARATELY FROM THE `/loop` SCREEN. The screen answers "how is it doing?" for
 * whoever is holding the phone. This answers "did that change help?", which needs the same numbers
 * before and after an edit — and reading them off a screenshot is not a measurement, it is a vibe.
 * `lib/loopMetrics.ts` is the shared brain; both are thin readers of it.
 *
 * Agent-facing on purpose: `--json`, real exit codes, no prompts, nothing interactive.
 *
 * Usage:
 *   npm run loop -- --list
 *   npm run loop -- --household <id>
 *   npm run loop -- --household <id> --json
 *
 * Reads Postgres at DATABASE_URL (default: the local docker compose database).
 *
 * Exit codes: 0 fine · 1 bad usage or a database error · 2 nothing matched
 */
import { pool } from '../api/src/db.ts';
import { runQuery } from '../api/src/query.ts';
import { replayAll, totals } from '../mobile/lib/loopMetrics';

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : (argv[at + 1] ?? '');
};
const has = (name: string) => argv.includes(`--${name}`);

/**
 * Everything a replay needs, and nothing else.
 *
 * `children` comes along because a kit's contents are what the check reasons live on; `owner`
 * because a personal list is what makes an item somebody's own, which the matcher reads.
 */
const TRIP_SHAPE = {
  attendees: {},
  lists: { owner: {}, items: { group: {}, children: {} } },
} as const;

async function listHouseholds() {
  const { households } = await runQuery(pool, { households: { trips: {}, people: {} } });

  const rows = (households ?? [])
    .map((h: { id?: unknown; name?: unknown; trips?: unknown; people?: unknown }) => ({
      id: String(h.id),
      name: String(h.name ?? '(unnamed)'),
      trips: (h.trips as unknown[]).length,
      people: (h.people as unknown[]).length,
    }))
    .filter((h) => h.trips > 0)
    .sort((a, b) => b.trips - a.trips);

  if (has('json')) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }

  for (const h of rows) {
    console.log(`${String(h.trips).padStart(3)} trips  ${h.id}  ${h.name}`);
  }
}

async function replayHousehold(householdId: string) {
  const { trips, reflections } = await runQuery(pool, {
    trips: { $: { where: { householdId } }, ...TRIP_SHAPE },
    reflections: { $: { where: { householdId } }, trip: {}, item: {} },
  });

  if (!trips?.length) {
    console.error(`No trips for household ${householdId}.`);
    process.exitCode = 2;
    return;
  }

  const replays = replayAll({
    trips: trips as never,
    reflections: reflections as never,
  });
  const all = totals(replays);

  if (has('json')) {
    console.log(JSON.stringify({ householdId, totals: all, trips: replays }, null, 2));
    return;
  }

  const pct = (n: number | null) =>
    n === null ? '  — ' : `${String(Math.round(n * 100)).padStart(3)}%`;

  console.log(`\nACROSS ${all.trips} TRIPS`);
  console.log(`  had to think of yourself   ${all.missed}`);
  console.log(`  it named for you           ${all.taken}  (${pct(all.coverage).trim()})`);
  console.log(`  offered, never taken       ${all.ignored}`);

  // Oldest first here, unlike the screen: read down the page and you are reading the loop
  // learning, which is the question a terminal is usually being asked.
  for (const r of [...replays].reverse()) {
    console.log(`\n${r.name}`);
    console.log(
      `  named ${r.taken.length}/${r.taken.length + r.missed.length} (${pct(r.coverage).trim()})` +
        `   ignored ${r.ignored.length}` +
        (r.kits.length ? `   kits ${r.kits.length}` : '') +
        (r.oneOffs.length ? `   one-offs ${r.oneOffs.length}` : ''),
    );
    if (r.missed.length) console.log(`  missed: ${r.missed.join(' · ')}`);
    if (r.regrets.length) console.log(`  wished for after: ${r.regrets.join(' · ')}`);
  }
  console.log();
}

// Wrapped rather than top-level await: this file is transformed to CJS, which has none.
async function main() {
  const household = flag('household');

  if (has('list') || !household) {
    if (!household && !has('list')) console.error('Pick one with --household <id>. Households:\n');
    await listHouseholds();
    process.exitCode = has('list') ? 0 : 1;
    return;
  }

  await replayHousehold(household);
}

main()
  .catch((err) => {
    console.error(String(err?.message ?? err));
    process.exitCode = 1;
  })
  .finally(() => pool.end());
