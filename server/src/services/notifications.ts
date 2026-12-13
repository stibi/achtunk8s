import type { Database } from "../db/client.ts";
import {
  type DestinationRecord,
  destinationRecords,
  type LabelValues,
  labelValues,
  pastFirings,
} from "../db/notification-activity.ts";
import {
  type PastFiring,
  type RoutingActivity,
  routingActivity,
} from "../domain/notification-activity.ts";
import type { NotificationRoute } from "../domain/notification-route.ts";
import type {
  NotificationConfigStatus,
  NotificationConfigView,
  NotificationRouting,
} from "./notification-config.ts";

/** A destination as the API shows it: its id and kind, never its URL (ADR 0030). */
export interface DestinationInfo {
  readonly id: string;
  readonly kind: "teams-webhook";
}

/** The routing as it is now, where it comes from, and the destinations it may name. */
export interface NotificationConfigReport extends NotificationRouting, NotificationConfigStatus {
  readonly destinations: readonly DestinationInfo[];
}

/**
 * How a destination is doing (ADR 0031): its latest card, the last day's counts, what is
 * queued or retrying, and whether it is held.
 */
export interface DestinationHealth extends DestinationInfo, Omit<DestinationRecord, "destination"> {
  /** Until when it gets nothing (Retry-After or pacing); null when a card may go now. */
  readonly heldUntil: Date | null;
}

/** What the routing would have posted over the window that ends now. */
export interface RoutingCheck extends RoutingActivity {
  readonly since: Date;
  readonly until: Date;
  /** The firings looked at. */
  readonly firings: number;
  /** True when the window held more firings than are looked at: the newest were. */
  readonly truncated: boolean;
}

/** The window `check` replays, and how much of it. */
const checkWindowMs = 7 * 24 * 60 * 60_000;
const maxFirings = 20_000;
const latestPerRoute = 5;
const healthWindowMs = 24 * 60 * 60_000;
const valuesPerLabel = 20;

/**
 * Reading the notification routing from the app (ADR 0031): the config as the server uses
 * it, each destination's health, and what the routes would have sent lately.
 */
export function notificationServicesFor(
  db: Database,
  config: NotificationConfigView,
  destinations: readonly DestinationInfo[],
  heldUntil: (destination: string) => Date | null,
  now: () => Date,
) {
  return {
    getConfig: (): NotificationConfigReport => ({
      ...config.current(),
      ...config.status(),
      destinations,
    }),
    listDestinations: async (): Promise<DestinationHealth[]> => {
      const records = await destinationRecords(db, new Date(now().getTime() - healthWindowMs));
      return destinations.map((destination) => {
        const record = records.get(destination.id);
        return {
          ...destination,
          last: record?.last ?? null,
          sent: record?.sent ?? 0,
          failed: record?.failed ?? 0,
          skipped: record?.skipped ?? 0,
          pending: record?.pending ?? 0,
          retrying: record?.retrying ?? 0,
          retryOutcome: record?.retryOutcome ?? null,
          heldUntil: heldUntil(destination.id),
        };
      });
    },
    /** The labels of recent alerts, for writing a route in the app. */
    labels: (): Promise<LabelValues[]> =>
      labelValues(db, new Date(now().getTime() - checkWindowMs), valuesPerLabel),
    /** What `routes` (the ones in use by default) would have posted over the window. */
    check: async (
      routes: readonly NotificationRoute[] = config.current().routes,
    ): Promise<RoutingCheck> => {
      const until = now();
      const since = new Date(until.getTime() - checkWindowMs);
      // One more than looked at, to tell a full window from one that happens to fit.
      const firings: PastFiring[] = await pastFirings(db, since, maxFirings + 1);
      const looked = firings.slice(0, maxFirings);
      return {
        ...routingActivity(routes, looked, latestPerRoute),
        since,
        until,
        firings: looked.length,
        truncated: firings.length > maxFirings,
      };
    },
  };
}

export type NotificationServices = ReturnType<typeof notificationServicesFor>;
