import { and, asc, count, eq, getTableColumns, gt, max, type SQL, sql } from "drizzle-orm";
import type { EventKind } from "../domain/occurrence.ts";
import type { Database } from "./client.ts";
import { channels, events, occurrences, reminders } from "./schema.ts";

// What an occurrence is for one person (ADR 0028). Reminders are personal: an occurrence's
// `remindAt` is the viewer's reminder (or everyone's), and when one of theirs came due,
// its `lastEventAt` is that time for them, and `lastEventKind` is `reminded`, so it
// resurfaces in their lists only. Everyone else sees the shared values.

/** The viewer's actor id; null: anonymous, while sign-in is optional. */
export type ViewerId = number | null;

/** When the viewer's latest reminder on the occurrence came due, or null. */
function remindedAt(viewer: ViewerId): SQL<Date | null> {
  return viewer === null
    ? sql`null::timestamptz`
    : sql`(select max(e.recorded_at) from events e
        where e.occurrence_id = ${occurrences.id} and e.kind = 'reminded'
        and e.actor_id = ${viewer})`;
}

/** An occurrence's columns, with its channel's names, as the viewer sees them. */
export function occurrenceColumns(viewer: ViewerId) {
  const reminded = remindedAt(viewer);
  return {
    ...getTableColumns(occurrences),
    instance: channels.instance,
    channel: channels.slug,
    // greatest() leaves out a null.
    lastEventAt: sql<Date>`greatest(${occurrences.lastEventAt}, ${reminded})`.mapWith(
      occurrences.lastEventAt,
    ),
    lastEventKind: sql<EventKind>`case when ${reminded} > ${occurrences.lastEventAt}
      then 'reminded'::event_kind else ${occurrences.lastEventKind} end`.mapWith(
      occurrences.lastEventKind,
    ),
    remindAt: sql<Date | null>`(select min(r.remind_at) from reminders r
      where r.occurrence_id = ${occurrences.id}
      and (r.actor_id is null ${viewer === null ? sql`` : sql`or r.actor_id = ${viewer}`}))`.mapWith(
      reminders.remindAt,
    ),
  };
}

/**
 * The occurrences the viewer's own reminders lifted: one came due after the occurrence's
 * last shared news. Few: one goes from the set with the next news about it.
 */
export async function liftedFor(
  db: Database,
  viewer: ViewerId,
): Promise<{ id: number; channelId: number; at: Date }[]> {
  if (viewer === null) {
    return [];
  }
  const at = max(events.recordedAt);
  const rows = await db
    .select({ id: occurrences.id, channelId: occurrences.channelId, at })
    .from(events)
    .innerJoin(occurrences, eq(occurrences.id, events.occurrenceId))
    .where(and(eq(events.kind, "reminded"), eq(events.actorId, viewer)))
    .groupBy(occurrences.id)
    .having(gt(at, occurrences.lastEventAt));
  return rows.flatMap((row) => (row.at === null ? [] : [{ ...row, at: new Date(row.at) }]));
}

/** A place in a list, newest change first. */
interface Position {
  readonly lastEventAt: Date;
  readonly id: number;
}

const newerFirst = (a: Position, b: Position) =>
  b.lastEventAt.getTime() - a.lastEventAt.getTime() || b.id - a.id;

/** Whether `row` comes after `after`, newest first: it is older, or as old with a lower id. */
const before = (row: Position, after: Position | null) =>
  after === null || newerFirst(after, row) < 0;

/**
 * One page of a list in the viewer's order (plan, section 4): `range` holds the next rows
 * in the shared order, read `lifted` rows more than the page, and `lifted` the viewer's
 * lifted occurrences matching the same filters. Rows already listed above `after` at
 * their lifted place are dropped, so each occurrence is listed once.
 */
export function mergePage<T extends Position>(
  range: readonly T[],
  lifted: readonly T[],
  after: Position | null,
  limit: number,
): T[] {
  const byId = new Map([...range, ...lifted].map((row) => [row.id, row]));
  return [...byId.values()]
    .filter((row) => before(row, after))
    .sort(newerFirst)
    .slice(0, limit);
}

/** Channels with their firing count and latest event, which the viewer's reminders lift. */
export async function listChannelOverviews(db: Database, viewer: ViewerId) {
  const [rows, lifted] = await Promise.all([
    db
      .select({
        id: channels.id,
        instance: channels.instance,
        slug: channels.slug,
        firing: count(sql`case when ${occurrences.status} = 'firing' then 1 end`),
        lastEventAt: max(occurrences.lastEventAt),
      })
      .from(channels)
      .leftJoin(occurrences, eq(occurrences.channelId, channels.id))
      .groupBy(channels.id)
      .orderBy(asc(channels.instance), asc(channels.slug)),
    liftedFor(db, viewer),
  ]);
  return rows.map(({ id, lastEventAt, ...channel }) => {
    const times = [lastEventAt, ...lifted.filter((o) => o.channelId === id).map((o) => o.at)];
    const latest = times.flatMap((time) => (time === null ? [] : [new Date(time).getTime()]));
    return { ...channel, lastEventAt: latest.length === 0 ? null : new Date(Math.max(...latest)) };
  });
}
