import { and, desc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import type { PastFiring } from "../domain/notification-activity.ts";
import type { Database } from "./client.ts";
import { channels, events, occurrences } from "./schema.ts";
import { deliveries } from "./schema-notifications.ts";

/**
 * The alerts that fired or reopened since `since`, newest first, at most `limit`: what
 * routing would have seen (ADR 0031). Uses the index on events' time.
 */
export async function pastFirings(db: Database, since: Date, limit: number): Promise<PastFiring[]> {
  const rows = await db
    .select({
      occurrenceId: occurrences.id,
      title: occurrences.title,
      severity: occurrences.severity,
      labels: occurrences.labels,
      instance: channels.instance,
      channel: channels.slug,
      at: events.recordedAt,
    })
    .from(events)
    .innerJoin(occurrences, eq(occurrences.id, events.occurrenceId))
    .innerJoin(channels, eq(channels.id, occurrences.channelId))
    .where(and(inArray(events.kind, ["fired", "reopened"]), gt(events.recordedAt, since)))
    .orderBy(desc(events.recordedAt), desc(events.id))
    .limit(limit);
  return rows;
}

/** One destination's deliveries: the latest that finished, and counts. */
export interface DestinationRecord {
  readonly destination: string;
  readonly last: {
    readonly at: Date;
    readonly status: "sent" | "failed" | "skipped";
    readonly outcome: string | null;
  } | null;
  /** Finished since the given time, by status. */
  readonly sent: number;
  readonly failed: number;
  readonly skipped: number;
  /** Queued, whenever: due, waiting out a backoff, or being posted. */
  readonly pending: number;
  /** Of those, the ones an attempt failed for, waiting to be tried again. */
  readonly retrying: number;
  /** The newest of those failed attempts' outcome, e.g. HTTP 500; null when none. */
  readonly retryOutcome: string | null;
}

/** What each destination that has deliveries got since `since`, and its latest outcome. */
export async function destinationRecords(
  db: Database,
  since: Date,
): Promise<Map<string, DestinationRecord>> {
  const counts = await db
    .select({
      destination: deliveries.destination,
      sent: sql<number>`count(*) filter (where ${deliveries.status} = 'sent' and ${deliveries.finishedAt} > ${since})::int`,
      failed: sql<number>`count(*) filter (where ${deliveries.status} = 'failed' and ${deliveries.finishedAt} > ${since})::int`,
      skipped: sql<number>`count(*) filter (where ${deliveries.status} = 'skipped' and ${deliveries.finishedAt} > ${since})::int`,
      pending: sql<number>`count(*) filter (where ${deliveries.status} = 'pending')::int`,
      // Only a failed attempt writes an outcome to a row still pending (retryDelivery).
      retrying: sql<number>`count(*) filter (where ${deliveries.status} = 'pending' and ${deliveries.outcome} is not null)::int`,
      retryOutcome: sql<
        string | null
      >`(array_agg(${deliveries.outcome} order by ${deliveries.nextAttemptAt} desc) filter (where ${deliveries.status} = 'pending' and ${deliveries.outcome} is not null))[1]`,
    })
    .from(deliveries)
    .where(sql`${deliveries.status} = 'pending' or ${deliveries.finishedAt} > ${since}`)
    .groupBy(deliveries.destination);
  const latest = await db
    .selectDistinctOn([deliveries.destination], {
      destination: deliveries.destination,
      at: deliveries.finishedAt,
      status: deliveries.status,
      outcome: deliveries.outcome,
    })
    .from(deliveries)
    .where(isNotNull(deliveries.finishedAt))
    .orderBy(deliveries.destination, desc(deliveries.finishedAt), desc(deliveries.id));
  const records = new Map<string, DestinationRecord>();
  for (const { destination, at, status, outcome } of latest) {
    const last = at === null || status === "pending" ? null : { at, status, outcome };
    records.set(destination, {
      destination,
      last,
      sent: 0,
      failed: 0,
      skipped: 0,
      pending: 0,
      retrying: 0,
      retryOutcome: null,
    });
  }
  for (const row of counts) {
    records.set(row.destination, {
      ...row,
      last: records.get(row.destination)?.last ?? null,
    });
  }
  return records;
}

/** A label name and its most frequent values, for the app's autocomplete (ADR 0031). */
export interface LabelValues {
  readonly name: string;
  readonly values: readonly { readonly value: string; readonly count: number }[];
}

/**
 * The labels of the occurrences that changed since `since`: each name, sorted, with its
 * `perName` most frequent values. Counted by occurrence, not by notification.
 */
export async function labelValues(
  db: Database,
  since: Date,
  perName: number,
): Promise<LabelValues[]> {
  const rows = await db.execute<{ name: string; value: string; count: number }>(sql`
    select name, value, count from (
      select label.key as name, label.value as value, count(*)::int as count,
        row_number() over (partition by label.key order by count(*) desc, label.value) as rank
      from ${occurrences}, jsonb_each_text(${occurrences.labels}) as label
      where ${occurrences.lastEventAt} > ${since}
      group by label.key, label.value
    ) counted
    where rank <= ${perName}
    order by name, count desc, value`);
  const byName = new Map<string, { value: string; count: number }[]>();
  for (const { name, value, count } of rows.rows) {
    byName.set(name, [...(byName.get(name) ?? []), { value, count }]);
  }
  return [...byName].map(([name, values]) => ({ name, values }));
}
