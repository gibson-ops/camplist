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
import { pool } from '../api/src/db.ts';
import { TABLES } from '../api/src/model.ts';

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
 * Every table whose rows carry `household_id`, straight from the model, plus the server-only
 * access rows. `profiles` is deliberately NOT here: a profile belongs to a user, not to a
 * household, and an orphaned one costs nothing.
 */
const SCOPED = [...TABLES.filter((t) => t.householdScoped).map((t) => t.table), 'household_access'];

async function main() {
  if (!keep.size) {
    console.error('Refusing to run without --keep. Name the households to preserve.');
    process.exitCode = 1;
    return;
  }
  const { rows: households } = await pool.query<{ id: string; name: string | null }>(
    'SELECT id, name FROM households ORDER BY created_at',
  );
  const doomed = households.filter((h) => !keep.has(h.id));
  console.log(
    `${households.length} households · keeping ${keep.size} · removing ${doomed.length}\n`,
  );

  let total = 0;
  for (const h of doomed) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const counts: string[] = [];
      for (const table of SCOPED) {
        const { rowCount } = apply
          ? await client.query(`DELETE FROM "${table}" WHERE household_id = $1`, [h.id])
          : await client.query(`SELECT 1 FROM "${table}" WHERE household_id = $1`, [h.id]);
        if (rowCount) counts.push(`${table} ${rowCount}`);
        total += rowCount ?? 0;
      }
      if (apply) await client.query('DELETE FROM households WHERE id = $1', [h.id]);
      total += 1;
      await client.query(apply ? 'COMMIT' : 'ROLLBACK');
      console.log(
        `${apply ? 'deleted' : 'would delete'}  ${h.id}  ${(h.name ?? '').padEnd(16)} ${counts.join(', ') || 'empty'}`,
      );
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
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
