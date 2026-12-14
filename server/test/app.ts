import type { FastifyInstance } from "fastify";
import { onTestFinished } from "vitest";
import type { AlertmanagerEndpoint } from "../src/clients/alertmanager.ts";
import type { IrmEndpoint } from "../src/clients/irm.ts";
import type { Database } from "../src/db/client.ts";
import { buildApp, type Services } from "../src/http/app.ts";
import type { SignIn } from "../src/http/auth.ts";
import type { EventStreamOptions } from "../src/http/events.ts";
import type { HandlerApiOptions } from "../src/http/handler-api.ts";
import { changesFeed } from "../src/services/changes.ts";
import { type AlertmanagerAlertsOptions, alertmanagerAlertsFrom } from "../src/services/home.ts";
import { type Identity, identityFor } from "../src/services/identity.ts";
import { type NotificationMonitors, servicesFor } from "../src/services/index.ts";
import { type IrmHeartbeatsOptions, irmHeartbeatsFrom } from "../src/services/irm-heartbeats.ts";
import { type MetricsBackend, type MetricsOptions, metricsFrom } from "../src/services/metrics.ts";
import type { NotificationEditing } from "../src/services/notification-editing.ts";
import { type Reconciler, reconcilerFor } from "../src/services/reconcile.ts";
import { type SilencesOptions, silencesFrom } from "../src/services/silences.ts";
import { alertmanagerSource } from "../src/sources/alertmanager/index.ts";
import { createTestDatabase } from "./database.ts";

const unused = () => Promise.reject(new Error("this test uses no services"));

/** For tests that never sign anyone in (health checks, the OpenAPI document). */
export const unusedSignIn: SignIn = {
  identity: {
    authenticate: unused,
    enrol: unused,
    device: unused,
    devices: unused,
    revokeDevice: unused,
    invite: unused,
    isDeviceValid: unused,
    hasPeople: unused,
    admin: { invite: unused, list: unused, revokeDevice: unused },
  },
  required: true,
};

/** For tests that never reach a service (health checks, the OpenAPI document). */
export const unusedServices: Services = {
  changes: changesFeed(),
  handovers: {
    of: unused,
    create: unused,
    cancel: unused,
    get: unused,
    list: unused,
    register: unused,
    remove: unused,
    claim: unused,
    progress: unused,
    answer: unused,
  },
  ingest: unused,
  listChannels: unused,
  listChannelOccurrences: unused,
  listOccurrences: unused,
  getOccurrence: unused,
  getOccurrenceGraph: unused,
  silenceOccurrence: unused,
  unsilenceOccurrence: unused,
  setOccurrenceReminder: unused,
  cancelOccurrenceReminder: unused,
  silenceAlertmanagerAlerts: unused,
  getHome: unused,
  listAlertmanagerAlerts: unused,
  getIgnoredAlertNames: unused,
  setIgnoredAlertNames: unused,
  notifications: {
    getConfig: () => {
      throw new Error("this test uses no services");
    },
    listDestinations: unused,
    labels: unused,
    preview: unused,
    sendTest: unused,
    check: unused,
  },
  notificationEditing: {
    editability: unused,
    yaml: () => null,
    checked: () => {
      throw new Error("this test uses no services");
    },
    save: unused,
    recordSeen: unused,
    listVersions: unused,
    getVersion: unused,
  },
};

export interface TestAppOptions {
  /** Log lines at warn and above. */
  readonly logLines?: Record<string, unknown>[];
  /** Each instance's Alertmanager, e.g. a stub (test/alertmanager-stub.ts). None by default. */
  readonly alertmanagers?: Readonly<Record<string, AlertmanagerEndpoint>>;
  readonly silences?: SilencesOptions;
  readonly alerts?: AlertmanagerAlertsOptions;
  /** Grafana IRM, e.g. a stub (test/irm-stub.ts), and each instance's integration ID. None by default. */
  readonly irm?: {
    /** Null: integrations configured, but not IRM itself. */
    readonly endpoint: IrmEndpoint | null;
    readonly integrations: Readonly<Record<string, string>>;
    readonly options?: IrmHeartbeatsOptions;
  };
  /** Each instance's metrics backend, e.g. a stub (test/prometheus-stub.ts). None by default. */
  readonly metrics?: Readonly<Record<string, MetricsBackend>>;
  readonly metricsOptions?: MetricsOptions;
  /** The change stream's timing and limit. */
  readonly events?: EventStreamOptions;
  /** The handler API's tokens and claim waits; no tokens by default. */
  readonly handlers?: HandlerApiOptions;
  /** The clock of the services themselves, e.g. the home view's last 24 hours. */
  readonly now?: () => Date;
  /**
   * Whether client routes need a signed-in device (ADR 0028). Off by default, so tests of
   * other features make anonymous requests, as during the rollout.
   */
  readonly authRequired?: boolean;
  /** Chat notifications: the routing as it is at each call, the destinations, pacing. */
  readonly notifications?: NotificationMonitors;
  /** Saving the routing (ADR 0031), made on the test database; read only by default. */
  readonly notificationEditing?: (db: Database) => NotificationEditing;
}

/** The real app on a fresh test database. */
export async function appWithDatabase(options: TestAppOptions = {}): Promise<{
  app: FastifyInstance;
  db: Database;
  services: ReturnType<typeof servicesFor>;
  /** Signs people in: `signIn(app, identity)` in test/sign-in.ts. */
  identity: Identity;
  reconciler: Reconciler;
  /** The due-reminder sweep main.ts runs (ADR 0025), on the services' clock. */
  remindDue: () => Promise<number[]>;
}> {
  const logLines = options.logLines ?? [];
  const { db } = await createTestDatabase();
  const endpoints = new Map(Object.entries(options.alertmanagers ?? {}));
  const alerts = alertmanagerAlertsFrom(endpoints, options.alerts);
  const changes = changesFeed();
  const services = servicesFor(
    db,
    {
      silences: silencesFrom(endpoints, options.silences),
      alerts,
      heartbeats: irmHeartbeatsFrom(
        options.irm?.endpoint ?? null,
        new Map(Object.entries(options.irm?.integrations ?? {})),
        options.irm?.options,
      ),
      changes,
      metrics: metricsFrom(new Map(Object.entries(options.metrics ?? {})), {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...options.metricsOptions,
      }),
      ...(options.notifications === undefined
        ? {}
        : {
            notifications: {
              ...options.notifications,
              ...(options.notificationEditing === undefined
                ? {}
                : { editing: options.notificationEditing(db) }),
            },
          }),
    },
    options.now,
  );
  const identity = identityFor(db, options.now);
  const app = buildApp({
    signIn: { identity, required: options.authRequired ?? false },
    logLevel: "warn",
    logStream: { write: (line) => logLines.push(JSON.parse(line) as Record<string, unknown>) },
    sources: [alertmanagerSource],
    services,
    checkReady: async () => {},
    ...(options.events === undefined ? {} : { events: options.events }),
    ...(options.handlers === undefined ? {} : { handlers: options.handlers }),
  });
  onTestFinished(() => app.close());
  return {
    app,
    db,
    services,
    identity,
    reconciler: reconcilerFor(db, alerts, changes, options.now),
    remindDue: services.remindDue,
  };
}
