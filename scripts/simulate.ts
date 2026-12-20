/**
 * Simulates a year of trips for one invented household and measures whether the suggestions
 * actually stop them forgetting things.
 *
 * WHY A SIMULATION AND NOT THE REPLAY. `npm run loop` replays real trips, but a real household has
 * a handful of them, and a replay can only judge what was written down. This invents a family
 * whose needs are KNOWN — every trip has a ground-truth list, with an owner per item — then plays
 * them through the real engine (`suggestFor` + `planSuggestions`, the same calls the review screen
 * makes) one trip at a time, letting history and post-trip notes accumulate as the app would.
 *
 * Per trip, the simulated person:
 *   1. describes the trip — fully, or quickly ("Skip the rest" after the dates);
 *   2. sees the review screen's suggestions and unticks what they don't need (each untick is cost);
 *   3. adds from memory whatever was not suggested, remembering each with its own probability;
 *   4. forgets the rest — and afterwards says so ("wished I'd had") some of the time.
 *
 * Agent-facing: `--json`, deterministic (`--seed`), no prompts.
 *
 * Usage:
 *   npm run simulate                      # the household's year, current engine
 *   npm run simulate -- --budget 40       # a bigger review screen
 *   npm run simulate -- --details quick   # everyone taps "Skip the rest" (or: full, mixed, none)
 *   npm run simulate -- --record-unticks  # every untick is saved as a dismissal
 *   npm run simulate -- --show "Labor Day" # print one trip's suggestions and their sources
 *   npm run simulate -- --json
 */
import { suggestFor } from '../mobile/lib/suggest';
import { dismissedNames, planSuggestions, SUGGESTION_BUDGET } from '../mobile/lib/itemSeeds';
import { verdictsFrom, type ReflectionRow } from '../mobile/lib/reflections';
import { shapeOf } from '../mobile/lib/similarity';
import { slugify } from '../mobile/lib/tripMeta';
import type { PackedTripRow } from '../mobile/lib/itemHistory';

// ---------------------------------------------------------------------------------------------
// The household
// ---------------------------------------------------------------------------------------------

type Person = 'me' | 'sam' | 'jordan' | 'riley';
const ADULTS: Person[] = ['me', 'sam'];
const KIDS: Person[] = ['jordan', 'riley'];
const FAMILY: Person[] = [...ADULTS, ...KIDS];

type TripPlan = {
  name: string;
  /** YYYY-MM-DD departure. */
  depart: string;
  who: Person[];
  types: string[];
  travel: string[];
  lodging: string[];
  activities?: string[];
  conditions?: string[];
  destination?: string;
  international?: boolean;
};

/** One year, in the order it happens. A mix on purpose: repeats, solo trips, mixed trips. */
const YEAR: TripPlan[] = [
  {
    name: 'Ski weekend at Brian Head',
    depart: '2026-01-16',
    who: FAMILY,
    types: ['Vacation'],
    travel: ['Driving'],
    lodging: ['Cabin'],
    activities: ['Skiing'],
    conditions: ['Snow', 'Cold nights'],
    destination: 'Brian Head',
  },
  {
    name: 'Denver client pitch',
    depart: '2026-02-09',
    who: ['me'],
    types: ['Work'],
    travel: ['Flying'],
    lodging: ['Hotel'],
    activities: ['Presenting', 'Client dinner'],
    conditions: ['Formal dress'],
    destination: 'Denver',
  },
  {
    name: "Grandma's in St. George",
    depart: '2026-02-27',
    who: FAMILY,
    types: ['Visiting people'],
    travel: ['Driving'],
    lodging: ['With family or friends'],
    activities: ['Keeping kids busy'],
    destination: 'St. George',
  },
  {
    name: 'Phoenix work and family',
    depart: '2026-03-13',
    who: ADULTS,
    types: ['Work', 'Visiting people'],
    travel: ['Flying'],
    lodging: ['Hotel', 'With family or friends'],
    activities: ['Presenting'],
    conditions: ['Hot days'],
    destination: 'Phoenix',
  },
  {
    name: 'Spring break in San Diego',
    depart: '2026-03-28',
    who: FAMILY,
    types: ['Vacation'],
    travel: ['Flying'],
    lodging: ['Rental'],
    activities: ['Beach', 'Swimming', 'Sightseeing'],
    conditions: ['Sun exposure', 'Hot days'],
    destination: 'San Diego',
  },
  {
    name: 'Austin conference',
    depart: '2026-04-20',
    who: ['me'],
    types: ['Work'],
    travel: ['Flying'],
    lodging: ['Hotel'],
    activities: ['Conference'],
    destination: 'Austin',
  },
  {
    name: 'Goblin Valley camping',
    depart: '2026-05-08',
    who: FAMILY,
    types: ['Camping'],
    travel: ['Driving'],
    lodging: ['Tent'],
    activities: ['Hiking', 'Real cooking', 'Stargazing'],
    conditions: ['Cold nights'],
    destination: 'Goblin Valley',
  },
  {
    name: "Cousin's wedding",
    depart: '2026-05-30',
    who: ADULTS,
    types: ['Event'],
    travel: ['Driving'],
    lodging: ['Hotel'],
    activities: ['Ceremony', 'Reception'],
    conditions: ['Formal dress'],
    destination: 'Boise',
  },
  {
    name: 'Denver client follow-up',
    depart: '2026-06-05',
    who: ['me'],
    types: ['Work'],
    travel: ['Flying'],
    lodging: ['Hotel'],
    activities: ['Presenting', 'Client dinner'],
    conditions: ['Formal dress'],
    destination: 'Denver',
  },
  {
    name: 'Strawberry fishing',
    depart: '2026-06-12',
    who: ['me', 'jordan'],
    types: ['Camping'],
    travel: ['Driving'],
    lodging: ['Tent'],
    activities: ['Fishing', 'Real cooking'],
    conditions: ['Buggy'],
    destination: 'Strawberry Reservoir',
  },
  {
    name: 'Family reunion in Ohio',
    depart: '2026-06-26',
    who: FAMILY,
    types: ['Visiting people'],
    travel: ['Flying'],
    lodging: ['With family or friends'],
    activities: ['Keeping kids busy'],
    conditions: ['Hot days', 'Buggy'],
    destination: 'Ohio',
  },
  {
    name: 'Uintas dispersed',
    depart: '2026-07-10',
    who: FAMILY,
    types: ['Camping'],
    travel: ['Driving'],
    lodging: ['Dispersed'],
    activities: ['Hiking', 'Real cooking', 'Fishing'],
    conditions: ['Cold nights', 'No hookups', 'Buggy'],
    destination: 'Uintas',
  },
  {
    name: "Sam and kids at her sister's",
    depart: '2026-07-24',
    who: ['sam', 'jordan', 'riley'],
    types: ['Visiting people'],
    travel: ['Driving'],
    lodging: ['With family or friends'],
    activities: ['Keeping kids busy', 'Swimming'],
    conditions: ['Hot days'],
    destination: 'Las Vegas',
  },
  {
    name: 'Seattle client visit',
    depart: '2026-08-03',
    who: ['me'],
    types: ['Work'],
    travel: ['Flying'],
    lodging: ['Hotel'],
    activities: ['Client dinner'],
    conditions: ['Rain likely'],
    destination: 'Seattle',
  },
  {
    name: 'Bear Lake in a rented trailer',
    depart: '2026-08-14',
    who: FAMILY,
    types: ['Camping'],
    travel: ['Driving'],
    lodging: ['RV or trailer'],
    activities: ['Swimming', 'Paddling', 'Real cooking'],
    conditions: ['Hot days', 'Sun exposure'],
    destination: 'Bear Lake',
  },
  {
    name: 'Salt Lake weekend',
    depart: '2026-08-28',
    who: FAMILY,
    types: ['Vacation'],
    travel: ['Driving'],
    lodging: ['Hotel'],
    activities: ['Sightseeing', 'Eating out', 'Swimming'],
    conditions: ['Lots of walking'],
    destination: 'Salt Lake City',
  },
  {
    name: 'Labor Day in the Tetons',
    depart: '2026-09-04',
    who: FAMILY,
    types: ['Camping'],
    travel: ['Driving'],
    lodging: ['Tent'],
    activities: ['Hiking', 'Real cooking', 'Stargazing'],
    conditions: ['Cold nights', 'Bear country'],
    destination: 'Grand Teton',
  },
  {
    name: 'Anniversary in Napa',
    depart: '2026-09-25',
    who: ADULTS,
    types: ['Vacation'],
    travel: ['Flying'],
    lodging: ['Hotel'],
    activities: ['Eating out', 'Brewery or winery', 'Spa'],
    destination: 'Napa',
  },
  {
    name: 'Kanab dispersed',
    depart: '2026-10-02',
    who: FAMILY,
    types: ['Camping'],
    travel: ['Driving'],
    lodging: ['Dispersed'],
    activities: ['Hiking', 'Stargazing'],
    conditions: ['Hot days', 'No hookups'],
    destination: 'Kanab',
  },
  {
    name: 'London workshop',
    depart: '2026-10-12',
    who: ['me'],
    types: ['Work'],
    travel: ['Flying'],
    lodging: ['Hotel'],
    activities: ['Presenting'],
    conditions: ['Long flight', 'Time zone change'],
    destination: 'London',
    international: true,
  },
  {
    name: 'Fish Lake cabin',
    depart: '2026-10-23',
    who: FAMILY,
    types: ['Camping'],
    travel: ['Driving'],
    lodging: ['Cabin'],
    activities: ['Hiking', 'Fishing'],
    conditions: ['Cold nights', 'Rain likely'],
    destination: 'Fish Lake',
  },
  {
    name: 'Moab road trip',
    depart: '2026-11-06',
    who: ['me', 'jordan'],
    types: ['Camping', 'Vacation'],
    travel: ['Driving'],
    lodging: ['Hotel', 'Tent'],
    activities: ['Hiking', 'Sightseeing'],
    conditions: ['Cold nights'],
    destination: 'Moab',
  },
  {
    name: "Thanksgiving at Grandma's",
    depart: '2026-11-25',
    who: FAMILY,
    types: ['Visiting people'],
    travel: ['Driving'],
    lodging: ['With family or friends'],
    activities: ['Cooking a meal for others', 'Keeping kids busy'],
    conditions: ['Cold nights'],
    destination: 'St. George',
  },
  {
    name: 'Christmas in Ohio',
    depart: '2026-12-19',
    who: FAMILY,
    types: ['Visiting people'],
    travel: ['Flying'],
    lodging: ['With family or friends'],
    activities: ['Keeping kids busy'],
    conditions: ['Snow', 'Cold nights'],
    destination: 'Ohio',
  },
  {
    name: 'New Year ski trip',
    depart: '2026-12-29',
    who: FAMILY,
    types: ['Vacation'],
    travel: ['Driving'],
    lodging: ['Rental'],
    activities: ['Skiing', 'Board games'],
    conditions: ['Snow', 'Cold nights', 'Icy roads'],
    destination: 'Park City',
  },
];

/**
 * What this family actually needs, as rules over the trip.
 *
 * `who`: 'shared' is one for the household; 'each' is one per attendee (narrowed by `only`);
 * a person's name is that person's alone. `memory` is the chance they remember it unprompted —
 * the tent is unforgettable, the fishing license is not.
 */
type Rule = {
  name: string;
  who: 'shared' | 'each' | Person;
  only?: Person[];
  memory: number;
  when: (t: TripPlan) => boolean;
};

const has = (values: string[] | undefined, ...wanted: string[]) =>
  Boolean(values?.some((v) => wanted.includes(v)));
const camping = (t: TripPlan) => has(t.types, 'Camping');
const sleepingOut = (t: TripPlan) => has(t.lodging, 'Tent', 'Dispersed');
const inside = (t: TripPlan) => t.lodging.some((l) => !['Tent', 'Dispersed'].includes(l));
const flying = (t: TripPlan) => has(t.travel, 'Flying');
const driving = (t: TripPlan) => has(t.travel, 'Driving');
const going = (p: Person) => (t: TripPlan) => t.who.includes(p);
const always = () => true;

const RULES: Rule[] = [
  // Everyone, every trip.
  { name: 'Toothbrush', who: 'each', memory: 0.92, when: always },
  { name: 'Phone charger', who: 'each', only: ADULTS, memory: 0.8, when: always },
  { name: 'Pajamas', who: 'each', memory: 0.9, when: inside },

  // One person's own things. These are the ones a per-trip, per-household history can blur.
  { name: 'Glasses', who: 'me', memory: 0.85, when: always },
  { name: 'Contact lenses', who: 'sam', memory: 0.75, when: always },
  { name: 'Medications', who: 'sam', memory: 0.7, when: always },
  { name: 'Kindle', who: 'sam', memory: 0.85, when: always },
  { name: 'Bunny', who: 'riley', memory: 0.8, when: always },
  { name: 'Pull-ups', who: 'riley', memory: 0.85, when: always },
  { name: 'Car seat', who: 'riley', memory: 0.9, when: (t) => driving(t) || flying(t) },
  { name: 'Booster seat', who: 'jordan', memory: 0.75, when: (t) => driving(t) || flying(t) },
  { name: 'Nintendo Switch', who: 'jordan', memory: 0.85, when: (t) => flying(t) || !camping(t) },
  {
    name: 'Stroller',
    who: 'riley',
    memory: 0.8,
    when: (t) => flying(t) || has(t.activities, 'Sightseeing'),
  },
  {
    name: 'White noise machine',
    who: 'shared',
    memory: 0.6,
    when: (t) => going('riley')(t) && inside(t),
  },
  { name: 'Laptop', who: 'me', memory: 0.95, when: (t) => has(t.types, 'Work') },
  { name: 'Laptop charger', who: 'me', memory: 0.7, when: (t) => has(t.types, 'Work') },

  // Camping, and this family's own habits within it.
  { name: 'Cooler', who: 'shared', memory: 0.92, when: camping },
  {
    name: 'Camp stove',
    who: 'shared',
    memory: 0.9,
    when: (t) => camping(t) && !has(t.lodging, 'RV or trailer'),
  },
  { name: 'Propane', who: 'shared', memory: 0.7, when: camping },
  { name: 'Percolator', who: 'shared', memory: 0.7, when: camping },
  { name: 'Camp chairs', who: 'shared', memory: 0.85, when: camping },
  { name: 'Lantern', who: 'shared', memory: 0.8, when: camping },
  { name: 'Matches', who: 'shared', memory: 0.7, when: camping },
  { name: 'Dish tub', who: 'shared', memory: 0.65, when: camping },
  { name: 'Trash bags', who: 'shared', memory: 0.7, when: camping },
  { name: 'First aid kit', who: 'shared', memory: 0.7, when: camping },
  { name: 'Tent', who: 'shared', memory: 0.98, when: sleepingOut },
  { name: 'Tent stakes', who: 'shared', memory: 0.75, when: sleepingOut },
  {
    name: 'Sleeping bag',
    who: 'each',
    memory: 0.95,
    when: (t) => sleepingOut(t) || has(t.lodging, 'Cabin'),
  },
  { name: 'Sleeping pad', who: 'each', memory: 0.85, when: sleepingOut },
  { name: 'Headlamp', who: 'each', memory: 0.75, when: camping },
  {
    name: 'Water jugs',
    who: 'shared',
    memory: 0.8,
    when: (t) => has(t.lodging, 'Dispersed') || has(t.conditions, 'No hookups'),
  },
  { name: 'Shovel', who: 'shared', memory: 0.6, when: (t) => has(t.lodging, 'Dispersed') },
  {
    name: 'Leveling blocks',
    who: 'shared',
    memory: 0.75,
    when: (t) => has(t.lodging, 'RV or trailer'),
  },
  { name: 'Sewer hose', who: 'shared', memory: 0.85, when: (t) => has(t.lodging, 'RV or trailer') },
  { name: 'Sheets', who: 'shared', memory: 0.8, when: (t) => has(t.lodging, 'RV or trailer') },

  // Conditions.
  {
    name: 'Beanie',
    who: 'each',
    memory: 0.7,
    when: (t) => has(t.conditions, 'Cold nights', 'Snow'),
  },
  {
    name: 'Warm layer',
    who: 'each',
    memory: 0.8,
    when: (t) => has(t.conditions, 'Cold nights', 'Snow'),
  },
  { name: 'Rain jacket', who: 'each', memory: 0.7, when: (t) => has(t.conditions, 'Rain likely') },
  {
    name: 'Bear spray',
    who: 'shared',
    memory: 0.6,
    when: (t) => has(t.conditions, 'Bear country'),
  },
  { name: 'Bug spray', who: 'shared', memory: 0.7, when: (t) => has(t.conditions, 'Buggy') },
  {
    name: 'Sunscreen',
    who: 'shared',
    memory: 0.7,
    when: (t) =>
      has(t.conditions, 'Hot days', 'Sun exposure') || has(t.activities, 'Beach', 'Swimming'),
  },
  {
    name: 'Sun hat',
    who: 'each',
    only: KIDS,
    memory: 0.7,
    when: (t) => has(t.conditions, 'Hot days', 'Sun exposure'),
  },
  { name: 'Snow boots', who: 'each', memory: 0.85, when: (t) => has(t.conditions, 'Snow') },
  {
    name: 'Gloves',
    who: 'each',
    memory: 0.75,
    when: (t) => has(t.conditions, 'Snow') || has(t.activities, 'Skiing'),
  },
  {
    name: 'Ice scraper',
    who: 'shared',
    memory: 0.6,
    when: (t) => has(t.conditions, 'Snow', 'Icy roads') && driving(t),
  },

  // Activities.
  { name: 'Rod and reel', who: 'shared', memory: 0.95, when: (t) => has(t.activities, 'Fishing') },
  { name: 'Tackle box', who: 'shared', memory: 0.85, when: (t) => has(t.activities, 'Fishing') },
  { name: 'Fishing license', who: 'me', memory: 0.55, when: (t) => has(t.activities, 'Fishing') },
  { name: 'Hiking boots', who: 'each', memory: 0.85, when: (t) => has(t.activities, 'Hiking') },
  {
    name: 'Day pack',
    who: 'shared',
    memory: 0.8,
    when: (t) => has(t.activities, 'Hiking', 'Sightseeing'),
  },
  { name: 'Trail snacks', who: 'shared', memory: 0.75, when: (t) => has(t.activities, 'Hiking') },
  {
    name: 'Water bottle',
    who: 'each',
    memory: 0.8,
    when: (t) => has(t.activities, 'Hiking') || camping(t),
  },
  { name: 'Binoculars', who: 'shared', memory: 0.6, when: (t) => has(t.activities, 'Stargazing') },
  {
    name: 'Swimsuit',
    who: 'each',
    memory: 0.8,
    when: (t) => has(t.activities, 'Swimming', 'Beach'),
  },
  {
    name: 'Beach towel',
    who: 'shared',
    memory: 0.75,
    when: (t) => has(t.activities, 'Beach', 'Swimming'),
  },
  { name: 'Sand toys', who: 'riley', memory: 0.75, when: (t) => has(t.activities, 'Beach') },
  { name: 'Swim goggles', who: 'jordan', memory: 0.7, when: (t) => has(t.activities, 'Swimming') },
  { name: 'Life jackets', who: 'shared', memory: 0.85, when: (t) => has(t.activities, 'Paddling') },
  { name: 'Paddles', who: 'shared', memory: 0.9, when: (t) => has(t.activities, 'Paddling') },
  { name: 'Skis', who: 'shared', memory: 0.97, when: (t) => has(t.activities, 'Skiing') },
  {
    name: 'Goggles',
    who: 'each',
    only: ['me', 'sam', 'jordan'],
    memory: 0.75,
    when: (t) => has(t.activities, 'Skiing'),
  },
  { name: 'Ski helmets', who: 'shared', memory: 0.85, when: (t) => has(t.activities, 'Skiing') },
  { name: 'Ski pass', who: 'shared', memory: 0.7, when: (t) => has(t.activities, 'Skiing') },
  {
    name: 'Coloring books',
    who: 'riley',
    memory: 0.7,
    when: (t) => has(t.activities, 'Keeping kids busy'),
  },
  {
    name: 'Card games',
    who: 'shared',
    memory: 0.65,
    when: (t) => has(t.activities, 'Keeping kids busy', 'Board games'),
  },
  {
    name: 'Pack n play',
    who: 'riley',
    memory: 0.85,
    when: (t) => has(t.lodging, 'With family or friends'),
  },
  {
    name: 'Host gift',
    who: 'shared',
    memory: 0.6,
    when: (t) => has(t.lodging, 'With family or friends'),
  },
  {
    name: 'Christmas gifts',
    who: 'shared',
    memory: 0.95,
    when: (t) => t.depart.slice(5, 7) === '12' && has(t.types, 'Visiting people'),
  },
  {
    name: 'Roasting pan',
    who: 'shared',
    memory: 0.6,
    when: (t) => has(t.activities, 'Cooking a meal for others'),
  },
  {
    name: 'Comfortable shoes',
    who: 'each',
    memory: 0.75,
    when: (t) => has(t.activities, 'Sightseeing') || has(t.conditions, 'Lots of walking'),
  },
  {
    name: 'Nice outfit',
    who: 'each',
    only: ADULTS,
    memory: 0.8,
    when: (t) => has(t.activities, 'Eating out', 'Client dinner'),
  },

  // Work and events.
  { name: 'Clicker', who: 'me', memory: 0.6, when: (t) => has(t.activities, 'Presenting') },
  { name: 'Business cards', who: 'me', memory: 0.6, when: (t) => has(t.activities, 'Conference') },
  {
    name: 'Suit or dress',
    who: 'each',
    only: ADULTS,
    memory: 0.95,
    when: (t) => has(t.conditions, 'Formal dress'),
  },
  {
    name: 'Dress shoes',
    who: 'each',
    only: ADULTS,
    memory: 0.8,
    when: (t) => has(t.conditions, 'Formal dress'),
  },
  { name: 'Wedding gift', who: 'shared', memory: 0.75, when: (t) => has(t.activities, 'Ceremony') },

  // Getting there.
  { name: 'ID or passport', who: 'each', only: ADULTS, memory: 0.92, when: flying },
  { name: 'Passport', who: 'each', memory: 0.95, when: (t) => Boolean(t.international) },
  { name: 'Power adapter', who: 'shared', memory: 0.5, when: (t) => Boolean(t.international) },
  { name: 'Liquids bag', who: 'each', only: ADULTS, memory: 0.6, when: flying },
  { name: 'Headphones', who: 'each', only: ['me', 'sam', 'jordan'], memory: 0.7, when: flying },
  {
    name: 'Neck pillow',
    who: 'each',
    only: ADULTS,
    memory: 0.6,
    when: (t) => has(t.conditions, 'Long flight'),
  },
  { name: 'Snacks', who: 'shared', memory: 0.85, when: (t) => driving(t) || flying(t) },
  { name: 'Phone mount', who: 'shared', memory: 0.8, when: driving },
  { name: 'Melatonin', who: 'me', memory: 0.5, when: (t) => has(t.conditions, 'Time zone change') },
];

/** A need: one thing, for one list. `owner` undefined means the shared list. */
type Need = { name: string; owner?: Person; memory: number };

function needsFor(trip: TripPlan): Need[] {
  const out: Need[] = [];
  for (const rule of RULES) {
    if (!rule.when(trip)) continue;
    if (rule.who === 'shared') out.push({ name: rule.name, memory: rule.memory });
    else if (rule.who === 'each')
      for (const p of trip.who.filter((p) => !rule.only || rule.only.includes(p)))
        out.push({ name: rule.name, owner: p, memory: rule.memory });
    else if (trip.who.includes(rule.who))
      out.push({ name: rule.name, owner: rule.who, memory: rule.memory });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Playing the year
// ---------------------------------------------------------------------------------------------

type Details = 'full' | 'quick' | 'mixed' | 'none';

/** Mulberry32: small, seeded, good enough to make runs repeatable. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * What the person typed into the stepper. "Skip the rest" after the dates keeps type, people,
 * destination and dates; everything below it (travel, lodging, activities, conditions) is lost.
 */
function described(plan: TripPlan, mode: 'full' | 'quick' | 'none') {
  const depart = new Date(`${plan.depart}T12:00:00`);
  const base = {
    name: plan.name,
    departAt: depart,
    createdAt: new Date(+depart - 7 * DAY),
    attendees: plan.who.map((id) => ({ id })),
  };
  if (mode === 'none') return { ...base, attendees: [] };
  const quick = { ...base, tripTypes: plan.types, destination: plan.destination };
  if (mode === 'quick') return quick;
  return {
    ...quick,
    travelModes: plan.travel,
    lodgings: plan.lodging,
    activities: plan.activities ?? [],
    conditions: plan.conditions ?? [],
  };
}

export type TripResult = {
  name: string;
  who: Person[];
  details: 'full' | 'quick' | 'none';
  needs: number;
  /** Suggested rows the review screen would show (an `each` item counts once per person). */
  shown: number;
  /** Needs covered by a suggestion. */
  covered: number;
  /** Shown rows nobody needed — each one is an untick. */
  unticks: number;
  /** Of `unticks`: a real need of somebody's, planned onto a person who doesn't need it. */
  wrongPerson: number;
  /** Needs the person had to think of themselves. */
  coldAdds: number;
  /** Expected number of things left behind (sum of 1 - memory over unsuggested needs). */
  forgotten: number;
  /** The unsuggested needs, for reading what the gap is made of. */
  gap: string[];
};

function play({
  budget,
  details,
  seed,
  show,
  recordUnticks,
}: {
  budget: number;
  details: Details;
  seed: number;
  show?: string;
  /** Write each untick as a `dismissed` reflection, the way `dismissSuggestion` would. */
  recordUnticks?: boolean;
}) {
  const random = rng(seed);
  const past: (PackedTripRow & { name: string; createdAt: Date })[] = [];
  const reflections: ReflectionRow[] = [];
  const results: TripResult[] = [];
  const shown: {
    trip: string;
    rows: { list: string; name: string; from: string; need: boolean }[];
  }[] = [];

  YEAR.forEach((plan, index) => {
    const mode =
      details === 'mixed'
        ? random() < 0.4
          ? 'quick'
          : 'full'
        : (details as 'full' | 'quick' | 'none');
    const id = `t${index}`;
    const trip = { id, ...described(plan, mode) };
    const asOf = +trip.createdAt;

    // 2. The review screen, exactly as `trip/new.tsx` builds it.
    const offered = suggestFor({
      trip,
      past,
      onList: [],
      dismissed: dismissedNames(
        reflections
          .filter((r) => r.kind === 'dismissed')
          .map((r) => ({ name: r.name, trip: r.trip ?? undefined })),
        id,
      ),
      verdicts: verdictsFrom({ reflections, current: shapeOf(trip, asOf), past, now: asOf }),
      limit: budget,
      now: asOf,
    });
    const lists = [
      { id: 'shared', name: 'Shared' },
      ...(mode === 'none' ? [] : plan.who.map((p) => ({ id: p, name: p, ownerId: p }))),
    ];
    const planned = planSuggestions(offered, lists);

    // Which needs a planned row covers. A shared row covers the need wherever it lives (one
    // cooler is one cooler); a person's row covers only that person's need.
    const needs = needsFor(plan);
    const key = (n: { name: string }) => slugify(n.name);
    const coveredNeeds = new Set<Need>();
    let unticks = 0;
    let wrongPerson = 0;
    const rowsShown: { list: string; name: string; from: string; need: boolean }[] = [];
    for (const row of planned) {
      const match = needs.find(
        (n) =>
          key(n) === key(row.seed) &&
          (row.listId === 'shared' || !n.owner || n.owner === row.listId) &&
          !coveredNeeds.has(n),
      );
      if (match) coveredNeeds.add(match);
      else {
        unticks += 1;
        const neededByAnyone = needs.some((n) => key(n) === key(row.seed));
        if (neededByAnyone) wrongPerson += 1;
        else if (recordUnticks)
          reflections.push({ kind: 'dismissed', name: row.seed.name, trip: { id } });
      }
      const source = offered.find((s) => key(s) === key(row.seed));
      rowsShown.push({
        list: row.listId,
        name: row.seed.name,
        from: source?.from.length ? `history (${source.from.length} trips)` : 'seed',
        need: Boolean(match),
      });
    }
    if (show && plan.name.toLowerCase().includes(show.toLowerCase()))
      shown.push({ trip: plan.name, rows: rowsShown });

    // 3–4. Memory fills the gap, imperfectly. Forgotten things don't get packed, and some of the
    // time somebody says so afterwards — which is the app's only route to learning them.
    const unsuggested = needs.filter((n) => !coveredNeeds.has(n));
    const packed: Need[] = [...coveredNeeds];
    for (const need of unsuggested) {
      if (random() < need.memory) packed.push(need);
      else if (random() < 0.6)
        reflections.push({ kind: 'wished_had', name: need.name, trip: { id } });
    }

    results.push({
      name: plan.name,
      who: plan.who,
      details: mode,
      needs: needs.length,
      shown: planned.length,
      covered: coveredNeeds.size,
      unticks,
      wrongPerson,
      coldAdds: unsuggested.length,
      forgotten: unsuggested.reduce((sum, n) => sum + (1 - n.memory), 0),
      gap: unsuggested.map((n) => (n.owner ? `${n.name} (${n.owner})` : n.name)),
    });

    // The trip as it ends up in history: what was packed, on whose list.
    past.push({
      ...trip,
      lists: [
        {
          owner: null,
          items: packed.filter((n) => !n.owner).map((n) => ({ name: n.name, state: 'packed' })),
        },
        ...plan.who.map((p) => ({
          owner: { id: p },
          items: packed
            .filter((n) => n.owner === p)
            .map((n) => ({ name: n.name, state: 'packed' })),
        })),
      ],
    });
  });

  return { results, shown };
}

// ---------------------------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------------------------

const argv = process.argv.slice(2);
const flag = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};

const budget = Number(flag('budget') ?? SUGGESTION_BUDGET.review);
const details = (flag('details') ?? 'full') as Details;
const runs = Number(flag('runs') ?? 40);
const show = flag('show');

if (!['full', 'quick', 'mixed', 'none'].includes(details) || !(budget > 0) || !(runs > 0)) {
  console.error(
    'usage: simulate [--budget n] [--details full|quick|mixed|none] [--runs n] [--show name] [--json]',
  );
  process.exit(1);
}

/** Averages each numeric field across runs, trip by trip. */
const all = Array.from({ length: runs }, (_, i) =>
  play({
    budget,
    details,
    seed: i + 1,
    show: i === 0 ? show : undefined,
    recordUnticks: argv.includes('--record-unticks'),
  }),
);
const fields = [
  'needs',
  'shown',
  'covered',
  'unticks',
  'wrongPerson',
  'coldAdds',
  'forgotten',
] as const;
const mean = YEAR.map((_, t) => {
  const row = Object.fromEntries(
    fields.map((f) => [f, all.reduce((s, run) => s + run.results[t][f], 0) / runs]),
  ) as Record<(typeof fields)[number], number>;
  return { name: YEAR[t].name, who: YEAR[t].who.length, ...row, gap: all[0].results[t].gap };
});

const sum = (rows: typeof mean, f: (typeof fields)[number]) => rows.reduce((s, r) => s + r[f], 0);
const summary = (rows: typeof mean) => ({
  trips: rows.length,
  coverage: sum(rows, 'covered') / sum(rows, 'needs'),
  untickPerTrip: sum(rows, 'unticks') / rows.length,
  wrongPersonPerTrip: sum(rows, 'wrongPerson') / rows.length,
  forgottenPerTrip: sum(rows, 'forgotten') / rows.length,
});
const half = Math.floor(mean.length / 2);
const report = {
  budget,
  details,
  runs,
  year: summary(mean),
  firstHalf: summary(mean.slice(0, half)),
  secondHalf: summary(mean.slice(half)),
  trips: mean,
  shown: all[0].shown,
};

if (argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const f1 = (n: number) => n.toFixed(1);
  console.log(`budget ${budget} · details ${details} · ${runs} runs\n`);
  console.log(
    'trip                              ppl needs shown covered untick wrong-person forgot',
  );
  for (const r of mean)
    console.log(
      `${r.name.padEnd(34)}${String(r.who).padStart(3)}${f1(r.needs).padStart(6)}${f1(r.shown).padStart(6)}` +
        `${pct(r.covered / r.needs).padStart(8)}${f1(r.unticks).padStart(7)}${f1(r.wrongPerson).padStart(13)}${f1(r.forgotten).padStart(7)}`,
    );
  for (const [label, s] of [
    ['year', report.year],
    ['first half', report.firstHalf],
    ['second half', report.secondHalf],
  ] as const)
    console.log(
      `\n${label}: coverage ${pct(s.coverage)} · unticks/trip ${f1(s.untickPerTrip)} · wrong-person/trip ${f1(s.wrongPersonPerTrip)} · forgotten/trip ${f1(s.forgottenPerTrip)}`,
    );
  for (const s of report.shown) {
    console.log(`\n${s.trip} — review screen (run 1):`);
    for (const row of s.rows)
      console.log(
        `  ${row.need ? '✓' : '✗'} ${row.list.padEnd(7)} ${row.name.padEnd(24)} ${row.from}`,
      );
    const gap = mean.find((m) => m.name === s.trip)?.gap ?? [];
    console.log(`  not suggested: ${gap.join(', ') || '—'}`);
  }
}
