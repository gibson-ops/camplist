# Camp List — mobile

Expo / React Native app. `DESIGN.md` and `PRODUCT.md` at the repo root are the design contract;
`schema.ts` is the data contract; `ROADMAP.md` is where the work is up to and what's
next. **Read ROADMAP.md first** — it says which of two tracks a piece of work belongs to, and
several things that look like next steps are deliberately parked behind others.

## Before you say it works

```bash
npm run check     # from the repo root: formatting + typecheck + tests
```

Run it after every change. A screen that renders is not evidence that the rules underneath it
still hold — the kit gate, the packing state cycle, and the collapse-override rules are all
invisible from a screenshot.

`npm run format` fixes anything the formatting gate complains about. Config is `.prettierrc` at
the repo root: single quotes, 100 columns.

**Two tables are marked `// prettier-ignore`, and both should stay that way** — the type scale in
`design/tokens.ts` and `ITEMS_BY_TAG` in `lib/itemSeeds.ts`. Prettier gives every object in an
array its own line, which is right for code and wrong for a hand-aligned lookup table: a type
scale is only reviewable by reading DOWN the columns, and a seed table you can't take in at a
glance stops being one people add to. Reach for `// prettier-ignore` when a literal is DATA laid
out for comparison, and never to preserve a formatting preference in ordinary code.

For anything that changes what the user sees, also drive it on a device. See
`docs/setup.md` for the emulator and `agent-device` loop.

## Testing notes

- `jest-expo/android` preset. Suites live next to what they test (`lib/trips.test.ts`).
- `test/render.tsx` wraps components in the providers a real screen has. **Read the comment at
  the top of that file before writing a component test** — RNTL v14 made both `render` and
  `fireEvent` async, and a missing `await` on `fireEvent` silently breaks every _later_ test in
  the file rather than the one you wrote.
- Test the rules, not the implementation. The suites worth having are the ones that fail when
  someone "simplifies" a rule away: only consumables gate a kit, kit contents link to their
  parent and never to a list, a collapse override is deleted rather than pinned when it returns
  to the default.
- `lib/db` is mocked in `lib/trips.test.ts` — it opens a real database and sync connection at
  import. The logic lives in `lib/dbCore.ts`, which is tested against real SQLite instead
  (`lib/dbCore.test.ts`); extend that suite when you change how queries or writes map to tables.

## Layering

- Data goes through `db` from `lib/db.ts` and nothing else. It keeps InstantDB's API
  (`db.useQuery`, `db.transact`, `db.tx`, `db.auth`) over PowerSync: SQLite on the device,
  Postgres on the server, a Hono API for auth and uploads (`api/`). Never import
  `@powersync/*` or open SQLite anywhere else; `lib/dbCore.ts` is where the mapping lives.
- Queries support what the screens use: equality `where` on attributes, `id`, or an owned
  link's id (`'$user.id'`), and nested links. Anything else throws, loudly, rather than
  returning a wrong answer — add it to `dbCore` with a test before a screen relies on it.
- Screens import from `design/`, never from a screen-local StyleSheet that invents its own
  colors or sizes.
- Shared components live in `components/`, NOT under `app/` — expo-router turns every file in
  `app/` into a route.
