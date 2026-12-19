CREATE TABLE "group_items" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"qty" double precision,
	"category" text,
	"consumable" boolean,
	"household_id" text,
	"created_at" timestamp with time zone,
	"group_id" text
);
--> statement-breakpoint
CREATE TABLE "household_access" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"household_id" text NOT NULL,
	CONSTRAINT "household_access_user_id_household_id_unique" UNIQUE("user_id","household_id")
);
--> statement-breakpoint
CREATE TABLE "household_members" (
	"id" text PRIMARY KEY NOT NULL,
	"role" text,
	"joined_at" timestamp with time zone,
	"profile_id" text,
	"household_id" text
);
--> statement-breakpoint
CREATE TABLE "households" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"created_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text,
	"token" text,
	"status" text,
	"created_at" timestamp with time zone,
	"household_id" text
);
--> statement-breakpoint
CREATE TABLE "item_assignees" (
	"id" text PRIMARY KEY NOT NULL,
	"from_id" text NOT NULL,
	"to_id" text NOT NULL,
	"household_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "item_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"description" text,
	"tags" jsonb,
	"last_verified_at" timestamp with time zone,
	"household_id" text,
	"created_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"note" text,
	"qty" double precision,
	"category" text,
	"tags" jsonb,
	"consumable" boolean,
	"check_reason" text,
	"checked" boolean,
	"one_off" boolean,
	"state" text,
	"sharing" text,
	"sort_order" double precision,
	"household_id" text,
	"created_at" timestamp with time zone,
	"list_id" text,
	"group_id" text,
	"parent_id" text
);
--> statement-breakpoint
CREATE TABLE "lists" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"kind" text,
	"sort_order" double precision,
	"household_id" text,
	"created_at" timestamp with time zone,
	"trip_id" text,
	"owner_id" text
);
--> statement-breakpoint
CREATE TABLE "people" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"color" text,
	"household_id" text,
	"created_at" timestamp with time zone,
	"profile_id" text
);
--> statement-breakpoint
CREATE TABLE "profile_households" (
	"id" text PRIMARY KEY NOT NULL,
	"from_id" text NOT NULL,
	"to_id" text NOT NULL,
	"household_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"avatar_url" text,
	"push_token" text,
	"list_prefs" jsonb,
	"pending_merge" jsonb,
	"onboarded_at" timestamp with time zone,
	"created_at" timestamp with time zone,
	"user_id" text
);
--> statement-breakpoint
CREATE TABLE "reflections" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text,
	"name" text,
	"note" text,
	"resolved" boolean,
	"household_id" text,
	"created_at" timestamp with time zone,
	"trip_id" text,
	"item_id" text,
	"person_id" text,
	"author_id" text,
	"group_id" text
);
--> statement-breakpoint
CREATE TABLE "reminders" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text,
	"scheduled_for" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"external_id" text,
	"household_id" text,
	"created_at" timestamp with time zone,
	"trip_id" text
);
--> statement-breakpoint
CREATE TABLE "trip_attendees" (
	"id" text PRIMARY KEY NOT NULL,
	"from_id" text NOT NULL,
	"to_id" text NOT NULL,
	"household_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"destination" text,
	"notes" text,
	"depart_at" timestamp with time zone,
	"return_at" timestamp with time zone,
	"trip_types" jsonb,
	"travel_modes" jsonb,
	"lodgings" jsonb,
	"trip_type" text,
	"travel" text,
	"lodging" text,
	"setting" text,
	"activities" jsonb,
	"conditions" jsonb,
	"status" text,
	"is_template" boolean,
	"tags" jsonb,
	"household_id" text,
	"created_at" timestamp with time zone,
	"cloned_from_id" text
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jwks" (
	"id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"expires_at" timestamp,
	"alg" text,
	"crv" text
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"is_anonymous" boolean DEFAULT false,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_items_household_id_idx" ON "group_items" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "group_items_group_id_idx" ON "group_items" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "household_access_household_id_idx" ON "household_access" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "household_members_profile_id_idx" ON "household_members" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "household_members_household_id_idx" ON "household_members" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "invitations_household_id_idx" ON "invitations" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "item_assignees_from_id_idx" ON "item_assignees" USING btree ("from_id");--> statement-breakpoint
CREATE INDEX "item_assignees_to_id_idx" ON "item_assignees" USING btree ("to_id");--> statement-breakpoint
CREATE INDEX "item_assignees_household_id_idx" ON "item_assignees" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "item_groups_household_id_idx" ON "item_groups" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "items_household_id_idx" ON "items" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "items_list_id_idx" ON "items" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "items_group_id_idx" ON "items" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "items_parent_id_idx" ON "items" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "lists_household_id_idx" ON "lists" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "lists_trip_id_idx" ON "lists" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "lists_owner_id_idx" ON "lists" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "people_household_id_idx" ON "people" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "people_profile_id_idx" ON "people" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "profile_households_from_id_idx" ON "profile_households" USING btree ("from_id");--> statement-breakpoint
CREATE INDEX "profile_households_to_id_idx" ON "profile_households" USING btree ("to_id");--> statement-breakpoint
CREATE INDEX "profile_households_household_id_idx" ON "profile_households" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "profiles_user_id_idx" ON "profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "reflections_household_id_idx" ON "reflections" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "reflections_trip_id_idx" ON "reflections" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "reflections_item_id_idx" ON "reflections" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "reflections_person_id_idx" ON "reflections" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "reflections_author_id_idx" ON "reflections" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "reflections_group_id_idx" ON "reflections" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "reminders_household_id_idx" ON "reminders" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "reminders_trip_id_idx" ON "reminders" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "trip_attendees_from_id_idx" ON "trip_attendees" USING btree ("from_id");--> statement-breakpoint
CREATE INDEX "trip_attendees_to_id_idx" ON "trip_attendees" USING btree ("to_id");--> statement-breakpoint
CREATE INDEX "trip_attendees_household_id_idx" ON "trip_attendees" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "trips_household_id_idx" ON "trips" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "trips_cloned_from_id_idx" ON "trips" USING btree ("cloned_from_id");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");