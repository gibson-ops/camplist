import type { Stage } from './schema';
import { dedupeTags, slugify } from './tripMeta';

/**
 * What to pack, derived from what the trip says about itself.
 *
 * KEYED ON THE TAGS, not on the trip type. "Fishing" means a rod; "Cold nights" means a warmer
 * bag; "Flying" means a liquids bag and nothing with fuel in it. That is the whole reason the
 * metadata exists, and keying items off it makes the payoff immediate: every chip picked on the
 * details screen turns into gear on the list, which explains the form better than any copy
 * under its heading could.
 *
 * SEEDS, NOT A LIST. Same contract as lib/seeds.ts one level down — these exist to make the
 * first trip useful before there's any history to learn from, and history should outrank them
 * the moment it exists. Nothing here is auto-added: a bloated list stops being read, and a list
 * that stops being read is how things get forgotten.
 */

export type ItemSeed = {
  name: string;
  /**
   * 'one' = a single one covers everybody (tent, stove). 'each' = everyone brings their own
   * (toothbrush, boots). Maps straight onto `items.sharing`, so an "each" suggestion is ONE row
   * on the shared list rather than N rows across personal ones.
   */
  sharing?: 'one' | 'each';
  /** Runs out and wants checking before the trip — see the kit gate. */
  consumable?: boolean;
  /**
   * Who packed it on past trips like this one, by person id. Absent when nobody's history says
   * (a seed from the table, a wished-for thing). See `planSuggestions` for what it decides.
   */
  owners?: string[];
  /**
   * Who an `each` item is for, by stage; absent means everyone. A toddler's list wants a
   * toothbrush and a car seat, not a phone charger or a fishing license.
   */
  for?: Stage[];
};

const GROWN: Stage[] = ['adult', 'teen'];

/** True of any trip, however it's described. The floor, not a category. */
const ALWAYS: ItemSeed[] = [
  { name: 'Phone charger', sharing: 'each', for: GROWN },
  { name: 'Toothbrush', sharing: 'each' },
  { name: 'Medications', sharing: 'each' },
  { name: 'Sunglasses', sharing: 'each' },
  { name: 'Water bottle', sharing: 'each' },
  { name: 'Favorite toy', sharing: 'each', for: ['kid'] },
];

/**
 * Gear that follows from one tag, on any axis — lodging, travel, activity or condition.
 *
 * Keys are slugs so they match however the household spells the tag. Adding to this list is the
 * cheapest way to make the app smarter and is meant to happen constantly; it is a starting
 * point, never a claim to be complete.
 *
 * ONE TAG PER LINE, and left that way on purpose. Prettier gives every object in an array its own
 * line, which is right for code and wrong for a lookup table: it would turn fifty-odd entries
 * into three hundred lines and you could no longer see what a tag implies without scrolling. The
 * point of this file is that adding to it is trivial and reading it is a glance.
 */
// prettier-ignore
const ITEMS_BY_TAG: Record<string, ItemSeed[]> = {
  // --- what kind of trip it is ---
  // The type had NO entries until a replay measured what that costs: a trip described only as
  // "Camping · Driving" was offered eight things for a fifty-five item list — three from driving
  // and the five-item baseline. Gear does mostly follow from where you sleep and what you do, but
  // the stepper offers "Skip the rest" immediately after this question, so the fast path through
  // trip creation was also the one that produced almost nothing. Overlap with the lodging and
  // activity tags below is deliberate: a seed named by two tags scores two hits and sorts above
  // one named once, so a camping trip in a tent ranks the sleeping bag higher than either tag
  // would alone.
  camping: [
    { name: 'Sleeping bag', sharing: 'each' },
    { name: 'Sleeping pad', sharing: 'each' },
    { name: 'Headlamp', sharing: 'each' },
    { name: 'Camp chairs' },
    { name: 'Cooler' },
    { name: 'Camp stove' },
    { name: 'Water jugs' },
    { name: 'Matches', consumable: true },
    { name: 'Trash bags', consumable: true },
    { name: 'First aid kit' },
  ],
  // Deliberately thin. A vacation implies leisure and little else — its real job is steering which
  // lodging and activities get offered first, and inventing gear for it would be noise on every
  // trip that picked it.
  vacation: [{ name: 'Day bag' }, { name: 'Snacks', consumable: true }],
  'visiting-people': [{ name: 'Host gift' }, { name: 'Pajamas', sharing: 'each' }],
  work: [{ name: 'Laptop' }, { name: 'Laptop charger' }, { name: 'Notebook' }],
  // One honest item beats three invented ones; `ceremony` and `formal-dress` carry the rest.
  event: [{ name: 'Tickets' }],

  // --- where you sleep ---
  tent: [
    { name: 'Tent' },
    { name: 'Tent stakes' },
    { name: 'Sleeping bag', sharing: 'each' },
    { name: 'Sleeping pad', sharing: 'each' },
    { name: 'Headlamp', sharing: 'each' },
  ],
  backpacking: [
    { name: 'Backpack', sharing: 'each' },
    { name: 'Water filter' },
    { name: 'Trekking poles', sharing: 'each', for: GROWN },
    { name: 'Dehydrated meals', consumable: true },
  ],
  dispersed: [{ name: 'Water jugs' }, { name: 'Shovel' }, { name: 'Trash bags', consumable: true }],
  'rv-or-trailer': [{ name: 'Sewer hose' }, { name: 'Leveling blocks' }, { name: 'Surge protector' }],
  cabin: [{ name: 'Sheets or sleeping bag', sharing: 'each' }, { name: 'Towel', sharing: 'each' }],
  hotel: [{ name: 'Swimsuit', sharing: 'each' }],
  rental: [{ name: 'Towel', sharing: 'each' }, { name: 'Dish soap', consumable: true }],
  'with-family-or-friends': [{ name: 'Host gift' }, { name: 'Air mattress' }],
  hostel: [{ name: 'Padlock', sharing: 'each', for: GROWN }, { name: 'Flip flops', sharing: 'each' }],

  // --- getting there ---
  driving: [{ name: 'Phone mount' }, { name: 'Snacks', consumable: true }, { name: 'Jumper cables' }, { name: 'Car seat', sharing: 'each', for: ['kid'] }],
  flying: [
    { name: 'ID or passport', sharing: 'each', for: GROWN },
    { name: 'Liquids bag', sharing: 'each', for: GROWN },
    { name: 'Neck pillow', sharing: 'each' },
  ],

  // --- what you'll be doing ---
  hiking: [{ name: 'Hiking boots', sharing: 'each' }, { name: 'Day pack' }, { name: 'Trail snacks', consumable: true }],
  fishing: [{ name: 'Rod and reel', sharing: 'each' }, { name: 'Tackle box' }, { name: 'Fishing license', sharing: 'each', for: GROWN }],
  paddling: [{ name: 'Life jackets' }, { name: 'Dry bag' }, { name: 'Paddles' }],
  swimming: [{ name: 'Swimsuit', sharing: 'each' }, { name: 'Towel', sharing: 'each' }],
  beach: [{ name: 'Beach towel', sharing: 'each' }, { name: 'Umbrella' }, { name: 'Sand toys' }],
  biking: [{ name: 'Bikes' }, { name: 'Helmets', sharing: 'each' }, { name: 'Bike pump' }],
  climbing: [{ name: 'Harness', sharing: 'each' }, { name: 'Climbing shoes', sharing: 'each' }, { name: 'Chalk' }],
  skiing: [{ name: 'Skis' }, { name: 'Goggles', sharing: 'each' }, { name: 'Ski pass', sharing: 'each' }],
  snowboarding: [{ name: 'Board' }, { name: 'Goggles', sharing: 'each' }],
  'real-cooking': [{ name: 'Camp stove' }, { name: 'Fuel', consumable: true }, { name: 'Cast iron' }, { name: 'Cooler' }],
  stargazing: [{ name: 'Star chart' }, { name: 'Red headlamp' }, { name: 'Camp chairs' }],
  photography: [{ name: 'Camera' }, { name: 'Spare batteries', consumable: true }],
  running: [{ name: 'Running shoes', sharing: 'each' }, { name: 'Running clothes', sharing: 'each' }],
  yoga: [{ name: 'Yoga mat', sharing: 'each' }],
  'working-remotely': [{ name: 'Laptop' }, { name: 'Laptop charger' }, { name: 'Headphones', sharing: 'each' }],
  'keeping-kids-busy': [{ name: 'Coloring books' }, { name: 'Card games' }, { name: 'Bubbles' }],
  'board-games': [{ name: 'Board games' }],
  'working-out': [{ name: 'Running shoes', sharing: 'each' }, { name: 'Gym clothes', sharing: 'each' }],
  presenting: [{ name: 'Laptop' }, { name: 'Adapters' }, { name: 'Notes' }],
  conference: [{ name: 'Business cards' }, { name: 'Lanyard' }],
  ceremony: [{ name: 'Outfit', sharing: 'each' }, { name: 'Dress shoes', sharing: 'each' }],
  'eating-out': [{ name: 'Nice outfit', sharing: 'each' }],
  ohv: [{ name: 'Helmets', sharing: 'each' }, { name: 'Goggles', sharing: 'each' }, { name: 'Spare fuel', consumable: true }],
  hunting: [{ name: 'Hunting license', sharing: 'each', for: GROWN }, { name: 'Blaze orange', sharing: 'each' }],
  rockhounding: [{ name: 'Rock hammer' }, { name: 'Buckets' }, { name: 'Field guide' }],

  // --- what you're up against ---
  'cold-nights': [{ name: 'Beanie', sharing: 'each' }, { name: 'Warm layer', sharing: 'each' }, { name: 'Extra blanket' }],
  'hot-days': [{ name: 'Sun hat', sharing: 'each' }, { name: 'Electrolytes', consumable: true }],
  'sun-exposure': [{ name: 'Sunscreen', consumable: true }, { name: 'Lip balm', consumable: true }],
  'rain-likely': [{ name: 'Rain jacket', sharing: 'each' }, { name: 'Tarp' }],
  snow: [{ name: 'Snow boots', sharing: 'each' }, { name: 'Gloves', sharing: 'each' }, { name: 'Chains' }],
  buggy: [{ name: 'Bug spray', consumable: true }, { name: 'After-bite' }],
  'bear-country': [{ name: 'Bear spray' }, { name: 'Bear canister' }],
  'no-hookups': [{ name: 'Power bank' }, { name: 'Extra water' }],
  'no-water-source': [{ name: 'Extra water' }, { name: 'Water filter' }],
  'no-cell-service': [{ name: 'Downloaded maps' }, { name: 'Paper map' }, { name: 'Satellite messenger' }],
  'no-power': [{ name: 'Power bank' }, { name: 'Solar panel' }],
  'fire-ban': [{ name: 'Camp stove' }, { name: 'Lantern' }],
  'no-laundry': [{ name: 'Extra socks', sharing: 'each' }, { name: 'Laundry bag' }],
  'formal-dress': [{ name: 'Suit or dress', sharing: 'each' }, { name: 'Dress shoes', sharing: 'each' }],
  'long-flight': [{ name: 'Headphones', sharing: 'each' }, { name: 'Snacks', consumable: true }],
  'high-altitude': [{ name: 'Extra water' }, { name: 'Lip balm', consumable: true }],
  'lots-of-walking': [{ name: 'Comfortable shoes', sharing: 'each' }, { name: 'Blister bandages' }],
  'shared-bathroom': [{ name: 'Shower shoes', sharing: 'each' }, { name: 'Toiletry bag', sharing: 'each' }],
  'traveling-with-a-dog': [{ name: 'Dog food', consumable: true }, { name: 'Leash' }, { name: 'Water bowl' }],
  'traveling-with-a-baby': [{ name: 'Diapers', consumable: true }, { name: 'Wipes', consumable: true }, { name: 'Carrier' }],
};

/** Everything the suggester reads. Tags from every axis, flattened — none of them rank higher. */
export type ItemContext = {
  tags: string[];
  /** The stages of the people it's for; a seed meant for none of them is left out. */
  stages?: Stage[];
  /** Item names already on the trip. Suggesting something you've written down is noise. */
  onList: string[];
  /** Names turned down. See `dismissedNames` for how a dismissal earns its way here. */
  dismissed: string[];
  /**
   * Narrow to one kind of thing, which is how a sheet knows what to offer.
   *
   * Opening "Add item" under a PERSON'S list is a statement that whatever comes next is theirs,
   * so only `each` things belong — one cooler does not go on Brooke's list. Under the shared
   * list there's no narrowing, because both kinds live there.
   */
  sharing?: 'one' | 'each';
};

/**
 * How many suggestions to offer, by where they're being offered.
 *
 * A dedicated review screen can afford to be generous — everything is a checkbox and the whole
 * point of the screen is to look at them. A sheet opened mid-task cannot: there it refills as
 * items are taken, so the number is a comfortable handful rather than a cap on what the app
 * knows.
 *
 * The review number is measured, not picked: `npm run simulate` plays a year of family trips
 * through the engine. At 24 a family camping trip ran out of room and coverage FELL as history
 * grew; 40 caught 88% of what was needed, and more past that mostly added rows to untick.
 */
export const SUGGESTION_BUDGET: { review: number; inline: number } = { review: 40, inline: 8 };

/**
 * What to suggest for this trip, best first.
 *
 * Ordered by how many of the trip's tags asked for it — an item three tags agree on is a better
 * bet than one a single tag mentioned, and it costs nothing to notice. The baseline comes last
 * because "phone charger" is true of every trip and therefore says nothing about this one.
 *
 * @param limit how many to return; see `SUGGESTION_BUDGET`
 * @returns seeds ranked best-first, excluding anything already listed or dismissed
 */
/**
 * How the seed table shares a thing, by name, for callers that only have the name.
 *
 * @returns the first tag's answer, or undefined when the table doesn't know the item
 */
export function seedSharing(name: string): ItemSeed['sharing'] {
  const key = slugify(name);
  for (const seed of [...ALWAYS, ...Object.values(ITEMS_BY_TAG).flat()])
    if (slugify(seed.name) === key) return seed.sharing;
  return undefined;
}

export function suggestItems(ctx: ItemContext, limit = SUGGESTION_BUDGET.inline): ItemSeed[] {
  const scored = new Map<string, { seed: ItemSeed; hits: number; order: number }>();
  let seen = 0;

  const consider = (seed: ItemSeed) => {
    const key = slugify(seed.name);
    const existing = scored.get(key);
    if (existing) existing.hits += 1;
    else scored.set(key, { seed, hits: 1, order: seen++ });
  };

  for (const tag of ctx.tags) for (const seed of ITEMS_BY_TAG[slugify(tag)] ?? []) consider(seed);
  // Zero hits, so the baseline sorts below anything a tag actually asked for.
  for (const seed of ALWAYS) if (!scored.has(slugify(seed.name))) consider({ ...seed });

  const excluded = new Set([...ctx.onList, ...ctx.dismissed].map(slugify));

  return [...scored.values()]
    .filter((entry) => !excluded.has(slugify(entry.seed.name)))
    .filter((entry) => !ctx.sharing || (entry.seed.sharing ?? 'one') === ctx.sharing)
    .filter((entry) => forAnyOf(entry.seed, ctx.stages))
    .sort((a, b) => b.hits - a.hits || a.order - b.order)
    .slice(0, limit)
    .map((entry) => entry.seed);
}

/** Whether a seed is meant for anyone at one of these stages. No stages known: anyone. */
export function forAnyOf(seed: ItemSeed, stages?: Stage[]): boolean {
  return !seed.for || !stages || seed.for.some((stage) => stages.includes(stage));
}

/**
 * Which suggestions to stop making, read from the household's `dismissed` reflections.
 *
 * A dismissal is an OBSERVATION, not a setting — nobody should have to maintain a blocklist. So
 * turning something down silences it on the trip it happened on, and turning the same thing
 * down on a second trip silences it everywhere: doing it twice is the household saying this
 * isn't for them, and the app should be able to hear that without being told.
 *
 * A suggestion REPLACED with something else (Diapers changed to Pull-ups) is silenced
 * everywhere at once: swapping it is already the household saying what they use instead, and
 * the replacement comes back on its own from the trips it was packed on.
 *
 * @param reflections every dismissal reflection in the household (see `isDismissal`), with its trip
 * @param tripId the trip being packed
 */
export function dismissedNames(
  reflections: { name?: string; kind?: string; trip?: { id: string } }[],
  tripId: string,
): string[] {
  const counts = new Map<string, { name: string; trips: Set<string>; replaced: boolean }>();

  for (const r of reflections) {
    if (!r.name) continue;
    const key = slugify(r.name);
    if (!key) continue;
    const entry = counts.get(key) ?? { name: r.name, trips: new Set<string>(), replaced: false };
    if (r.trip?.id) entry.trips.add(r.trip.id);
    if (r.kind === 'replaced') entry.replaced = true;
    counts.set(key, entry);
  }

  return dedupeTags(
    [...counts.values()]
      .filter((entry) => entry.replaced || entry.trips.has(tripId) || entry.trips.size >= 2)
      .map((entry) => entry.name),
  );
}

/** The reflections that turn a suggestion down: unticked (`dismissed`) or swapped (`replaced`). */
export function isDismissal(kind?: string): boolean {
  return kind === 'dismissed' || kind === 'replaced';
}

/**
 * One list a suggestion could land on. The shared list is the one with no owner.
 * `packsOwn` marks someone else's list when they have their own account: they get suggestions
 * in their own app, so nobody pre-fills it for them.
 */
export type TargetList = {
  id: string;
  name: string;
  ownerId?: string;
  stage?: Stage | null;
  packsOwn?: boolean;
};

export type PlannedItem = { listId: string; seed: ItemSeed };

/**
 * Where each suggestion actually goes.
 *
 * AN `each` ITEM IS NOT ONE ROW ON THE SHARED LIST. It's one row on every person's list, and
 * the reason is packing state rather than tidiness: if a single "Sleeping bag" row covers three
 * people, then Jared ticking his own marks the row packed while Walker's is still by the door.
 * The row would be lying, on the one screen the whole product exists to make honest.
 *
 * So the shared list holds only what belongs to nobody in particular, and anything each of you
 * brings your own of is materialized per person. The lists stop being categories and start
 * being what they say they are.
 *
 * @param lists every list on the trip; the one without an owner is the shared one
 */
export function planSuggestions(seeds: ItemSeed[], lists: TargetList[]): PlannedItem[] {
  const shared = lists.find((l) => !l.ownerId);
  // Someone with their own account packs their own list, so it gets nothing from here.
  const personal = lists.filter((l) => l.ownerId && !l.packsOwn);
  // Everyone whose packing history this suggestion set speaks for.
  const known = new Set(seeds.flatMap((seed) => seed.owners ?? []));

  return seeds.flatMap((seed) => {
    // Meant for some people only (a car seat, a phone charger): only their lists, never shared.
    if (seed.for) {
      return personal
        .filter((list) => forAnyOf(seed, [list.stage ?? 'adult']))
        .map((list) => ({ listId: list.id, seed }));
    }
    if (seed.sharing !== 'each') {
      return shared ? [{ listId: shared.id, seed }] : [];
    }
    // Nobody has a list yet — a solo trip with no attendees. Better on the shared list than
    // nowhere at all.
    if (!lists.some((l) => l.ownerId)) return shared ? [{ listId: shared.id, seed }] : [];

    // ONLY THE PEOPLE WHO PACK IT. One person's Kindle on four lists is three rows to untick on
    // every trip, and they crowd out what the others actually forget. Someone history has never
    // seen on a trip like this gets everything: there's no evidence yet to leave anything out.
    return personal
      .filter(
        (list) => !seed.owners || seed.owners.includes(list.ownerId!) || !known.has(list.ownerId!),
      )
      .map((list) => ({ listId: list.id, seed }));
  });
}
