import type { Database } from "../db/client.ts";
import type { Viewer } from "../domain/identity.ts";
import {
  type AlertmanagerSilenceRequest,
  silenceAlertmanagerAlerts,
} from "./alertmanager-silences.ts";
import type { ChangeKind, Changes } from "./changes.ts";
import { handoverServicesFor } from "./handover-services.ts";
import { type AlertmanagerAlerts, getHome, listAlertmanagerAlerts } from "./home.ts";
import {
  getOccurrence,
  listAllOccurrences,
  listChannelOccurrences,
  listChannels,
} from "./inbox.ts";
import { ingestNotification } from "./ingest.ts";
import type { IrmHeartbeats } from "./irm-heartbeats.ts";
import { getOccurrenceGraph, type Metrics } from "./metrics.ts";
import type { NotificationConfigView } from "./notification-config.ts";
import { type NotificationEditing, notificationEditingFor } from "./notification-editing.ts";
import { type DestinationInfo, notificationServicesFor } from "./notifications.ts";
import { cancelOccurrenceReminder, remindDue, setOccurrenceReminder } from "./reminders.ts";
import { getIgnoredAlertNames, setIgnoredAlertNames } from "./settings.ts";
import { type Silences, silenceOccurrence, unsilenceOccurrence } from "./silences.ts";

/**
 * Every use case bound to one database, the instances' Alertmanagers and metrics backends,
 * and Grafana IRM: what src/http needs to serve requests. Each change is published to `changes` (ADR 0019).
 * Ingest queues the chat notifications the routes pick (ADR 0030), as they are at the time
 * (ADR 0031); none by default.
 */
export function servicesFor(
  db: Database,
  monitors: {
    readonly silences: Silences;
    readonly alerts: AlertmanagerAlerts;
    readonly heartbeats: IrmHeartbeats;
    readonly changes: Changes;
    readonly metrics: Metrics;
    /** Chat notifications (ADR 0030, 0031); no routes and no destinations by default. */
    readonly notifications?: NotificationMonitors;
  },
  now: () => Date = () => new Date(),
) {
  const { silences, alerts, heartbeats, changes, metrics } = monitors;
  const notifications = monitors.notifications ?? noNotifications;
  // Published whatever the result: a failed silence is a result too, and Alertmanager may
  // have taken part of it. A thrown error changed nothing to tell about.
  const changing = async <T>(kind: ChangeKind, change: Promise<T>) => {
    const result = await change;
    changes.publish(kind);
    return result;
  };
  return {
    changes,
    // Handing alerts over to plugins (ADR 0022). Each publishes its own changes.
    // A handler reads the alert as nobody, and learns nobody's name: no one's reminders,
    // and the history without who did what (ADR 0028).
    handovers: handoverServicesFor(db, changes, now, async (id) => {
      const detail = await getOccurrence(db, silences, metrics, null, id);
      return detail === null
        ? null
        : { ...detail, events: detail.events.map((event) => ({ ...event, actor: null })) };
    }),
    ingest: (notification: Parameters<typeof ingestNotification>[1]) =>
      changing(
        "occurrences",
        ingestNotification(db, notification, notifications.config.current().routes),
      ),
    // Reads are as `viewer` sees them, changes record who made them (ADR 0028).
    listChannels: (viewer: Viewer) => listChannels(db, viewer),
    listChannelOccurrences: (
      ...args: DropFirst<DropFirst<Parameters<typeof listChannelOccurrences>>>
    ) => listChannelOccurrences(db, silences, ...args),
    listOccurrences: (viewer: Viewer, filter: Parameters<typeof listAllOccurrences>[3]) =>
      listAllOccurrences(db, silences, viewer, filter),
    getOccurrence: (viewer: Viewer, id: number) => getOccurrence(db, silences, metrics, viewer, id),
    getOccurrenceGraph: (id: number, panel: Parameters<typeof getOccurrenceGraph>[3]) =>
      getOccurrenceGraph(db, metrics, id, panel),
    silenceOccurrence: (viewer: Viewer, id: number, durationSeconds: number) =>
      changing("silences", silenceOccurrence(db, silences, viewer, id, durationSeconds, now())),
    unsilenceOccurrence: (viewer: Viewer, id: number) =>
      changing("silences", unsilenceOccurrence(db, silences, viewer, id, now())),
    setOccurrenceReminder: (viewer: Viewer, id: number, remindAt: Date) =>
      changing("occurrences", setOccurrenceReminder(db, silences, viewer, id, remindAt, now())),
    cancelOccurrenceReminder: (viewer: Viewer, id: number) =>
      changing("occurrences", cancelOccurrenceReminder(db, silences, viewer, id, now())),
    /** The sweep main.ts runs. Published when a reminder came due: that is news. */
    remindDue: async () => {
      const reminded: number[] = [];
      try {
        return await remindDue(db, now, reminded);
      } finally {
        // Also when the sweep failed after some came due: those are resurfaced.
        if (reminded.length > 0) {
          changes.publish("occurrences");
        }
      }
    },
    silenceAlertmanagerAlerts: (viewer: Viewer, request: AlertmanagerSilenceRequest) =>
      changing(
        "silences",
        silenceAlertmanagerAlerts(db, { silences, alerts }, viewer, request, now()),
      ),
    getHome: (viewer: Viewer) => getHome(db, silences, alerts, heartbeats, viewer, now()),
    listAlertmanagerAlerts: (instance: string) =>
      listAlertmanagerAlerts(db, silences, alerts, instance),
    getIgnoredAlertNames: () => getIgnoredAlertNames(db),
    setIgnoredAlertNames: (names: readonly string[]) =>
      changing("settings", setIgnoredAlertNames(db, names, now())),
    // Reading the notification routing (ADR 0031).
    notifications: notificationServicesFor(
      db,
      notifications.config,
      notifications.destinations,
      notifications.heldUntil,
      now,
    ),
    // Saving it and its history (ADR 0031); read only unless main.ts wires the ConfigMap.
    notificationEditing: notifications.editing ?? readOnlyEditing(db, notifications, now),
  };
}

/** The notification routing as it is now, the destinations (never their URLs), and pacing. */
export interface NotificationMonitors {
  readonly config: NotificationConfigView;
  readonly destinations: readonly DestinationInfo[];
  /** Until when a destination gets nothing; the delivery sweep knows. */
  readonly heldUntil: (destination: string) => Date | null;
  /** Saving the routing from the app; read only when absent. */
  readonly editing?: NotificationEditing;
}

/** Saving that never can: without a routing file to save into. */
function readOnlyEditing(db: Database, notifications: NotificationMonitors, now: () => Date) {
  return notificationEditingFor(db, {
    config: { ...notifications.config, text: () => null, apply: () => undefined },
    store: null,
    parse: () => ({ ok: false, error: "no routing file" }),
    serialize: () => "",
    now,
  });
}

const noNotifications: NotificationMonitors = {
  config: {
    current: () => ({ routes: [], formats: new Map() }),
    status: () => ({ source: "none", error: null }),
  },
  destinations: [],
  heldUntil: () => null,
};

type DropFirst<T extends readonly unknown[]> = T extends readonly [unknown, ...infer Rest]
  ? Rest
  : never;
