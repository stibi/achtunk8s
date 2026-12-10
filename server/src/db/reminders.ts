import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { Database, Transaction } from "./client.ts";
import { events, occurrences, reminders } from "./schema.ts";

// Lock order (ADR 0025): a reminder's row before its occurrence's, as ingest never takes a
// reminder's. Each due reminder goes in its own transaction, so a sweep holds at most one
// occurrence lock and can't deadlock with an ingest locking several.

/** The reminders on an occurrence that `actorId` acts on: their own and everyone's. */
const ownOrEveryones = (occurrenceId: number, actorId: number | null) =>
  and(
    eq(reminders.occurrenceId, occurrenceId),
    actorId === null
      ? isNull(reminders.actorId)
      : or(eq(reminders.actorId, actorId), isNull(reminders.actorId)),
  );

/**
 * Sets `actorId`'s reminder on the occurrence for `remindAt`, replacing theirs, and records
 * a `reminder_set` event. A person's takes the place of an everyone's reminder (ADR 0028);
 * null sets everyone's. It leaves `lastEventAt` alone: setting a reminder isn't news.
 * Returns false when there is no such occurrence.
 */
export async function setReminder(
  tx: Transaction,
  occurrenceId: number,
  remindAt: Date,
  now: Date,
  actorId: number | null,
): Promise<boolean> {
  // A key share lock: the occurrence can't be deleted meanwhile, and ingest's lock still
  // waits for it rather than the other way round.
  const [found] = await tx
    .select({ id: occurrences.id })
    .from(occurrences)
    .where(eq(occurrences.id, occurrenceId))
    .for("key share");
  if (found === undefined) {
    return false;
  }
  // A person's reminder takes the place of everyone's.
  if (actorId !== null) {
    await tx
      .delete(reminders)
      .where(and(eq(reminders.occurrenceId, occurrenceId), isNull(reminders.actorId)));
  }
  await tx
    .insert(reminders)
    .values({ occurrenceId, remindAt, actorId })
    .onConflictDoUpdate({ target: [reminders.occurrenceId, reminders.actorId], set: { remindAt } });
  await tx
    .insert(events)
    .values({ occurrenceId, kind: "reminder_set", remindAt, actorId, recordedAt: now });
  return true;
}

/**
 * Cancels `actorId`'s reminder on the occurrence, and everyone's, and records a
 * `reminder_cancelled` event. Without one pending, it does nothing.
 */
export async function cancelReminder(
  tx: Transaction,
  occurrenceId: number,
  now: Date,
  actorId: number | null,
): Promise<void> {
  const deleted = await tx
    .delete(reminders)
    .where(ownOrEveryones(occurrenceId, actorId))
    .returning({ id: reminders.id });
  if (deleted.length > 0) {
    await tx
      .insert(events)
      .values({ occurrenceId, kind: "reminder_cancelled", actorId, recordedAt: now });
  }
}

/**
 * Claims one reminder due at `now`, the longest overdue, and records its `reminded` event
 * for its owner. A person's resurfaces the occurrence for them only (ADR 0028), through
 * that event; everyone's moves `lastEventAt`, so it resurfaces for everyone (ADR 0025).
 * Returns the occurrence's id, or null when none is due. The claim deletes the row in the same transaction as the event, so a reminder
 * fires once: a crash before the commit leaves it due, and another server running the
 * sweep skips the one claimed (`skip locked`) instead of firing it again.
 */
export function remindOneDue(db: Database, now: Date): Promise<number | null> {
  return db.transaction(async (tx) => {
    const [due] = await tx
      .select({
        id: reminders.id,
        occurrenceId: reminders.occurrenceId,
        actorId: reminders.actorId,
      })
      .from(reminders)
      .where(lte(reminders.remindAt, now))
      .orderBy(asc(reminders.remindAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (due === undefined) {
      return null;
    }
    await tx.delete(reminders).where(eq(reminders.id, due.id));
    await tx.insert(events).values({
      occurrenceId: due.occurrenceId,
      kind: "reminded",
      actorId: due.actorId,
      recordedAt: now,
    });
    if (due.actorId !== null) {
      return due.occurrenceId;
    }
    // `now` was read before the update waited for the occurrence's lock: an ingest holding
    // it may have recorded a later event, which must not move back in time.
    await tx
      .update(occurrences)
      .set({
        lastEventAt: sql`greatest(${occurrences.lastEventAt}, ${now})`,
        lastEventKind: "reminded",
      })
      .where(eq(occurrences.id, due.occurrenceId));
    return due.occurrenceId;
  });
}
