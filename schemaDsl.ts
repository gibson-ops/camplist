/**
 * The tiny schema language `schema.ts` is written in.
 *
 * It keeps the shape InstantDB's `i.*` builder had, so the schema file and its documentation
 * carried over unchanged when Camp List moved to Postgres + PowerSync. Everything that stores or
 * queries data reads the model from here: the Postgres DDL (`api/src/ddl.ts`), the PowerSync
 * client schema and query resolver (`mobile/lib/db.ts`), the sync streams, and the write API's
 * permission checks.
 *
 * Storage conventions, applied everywhere by `tableOf` / `columnOf` / `linkStorage`:
 * - Tables and columns are the snake_case of the entity and attribute names.
 * - A link whose forward side is `has: 'one'` is a `<label>_id` column on the forward entity
 *   (`household` → `household_id`, which is also the denormalized `householdId` attribute).
 * - A link whose forward side is `has: 'many'` is a join table named after the link, with
 *   `from_id`, `to_id` and `household_id`. Its row id is `<from_id>:<to_id>`, so linking twice
 *   is idempotent.
 */

export type AttrType = 'string' | 'number' | 'boolean' | 'date' | 'json';

type TsOf<T extends AttrType> = T extends 'string'
  ? string
  : T extends 'number'
    ? number
    : T extends 'boolean'
      ? boolean
      : T extends 'date'
        ? Date
        : any;

/** One attribute. `Optional` is tracked in the type so query results type optional fields. */
export class Attr<T extends AttrType = AttrType, Optional extends boolean = false> {
  constructor(
    readonly type: T,
    readonly isOptional = false as Optional,
  ) {}
  optional(): Attr<T, true> {
    return new Attr(this.type, true);
  }
  /** Indexing and uniqueness were Instant hints; Postgres gets its indexes from the DDL. */
  indexed(): this {
    return this;
  }
  unique(): this {
    return this;
  }
}

/** The TypeScript type an attribute's stored value comes back as. */
export type ValueOf<A> =
  A extends Attr<infer T, infer Optional>
    ? Optional extends true
      ? TsOf<T> | undefined
      : TsOf<T>
    : never;

export type EntityDef<A extends Record<string, Attr<any, any>> = Record<string, Attr<any, any>>> = {
  attrs: A;
};

export type LinkSide = { on: string; has: 'one' | 'many'; label: string };
export type LinkDef = { forward: LinkSide; reverse: LinkSide };

export type SchemaDef<
  E extends Record<string, EntityDef> = Record<string, EntityDef>,
  L extends Record<string, LinkDef> = Record<string, LinkDef>,
> = { entities: E; links: L };

export const i = {
  string: () => new Attr('string'),
  number: () => new Attr('number'),
  boolean: () => new Attr('boolean'),
  date: () => new Attr('date'),
  json: () => new Attr('json'),
  entity: <A extends Record<string, Attr<any, any>>>(attrs: A): EntityDef<A> => ({ attrs }),
  schema: <const E extends Record<string, EntityDef>, const L extends Record<string, LinkDef>>(
    def: SchemaDef<E, L>,
  ) => def,
};

/** `householdMembers` → `household_members`. */
export const snake = (name: string) =>
  name.replace(/^\$/, '').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export const tableOf = (entityOrLink: string) => snake(entityOrLink);
export const columnOf = (attr: string) => snake(attr);

/** Where a link is stored, seen from one entity. */
export type LinkStorage =
  | {
      kind: 'fk';
      /** The entity holding the column. */
      holder: string;
      column: string;
      /** The entity the column points at. */
      target: string;
      /** True when `entity` is the holder (it reads its own column). */
      own: boolean;
      many: boolean;
    }
  | {
      kind: 'join';
      table: string;
      /** Column holding `entity`'s id, and the one holding the other side's. */
      selfColumn: 'from_id' | 'to_id';
      otherColumn: 'from_id' | 'to_id';
      target: string;
      many: boolean;
      link: string;
    };

/**
 * How `entity.label` is stored, or undefined when the entity has no such link.
 *
 * @param schema the schema to look in
 * @param entity entity name, e.g. `items`
 * @param label link label as seen from that entity, e.g. `list` or `children`
 */
export function linkStorage(
  schema: SchemaDef,
  entity: string,
  label: string,
): LinkStorage | undefined {
  for (const [name, link] of Object.entries(schema.links)) {
    const isForward = link.forward.on === entity && link.forward.label === label;
    const isReverse = link.reverse.on === entity && link.reverse.label === label;
    if (!isForward && !isReverse) continue;
    const self = isForward ? link.forward : link.reverse;
    const other = isForward ? link.reverse : link.forward;
    if (link.forward.has === 'one') {
      return {
        kind: 'fk',
        holder: link.forward.on,
        column: `${snake(link.forward.label)}_id`,
        target: other.on,
        own: isForward,
        many: self.has === 'many',
      };
    }
    return {
      kind: 'join',
      table: tableOf(name),
      selfColumn: isForward ? 'from_id' : 'to_id',
      otherColumn: isForward ? 'to_id' : 'from_id',
      target: other.on,
      many: self.has === 'many',
      link: name,
    };
  }
  return undefined;
}

/** Entities that are tables. `$users` and `$files` were Instant built-ins and are not. */
export function tableEntities(schema: SchemaDef): string[] {
  return Object.keys(schema.entities).filter((name) => !name.startsWith('$'));
}

/** Every stored column of an entity's table except `id`: attributes, then link columns. */
export function columnsOf(schema: SchemaDef, entity: string): { column: string; type: AttrType }[] {
  const attrs = Object.entries(schema.entities[entity].attrs).map(([name, attr]) => ({
    column: columnOf(name),
    type: attr.type,
  }));
  const seen = new Set(attrs.map((a) => a.column));
  for (const link of Object.values(schema.links)) {
    if (link.forward.has !== 'one' || link.forward.on !== entity) continue;
    const column = `${snake(link.forward.label)}_id`;
    if (!seen.has(column)) attrs.push({ column, type: 'string' });
    seen.add(column);
  }
  return attrs;
}

/** Join tables, one per many-to-many link. */
export function joinTables(
  schema: SchemaDef,
): { table: string; link: string; from: string; to: string }[] {
  return Object.entries(schema.links)
    .filter(([, link]) => link.forward.has === 'many')
    .map(([name, link]) => ({
      table: tableOf(name),
      link: name,
      from: link.forward.on,
      to: link.reverse.on,
    }));
}
