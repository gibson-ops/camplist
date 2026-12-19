/**
 * Reads InstaQL-shaped queries from Postgres, for the operator scripts in `scripts/`.
 *
 * The same subset the app's `mobile/lib/dbCore.ts` answers from SQLite: equality `where` on
 * attributes or `id`, and nested links. Results come back as the app sees them: camelCase
 * attributes plus `id`, a link with `has: 'one'` as an object (or undefined), `has: 'many'` as
 * an array. That's what lets scripts feed rows straight into `mobile/lib/` logic.
 */
import type { Pool } from 'pg';
import { columnOf, linkStorage, tableOf, type AttrType } from '../../schemaDsl.ts';
import { schema } from './model.ts';

type Row = Record<string, unknown>;
export type Node = { $?: { where?: Record<string, unknown> } } & { [label: string]: unknown };

const attrsOf = (entity: string) =>
  Object.entries(schema.entities[entity as keyof typeof schema.entities].attrs).map(
    ([name, attr]) => [name, (attr as { type: AttrType }).type] as const,
  );

/** A Postgres row as the app's entity object. pg already returns Dates, booleans and parsed JSON. */
function toEntity(entity: string, row: Row): Row {
  const out: Row = { id: row.id };
  for (const [name] of attrsOf(entity)) {
    const value = row[columnOf(name)];
    if (value !== null && value !== undefined) out[name] = value;
  }
  return out;
}

const selectIn = (pool: Pool, table: string, column: string, values: unknown[]) => {
  const unique = [...new Set(values.filter((v) => v != null))];
  if (!unique.length) return Promise.resolve([] as Row[]);
  return pool
    .query(`SELECT * FROM "${table}" WHERE "${column}" = ANY($1)`, [unique])
    .then((r) => r.rows as Row[]);
};

/**
 * Converts rows to entities and fills in each requested link, recursively.
 *
 * Per link: find where it's stored (a column on either side, or a join table), fetch every
 * target for all parent rows in one query, resolve the targets' own links, then hand each
 * parent its targets.
 */
async function attach(pool: Pool, entity: string, rows: Row[], node: Node): Promise<Row[]> {
  const objects = rows.map((row) => toEntity(entity, row));
  const indexOf = new Map(rows.map((r, at) => [r.id, at]));
  for (const [label, child] of Object.entries(node)) {
    if (label === '$') continue;
    const storage = linkStorage(schema, entity, label);
    if (!storage) throw new Error(`Unknown link ${entity}.${label}`);

    // (parent index, target id) pairs, however the link is stored.
    let pairs: [number, unknown][];
    let targets: Row[];
    if (storage.kind === 'fk' && storage.own) {
      pairs = rows.map((r, at) => [at, r[storage.column]]);
      targets = await selectIn(
        pool,
        tableOf(storage.target),
        'id',
        pairs.map(([, t]) => t),
      );
    } else if (storage.kind === 'fk') {
      targets = await selectIn(pool, tableOf(storage.holder), storage.column, [...indexOf.keys()]);
      pairs = targets.map((t) => [indexOf.get(t[storage.column])!, t.id]);
    } else {
      const joins = await selectIn(pool, storage.table, storage.selfColumn, [...indexOf.keys()]);
      pairs = joins.map((j) => [indexOf.get(j[storage.selfColumn])!, j[storage.otherColumn]]);
      targets = await selectIn(
        pool,
        tableOf(storage.target),
        'id',
        pairs.map(([, t]) => t),
      );
    }

    const resolved = await attach(pool, storage.target, targets, child as Node);
    const byId = new Map(resolved.map((o) => [o.id, o]));
    for (const object of objects) object[label] = storage.many ? [] : undefined;
    for (const [at, targetId] of pairs) {
      const value = byId.get(targetId);
      if (!value) continue;
      if (storage.many) (objects[at][label] as Row[]).push(value);
      else objects[at][label] = value;
    }
  }
  return objects;
}

/** Runs an InstaQL-shaped query against Postgres. */
export async function runQuery(
  pool: Pool,
  query: Record<string, Node>,
): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {};
  for (const [entity, node] of Object.entries(query)) {
    const where = Object.entries(node.$?.where ?? {});
    const sql = where.map(([key], at) => `"${key === 'id' ? 'id' : columnOf(key)}" = $${at + 1}`);
    const { rows } = await pool.query(
      `SELECT * FROM "${tableOf(entity)}"${sql.length ? ` WHERE ${sql.join(' AND ')}` : ''}`,
      where.map(([, value]) => value),
    );
    out[entity] = await attach(pool, entity, rows, node);
  }
  return out;
}
