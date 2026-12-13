import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
} from "drizzle-orm/pg-core";
import { actors, events, occurrences, timestamptz } from "./schema.ts";

// The tables of chat notifications (ADR 0030, 0031), beside schema.ts to keep each file
// readable. drizzle.config.ts reads both.

export const deliveryStatus = pgEnum("delivery_status", ["pending", "sent", "failed", "skipped"]);

/**
 * A notification to post to a chat about an event (ADR 0030): the outbox the sweep sends
 * from, and afterwards the record of what was sent where. Queued in the transaction that
 * records the event. Holds the destination's id, never its URL.
 */
export const deliveries = pgTable(
  "deliveries",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    eventId: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id),
    occurrenceId: bigint({ mode: "number" })
      .notNull()
      .references(() => occurrences.id),
    destination: text().notNull(),
    format: text().notNull(),
    status: deliveryStatus().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    createdAt: timestamptz().notNull(),
    // When the sweep may try it next; a claim pushes it out by a lease.
    nextAttemptAt: timestamptz().notNull(),
    finishedAt: timestamptz(),
    // What happened: an HTTP status or a reason, never a URL.
    outcome: text(),
  },
  (table) => [
    unique("deliveries_event_destination").on(table.eventId, table.destination),
    // The sweep finds the due ones by time.
    index("deliveries_due").on(table.nextAttemptAt).where(sql`${table.status} = 'pending'`),
    // Earlier rows of the same occurrence and destination go first.
    index("deliveries_occurrence_destination").on(table.occurrenceId, table.destination, table.id),
    // Each destination's latest finished card and its last day (ADR 0031's window).
    index("deliveries_destination_finished")
      .on(table.destination, table.finishedAt.desc())
      .where(sql`${table.status} <> 'pending'`),
    check(
      "deliveries_finished_matches_status",
      sql`(${table.status} = 'pending') = (${table.finishedAt} is null)`,
    ),
  ],
);

// Every routing the server used from its file (ADR 0031): each save from the app, and each
// change made outside it when first seen. Rows never change: a restore is a new one.
export const notificationConfigVersions = pgTable(
  "notification_config_versions",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    yaml: text().notNull(),
    origin: text().notNull(), // app: saved through the API; outside: seen in the file
    // Who saved it; null outside the app, or when sign-in is off.
    actorId: integer().references((): AnyPgColumn => actors.id),
    savedAt: timestamptz().notNull(),
  },
  (table) => [
    index("notification_config_versions_saved_at").on(table.savedAt.desc(), table.id.desc()),
    check("notification_config_versions_origin", sql`${table.origin} in ('app', 'outside')`),
  ],
);
