-- Reminders become personal (ADR 0028): one per occurrence and person, plus at most one
-- everyone's (actor_id null), which every reminder from before is.
ALTER TABLE "reminders" DROP CONSTRAINT "reminders_pkey";--> statement-breakpoint
ALTER TABLE "reminders" ADD COLUMN "id" bigint PRIMARY KEY NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "reminders_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "reminders" ADD COLUMN "actor_id" integer;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_actor" ON "events" USING btree ("actor_id","occurrence_id") WHERE "events"."actor_id" is not null;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_occurrence_actor" UNIQUE NULLS NOT DISTINCT("occurrence_id","actor_id");
