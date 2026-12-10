import type { Database, Transaction } from "../db/client.ts";
import { queueDeliveries } from "../db/deliveries.ts";
import {
  findOrCreateChannel,
  insertOccurrence,
  lockOccurrence,
  type OccurrenceKey,
  recordEvent,
  updateOccurrence,
} from "../db/occurrences.ts";
import { findInstancesWithChannel } from "../db/queries.ts";
import type { IncomingAlert } from "../domain/alert.ts";
import { type ChannelAddress, type ChannelRef, resolveChannel } from "../domain/channel.ts";
import { deliveriesFor, type NotificationRoute } from "../domain/notification-route.ts";
import { type ChangeKind, eventFor } from "../domain/occurrence.ts";

/** One webhook delivery from a source, already parsed into domain alerts. */
export interface Notification {
  readonly source: string;
  readonly channel: ChannelAddress;
  readonly alerts: readonly IncomingAlert[];
  /** The sender's name for what sent it, e.g. Alertmanager's receiver (SourceAdapter). */
  readonly receiver: string | null;
  readonly receivedAt: Date;
}

export interface IngestSummary {
  readonly alerts: number;
  /** Occurrences that started firing, or fired again, because of this notification. */
  readonly new: number;
  readonly resolved: number;
}

/**
 * Stores a notification in one transaction. Idempotent: delivering the same notification
 * again updates the stored occurrences and counts nothing as new. A repeat records a
 * `resent` event only once the occurrence has been quiet for an hour (ADR 0009). Each event
 * queues the chat notifications `routes` pick for it, in the same transaction (ADR 0030),
 * so a repeat, which records no event, posts nothing.
 */
export function ingestNotification(
  db: Database,
  notification: Notification,
  routes: readonly NotificationRoute[] = [],
): Promise<IngestSummary> {
  return db.transaction(async (tx) => {
    const now = notification.receivedAt;
    const address = notification.channel;
    const instances =
      address.instance === null ? await findInstancesWithChannel(tx, address.slug) : [];
    const channel = resolveChannel(address, instances);
    const channelId = await findOrCreateChannel(tx, channel, notification.receiver, now);
    const recorded: (ChangeKind | null)[] = [];
    // Sequential on purpose: one transaction, and a fixed lock order (see inLockOrder).
    for (const alert of inLockOrder(notification.alerts)) {
      const key = { channelId, source: notification.source, alert };
      const kind = await ingestAlert(tx, key, now);
      if (kind !== null) {
        await queue(tx, routes, channel, alert, kind, now);
      }
      recorded.push(kind?.kind ?? null);
    }
    return {
      alerts: notification.alerts.length,
      new: recorded.filter((kind) => kind === "fired" || kind === "reopened").length,
      resolved: recorded.filter((kind) => kind === "resolved").length,
    };
  });
}

/** The event a notification recorded for one alert. */
interface Recorded {
  readonly kind: Exclude<ChangeKind, "reminded">;
  readonly occurrenceId: number;
  readonly eventId: number;
}

async function ingestAlert(
  tx: Transaction,
  key: OccurrenceKey,
  now: Date,
): Promise<Recorded | null> {
  const insertedId = await insertOccurrence(tx, key, now);
  if (insertedId !== null) {
    return record(tx, insertedId, eventFor(null, key.alert.status, now), now);
  }
  const current = await lockOccurrence(tx, key);
  await updateOccurrence(tx, current.id, key.alert, now);
  return record(tx, current.id, eventFor(current, key.alert.status, now), now);
}

async function record(
  tx: Transaction,
  occurrenceId: number,
  kind: Recorded["kind"] | null,
  now: Date,
): Promise<Recorded | null> {
  if (kind === null) {
    return null;
  }
  return { kind, occurrenceId, eventId: await recordEvent(tx, occurrenceId, kind, now) };
}

function queue(
  tx: Transaction,
  routes: readonly NotificationRoute[],
  channel: ChannelRef,
  alert: IncomingAlert,
  { kind, occurrenceId, eventId }: Recorded,
  now: Date,
): Promise<void> {
  const routed = {
    ...channel,
    channel: channel.slug,
    labels: alert.labels,
    severity: alert.severity,
  };
  return queueDeliveries(tx, occurrenceId, eventId, deliveriesFor(routes, routed, kind), now);
}

// Two notifications touching the same occurrences lock them in the same order, so
// concurrent deliveries (e.g. from an Alertmanager HA pair) wait instead of deadlocking.
function inLockOrder(alerts: readonly IncomingAlert[]): IncomingAlert[] {
  return alerts.toSorted(
    (a, b) => a.sourceKey.localeCompare(b.sourceKey) || a.startsAt.getTime() - b.startsAt.getTime(),
  );
}
