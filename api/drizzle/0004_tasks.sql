CREATE TABLE "tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"done" boolean,
	"sort_order" double precision,
	"household_id" text,
	"created_at" timestamp with time zone,
	"list_id" text
);
--> statement-breakpoint
CREATE INDEX "tasks_household_id_idx" ON "tasks" USING btree ("household_id");--> statement-breakpoint
CREATE INDEX "tasks_list_id_idx" ON "tasks" USING btree ("list_id");--> statement-breakpoint
ALTER PUBLICATION powersync ADD TABLE "tasks";
