import { asc, eq } from "drizzle-orm";
import type { OccurrenceEvent } from "../domain/occurrence.ts";
import type { Database } from "./client.ts";
import { actors, events } from "./schema.ts";

/** An occurrence's history, oldest first, each event with who did it (ADR 0028). */
export async function listEvents(db: Database, occurrenceId: number): Promise<OccurrenceEvent[]> {
  const rows = await db
    .select({
      id: events.id,
      kind: events.kind,
      cause: events.cause,
      recordedAt: events.recordedAt,
      remindAt: events.remindAt,
      silencedUntil: events.silencedUntil,
      actorId: actors.id,
      actorName: actors.name,
    })
    .from(events)
    .leftJoin(actors, eq(actors.id, events.actorId))
    .where(eq(events.occurrenceId, occurrenceId))
    .orderBy(asc(events.id));
  return rows.map(toEvent);
}

interface EventRow {
  id: number;
  kind: OccurrenceEvent["kind"];
  cause: OccurrenceEvent["cause"];
  recordedAt: Date;
  remindAt: Date | null;
  silencedUntil: Date | null;
  actorId: number | null;
  actorName: string | null;
}

// The check constraints pair each time with its kind; the types say so once, here.
function toEvent({ kind, remindAt, silencedUntil, actorId, actorName, ...fields }: EventRow) {
  const event = {
    ...fields,
    actor: actorId === null || actorName === null ? null : { id: actorId, name: actorName },
  };
  if (kind === "reminder_set") {
    if (remindAt === null) {
      throw new Error(`Event ${event.id} sets a reminder without a time, despite the check`);
    }
    return { ...event, kind, remindAt, silencedUntil: null } as const;
  }
  if (kind === "silenced") {
    if (silencedUntil === null) {
      throw new Error(`Event ${event.id} silences without an end, despite the check`);
    }
    return { ...event, kind, remindAt: null, silencedUntil } as const;
  }
  return { ...event, kind, remindAt: null, silencedUntil: null } as const;
}
