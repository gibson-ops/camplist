-- The tables PowerSync replicates: every synced table, plus household_access, which the sync
-- streams read to decide who gets what. Better Auth's tables are deliberately left out.
-- A migration that adds a synced table must also `ALTER PUBLICATION powersync ADD TABLE` it;
-- test/schema.test.ts fails until it does.
CREATE PUBLICATION powersync FOR TABLE
  profiles, households, household_members, people, invitations, trips, lists, items,
  item_groups, group_items, reflections, reminders, profile_households, trip_attendees,
  item_assignees, household_access;
