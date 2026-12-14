import { readFile } from "node:fs/promises";
import { readConfigMapKey, writeConfigMapKey } from "./clients/kubernetes.ts";
import { notificationsYaml, parseNotificationsFile } from "./config/notifications.ts";
import { loadConfig } from "./config.ts";
import { openDatabase, ping } from "./db/client.ts";
import { migrateDatabase } from "./db/migrate.ts";
import { buildApp } from "./http/app.ts";
import { changesFeed } from "./services/changes.ts";
import { deliveriesFrom } from "./services/deliveries.ts";
import { alertmanagerAlertsFrom } from "./services/home.ts";
import { identityFor } from "./services/identity.ts";
import { servicesFor } from "./services/index.ts";
import { irmHeartbeatsFrom } from "./services/irm-heartbeats.ts";
import { metricsFrom } from "./services/metrics.ts";
import {
  type NotificationRouting,
  notificationConfigFrom,
} from "./services/notification-config.ts";
import { notificationEditingFor, type RoutingStore } from "./services/notification-editing.ts";
import { reconcilerFor } from "./services/reconcile.ts";
import { silencesFrom } from "./services/silences.ts";
import { alertmanagerSource } from "./sources/alertmanager/index.ts";

const config = loadConfig();
const { pool, db } = openDatabase(config.databaseUrl);
const silences = silencesFrom(config.alertmanagers, {
  // Reads go on without that instance's silences; the client sees no silence.
  onReadError: (instance, error) =>
    app.log.warn({ instance, err: error }, "could not read silences from Alertmanager"),
});
const alerts = alertmanagerAlertsFrom(config.alertmanagers, {
  // The home view shows the instance as unreachable, with its last alerts if any.
  onReadError: (instance, error) =>
    app.log.warn({ instance, err: error }, "could not read alerts from Alertmanager"),
});
const heartbeats = irmHeartbeatsFrom(
  config.irm,
  new Map(
    [...config.alertmanagers].flatMap(([instance, { irmIntegrationId }]) =>
      irmIntegrationId === null ? [] : [[instance, irmIntegrationId] as const],
    ),
  ),
  {
    // The home view shows the heartbeat as unknown, or its last status, with the error.
    onReadError: (integrationId, error) =>
      app.log.warn({ integrationId, err: error }, "could not read heartbeats from Grafana IRM"),
  },
);
const metrics = metricsFrom(config.metrics, {
  // The client shows the graph's error; the message names no host or credential.
  onReadError: (instance, error) =>
    app.log.warn({ instance, err: error }, "could not read metrics"),
});
const changes = changesFeed();
const { destinations, file: notificationsFile } = config.notifications;
// Routes and formats: fixed from NOTIFICATIONS, or reread from NOTIFICATIONS_FILE (ADR 0031).
const destinationIds = new Set(destinations.keys());
function parseRouting(
  text: string,
): { ok: true; value: NotificationRouting } | { ok: false; error: string } {
  const parsed = parseNotificationsFile(text, destinationIds);
  return parsed.ok
    ? {
        ok: true,
        value: { ...parsed.value, formats: new Map(Object.entries(parsed.value.formats)) },
      }
    : parsed;
}
const notificationConfig = notificationConfigFrom(notificationsFile, config.notifications, {
  parse: parseRouting,
});
/** Why the routing can't be saved despite NOTIFICATIONS_CONFIGMAP; logged at start. */
let storeProblem: string | null = null;

// Saving it from the app into its ConfigMap (ADR 0031), with the pod's service account.
const notificationEditing = notificationEditingFor(db, {
  config: notificationConfig,
  store: await routingStore(),
  parse: parseRouting,
  serialize: (routing) =>
    notificationsYaml({ formats: Object.fromEntries(routing.formats), routes: routing.routes }),
  now: () => new Date(),
  onHistoryError: (error) =>
    app.log.error({ err: error }, "notification routing saved, but not recorded in its history"),
});
// Posts the queued chat notifications (ADR 0030); the sweep runs below. Made here because
// the app shows which destinations it holds back.
const deliveries = deliveriesFrom(db, {
  destinations,
  formats: () => notificationConfig.current().formats,
});
const notifications = {
  config: notificationConfig,
  // Ids and kinds only: a URL is a credential and never leaves the server.
  destinations: [...destinations].map(([id, { kind }]) => ({ id, kind })),
  heldUntil: deliveries.heldUntil,
  sendTest: deliveries.sendTest,
  editing: notificationEditing,
};
const services = servicesFor(db, {
  silences,
  alerts,
  heartbeats,
  changes,
  metrics,
  notifications,
});
const identity = identityFor(db);
const app = buildApp({
  logLevel: config.logLevel,
  sources: [alertmanagerSource],
  services,
  signIn: { identity, required: config.authRequired },
  checkReady: () => ping(pool),
  handlers: { tokens: config.handlerTokens },
});

/**
 * Runs `task` every `everyMs`, one run at a time: a slow one delays the next rather than
 * overlapping it. A failure is logged and the next run goes ahead.
 */
function repeat(everyMs: number, task: () => Promise<void>, failure: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  const schedule = (delayMs: number) => {
    if (!stopped) {
      timer = setTimeout(() => {
        running = run();
      }, delayMs);
    }
  };
  const run = async () => {
    try {
      await task();
    } catch (error) {
      app.log.error({ err: error }, failure);
    }
    schedule(everyMs);
  };
  return {
    /** The first run comes after `delayMs`. */
    start: schedule,
    /** Waits for a run in progress, so the pool doesn't close under it. */
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}

// Resolves what is gone from its Alertmanager (ADR 0014).
const reconciler = reconcilerFor(db, alerts, changes);
const reconcileEveryMs = 60_000;
const reconciling = repeat(
  reconcileEveryMs,
  async () => {
    const { resolved } = await reconciler.run();
    if (resolved.length > 0) {
      app.log.info({ occurrences: resolved }, "resolved occurrences gone from Alertmanager");
    }
  },
  "could not resolve occurrences gone from Alertmanager",
);

// Resurfaces the occurrences whose reminder came due (ADR 0025), within half a minute.
// The query is an index range scan, cheap when nothing is due.
const remindEveryMs = 30_000;
const reminding = repeat(
  remindEveryMs,
  async () => {
    const reminded = await services.remindDue();
    if (reminded.length > 0) {
      app.log.info({ occurrences: reminded }, "reminded of occurrences");
    }
  },
  "could not remind of occurrences",
);

// Posts the queued chat notifications (ADR 0030), within a few seconds of their event.
// Logged by destination id; a URL is a credential and never appears.
const deliverEveryMs = 5_000;
const delivering = repeat(
  deliverEveryMs,
  async () => {
    for (const result of await deliveries.sweep()) {
      if (result.status === "sent" || result.status === "skipped") {
        app.log.info(result, `notification ${result.status}`);
      } else if (result.status === "retry") {
        app.log.warn(result, "notification attempt failed, will retry");
      } else {
        app.log.error(result, "notification failed");
      }
    }
  },
  "could not send notifications",
);

// Applies a change to NOTIFICATIONS_FILE, e.g. a ConfigMap the kubelet updated (ADR 0031).
// Read and compared by content: the kubelet swaps a symlink, which file watchers miss.
async function reloadNotifications(): Promise<void> {
  const result = await notificationConfig.reload();
  if (result?.status === "loaded") {
    const { routes: routeCount, formats: formatCount } = result;
    app.log.info(
      { file: notificationsFile, routes: routeCount, formats: formatCount },
      "notification routes loaded",
    );
    // A change made outside the app (or the first file) goes into the history.
    unrecorded = result.text;
  } else if (result?.status === "invalid") {
    app.log.error(
      { file: notificationsFile, reason: result.error },
      result.keeping === "last"
        ? "notification routes invalid, keeping the last good ones"
        : "notification routes invalid, sending no notifications until they are fixed",
    );
  }
  await recordUnrecorded();
}
// The file text loaded last, until it is in the history; retried on every reload.
let unrecorded: string | null = null;
async function recordUnrecorded(): Promise<void> {
  if (unrecorded === null) {
    return;
  }
  try {
    await notificationEditing.recordSeen(unrecorded);
    unrecorded = null;
  } catch (error) {
    app.log.error({ err: error }, "could not record the notification routes in their history");
  }
}
const reloadNotificationsEveryMs = 10_000;
const reloadingNotifications = repeat(
  reloadNotificationsEveryMs,
  reloadNotifications,
  "could not reload notification routes",
);

// Records the handovers the clock ended and forgets handlers long gone (ADR 0022).
const sweepEveryMs = 60_000;
const sweeping = repeat(
  sweepEveryMs,
  () => services.handovers.sweep(),
  "could not sweep handovers",
);

// An idle connection that breaks must not crash the process; the pool reconnects.
pool.on("error", (error) => app.log.error({ err: error }, "database connection failed"));

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  app.log.info({ signal }, "shutting down");
  await Promise.all([
    reconciling.stop(),
    reminding.stop(),
    delivering.stop(),
    sweeping.stop(),
    reloadingNotifications.stop(),
  ]);
  await app.close();
  await pool.end();
}

process.once("SIGTERM", (signal) => void shutdown(signal));
process.once("SIGINT", (signal) => void shutdown(signal));

await migrateDatabase(pool);
app.log.info("database migrated");
if (!config.authRequired) {
  app.log.warn(
    "AUTH_REQUIRED=false: anyone who reaches the server can read and act without signing in. Only for moving to sign-in (ADR 0028)",
  );
} else if (!(await identity.hasPeople())) {
  app.log.warn(
    "Nobody can sign in yet. Make the first invite code in the server's container: node src/admin.ts invite",
  );
}
if (storeProblem !== null) {
  app.log.error({ reason: storeProblem }, "notification routing can't be saved from the app");
}
// Before the first notification arrives, so it is routed by the file.
await reloadNotifications();
await app.listen({ host: config.host, port: config.port });
reconciling.start(reconcileEveryMs);
// At once: what came due while the server was down resurfaces now.
reminding.start(0);
// At once too: what was queued before a restart goes out now.
delivering.start(0);
sweeping.start(sweepEveryMs);
reloadingNotifications.start(reloadNotificationsEveryMs);

/**
 * The ConfigMap the routing file is mounted from, through the Kubernetes API (ADR 0031);
 * null without NOTIFICATIONS_CONFIGMAP, or without a service account: the app shows the
 * routing read only then.
 */
async function routingStore(): Promise<RoutingStore | { unavailable: string } | null> {
  const target = config.notifications.configMap;
  if (target === null) {
    return null;
  }
  const account = "/var/run/secrets/kubernetes.io/serviceaccount";
  try {
    const key = {
      ...target,
      namespace: (await readFile(`${account}/namespace`, "utf8")).trim(),
      ca: await readFile(`${account}/ca.crt`, "utf8"),
      // A projected token rotates: read for every call.
      token: () => readFile(`${account}/token`, "utf8"),
    };
    return {
      read: () => readConfigMapKey(key),
      write: (text, version) => writeConfigMapKey(key, text, version),
    };
  } catch (error) {
    storeProblem = `no service account in ${account} (${(error as NodeJS.ErrnoException).code ?? "unreadable"})`;
    return { unavailable: storeProblem };
  }
}
