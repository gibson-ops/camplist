/**
 * The stored shape of every table, read from the shared model in `schema.ts`.
 *
 * The DDL, the sync streams and the upload endpoint's whitelist all come from here, so a new
 * attribute in `schema.ts` reaches Postgres, the phones and the write path without a second edit.
 */
import schemaModule from '../../schema.ts';
import { columnsOf, joinTables, tableEntities, tableOf, type AttrType } from '../../schemaDsl.ts';

/**
 * The repo root has no `"type": "module"`, so Node loads schema.ts as CommonJS and its default
 * export arrives one level down. Bundlers (Metro) and TypeScript don't see the difference.
 */
export const schema = (schemaModule as { default?: typeof schemaModule }).default ?? schemaModule;

export type Column = { column: string; type: AttrType };

export type Table = {
  table: string;
  /** Every column except `id`. */
  columns: Column[];
  /** True when rows carry `household_id`, which is what scopes them. */
  householdScoped: boolean;
  /** Join tables hold one many-to-many link: `from_id`, `to_id`, `household_id`. */
  join: boolean;
};

const entityTables: Table[] = tableEntities(schema).map((entity) => {
  const columns = columnsOf(schema, entity);
  return {
    table: tableOf(entity),
    columns,
    householdScoped: columns.some((c) => c.column === 'household_id'),
    join: false,
  };
});

const linkTables: Table[] = joinTables(schema).map(({ table }) => ({
  table,
  columns: [
    { column: 'from_id', type: 'string' },
    { column: 'to_id', type: 'string' },
    { column: 'household_id', type: 'string' },
  ],
  householdScoped: true,
  join: true,
}));

/** Every app table, entities first. Better Auth's tables and `household_access` are not here. */
export const TABLES: Table[] = [...entityTables, ...linkTables];

export const TABLE_BY_NAME = new Map(TABLES.map((t) => [t.table, t]));
