import { and, asc, desc, eq, gt, inArray, lt, lte, notInArray, sql } from "drizzle-orm";
import type { Delivery } from "../domain/notification-route.ts";
import type { ChangeKind } from "../domain/occurrence.ts";
import type { Database, Transaction } from "./client.ts";
import { events, occurrences } from "./schema.ts";
import { deliveries } from "./schema-notifications.ts";

/** Queues `planned` for the event, in the transaction that recorded it (ADR 0030). */
export async function queueDeliveries(
  tx: Transaction,
  occurrenceId: number,
  eventId: number,
  planned: readonly Delivery[],
  now: Date,
): Promise<void> {
  if (planned.length === 0) {
    return;
  }
  await tx
    .insert(deliveries)
    .values(
      planned.map(({ destination, format }) => ({
        eventId,
        occurrenceId,
        destination,
        format,
        createdAt: now,
        nextAttemptAt: now,
      })),
    )
    .onConflictDoNothing();
}

/** A delivery the sweep claimed, with the event it is about. */
export interface ClaimedDelivery {
  readonly id: number;
  readonly occurrenceId: number;
  readonly destination: string;
  readonly format: string;
  readonly kind: Exclude<ChangeKind, "reminded">;
  readonly eventAt: Date;
  readonly createdAt: Date;
  /** Including this one. */
  readonly attempts: number;
}

/**
 * Claims the oldest due delivery whose destination isn't in `blocked` and that has no
 * earlier pending one for the same occurrence and destination: their order is the events'.
 * The claim moves its next attempt to `leaseUntil`, so a crash while sending retries it
 * then, and another server sweeping skips it (`skip locked`).
 */
export function claimDueDelivery(
  db: Database,
  now: Date,
  leaseUntil: Date,
  blocked: readonly string[],
): Promise<ClaimedDelivery | null> {
  return db.transaction(async (tx) => {
    const earlier = sql`exists (select 1 from ${deliveries} as earlier
      where earlier.occurrence_id = ${deliveries.occurrenceId}
        and earlier.destination = ${deliveries.destination}
        and earlier.id < ${deliveries.id}
        and earlier.status = 'pending')`;
    const [due] = await tx
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(
        and(
          eq(deliveries.status, "pending"),
          lte(deliveries.nextAttemptAt, now),
          blocked.length === 0 ? undefined : notInArray(deliveries.destination, [...blocked]),
          sql`not ${earlier}`,
        ),
      )
      .orderBy(asc(deliveries.id))
      .limit(1)
      .for("update", { of: deliveries, skipLocked: true });
    if (due === undefined) {
      return null;
    }
    await tx
      .update(deliveries)
      .set({ nextAttemptAt: leaseUntil, attempts: sql`${deliveries.attempts} + 1` })
      .where(eq(deliveries.id, due.id));
    const [claimed] = await tx
      .select({
        id: deliveries.id,
        occurrenceId: deliveries.occurrenceId,
        destination: deliveries.destination,
        format: deliveries.format,
        kind: events.kind,
        eventAt: events.recordedAt,
        createdAt: deliveries.createdAt,
        attempts: deliveries.attempts,
      })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .where(eq(deliveries.id, due.id));
    if (claimed === undefined) {
      throw new Error(`Delivery ${due.id} vanished inside its transaction`);
    }
    return { ...claimed, kind: notifiedKind(claimed.id, claimed.kind) };
  });
}

function notifiedKind(id: number, kind: string): ClaimedDelivery["kind"] {
  if (kind === "fired" || kind === "reopened" || kind === "resent" || kind === "resolved") {
    return kind;
  }
  throw new Error(`Delivery ${id} is about a ${kind} event, which is never posted`);
}

/**
 * How the latest firing (`fired` or `reopened`) queued for the same occurrence and
 * destination before this delivery went, or null when none was: a resolve is posted only
 * where its firing was.
 */
export async function firingBefore(
  db: Database,
  delivery: ClaimedDelivery,
): Promise<"pending" | "sent" | "failed" | "skipped" | null> {
  const [row] = await db
    .select({ status: deliveries.status })
    .from(deliveries)
    .innerJoin(events, eq(events.id, deliveries.eventId))
    .where(
      and(
        eq(deliveries.occurrenceId, delivery.occurrenceId),
        eq(deliveries.destination, delivery.destination),
        lt(deliveries.id, delivery.id),
        inArray(events.kind, ["fired", "reopened"]),
      ),
    )
    .orderBy(desc(deliveries.id))
    .limit(1);
  return row?.status ?? null;
}

/**
 * The `fired` and `reopened` events of the occurrence's alert (every occurrence of its
 * identity, ADR 0007) in the 24 hours up to `until`.
 */
export async function firedInDay(db: Database, occurrenceId: number, until: Date): Promise<number> {
  const since = new Date(until.getTime() - 24 * 60 * 60 * 1000);
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(events)
    .innerJoin(occurrences, eq(occurrences.id, events.occurrenceId))
    .where(
      and(
        sql`(${occurrences.channelId}, ${occurrences.source}, ${occurrences.sourceKey}) =
          (select channel_id, source, source_key from ${occurrences} where id = ${occurrenceId})`,
        inArray(events.kind, ["fired", "reopened"]),
        gt(events.recordedAt, since),
        lte(events.recordedAt, until),
      ),
    );
  return row?.count ?? 0;
}

/** Ends the delivery: sent, failed for good, or skipped, with what happened. */
export async function finishDelivery(
  db: Database,
  id: number,
  status: "sent" | "failed" | "skipped",
  outcome: string,
  now: Date,
): Promise<void> {
  await db
    .update(deliveries)
    .set({ status, outcome, finishedAt: now })
    .where(eq(deliveries.id, id));
}

/** Leaves the delivery pending, to be tried again at `nextAttemptAt`. */
export async function retryDelivery(
  db: Database,
  id: number,
  outcome: string,
  nextAttemptAt: Date,
): Promise<void> {
  await db.update(deliveries).set({ outcome, nextAttemptAt }).where(eq(deliveries.id, id));
}
