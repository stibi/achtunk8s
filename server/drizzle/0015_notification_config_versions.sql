CREATE TABLE "notification_config_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_config_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"yaml" text NOT NULL,
	"origin" text NOT NULL,
	"actor_id" integer,
	"saved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "notification_config_versions_origin" CHECK ("notification_config_versions"."origin" in ('app', 'outside'))
);
--> statement-breakpoint
ALTER TABLE "notification_config_versions" ADD CONSTRAINT "notification_config_versions_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_config_versions_saved_at" ON "notification_config_versions" USING btree ("saved_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "deliveries_destination_finished" ON "deliveries" USING btree ("destination","finished_at" DESC NULLS LAST) WHERE "deliveries"."status" <> 'pending';