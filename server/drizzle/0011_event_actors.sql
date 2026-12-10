ALTER TYPE "public"."event_kind" ADD VALUE 'silenced';--> statement-breakpoint
ALTER TYPE "public"."event_kind" ADD VALUE 'silence_ended';--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "silenced_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "actor_id" integer;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_silenced_until_matches_kind" CHECK (("events"."kind"::text = 'silenced') = ("events"."silenced_until" is not null));