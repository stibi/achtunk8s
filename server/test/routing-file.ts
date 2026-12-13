import { readConfigMapKey, writeConfigMapKey } from "../src/clients/kubernetes.ts";
import { notificationsYaml, parseNotificationsFile } from "../src/config/notifications.ts";
import type { Database } from "../src/db/client.ts";
import {
  type NotificationRouting,
  notificationConfigFrom,
} from "../src/services/notification-config.ts";
import { notificationEditingFor } from "../src/services/notification-editing.ts";
import { type KubernetesStub, startKubernetesStub } from "./kubernetes-stub.ts";

/** A routing file the server reads first, with destinations team and other. */
export const firstRouting = "routes:\n  - destination: team\n";

function parse(
  text: string,
): { ok: true; value: NotificationRouting } | { ok: false; error: string } {
  const parsed = parseNotificationsFile(text, new Set(["team", "other"]));
  return parsed.ok
    ? {
        ok: true,
        value: { ...parsed.value, formats: new Map(Object.entries(parsed.value.formats)) },
      }
    : parsed;
}

/**
 * NOTIFICATIONS_FILE mounted from a stub ConfigMap holding `firstRouting`, read once, as
 * main.ts wires it (ADR 0031). `store: false`: no NOTIFICATIONS_CONFIGMAP.
 */
export async function routingFile({
  store = true as boolean | { unavailable: string },
  onHistoryError = (error: unknown): void => {
    throw error;
  },
} = {}) {
  const kubernetes: KubernetesStub = await startKubernetesStub(firstRouting);
  let file = firstRouting;
  const configMap = {
    read: () => readConfigMapKey(kubernetes.target),
    write: (text: string, version: string) => writeConfigMapKey(kubernetes.target, text, version),
  };
  const storeOf = (option: boolean | { unavailable: string }) => {
    if (typeof option === "object") {
      return option;
    }
    return option ? configMap : null;
  };
  const config = notificationConfigFrom(
    "/etc/achtung/notifications.yaml",
    { routes: [], formats: new Map() },
    { parse, read: async () => file },
  );
  await config.reload();
  return {
    kubernetes,
    config,
    editingFor: (db: Database) =>
      notificationEditingFor(db, {
        config,
        store: storeOf(store),
        parse,
        serialize: (routing) =>
          notificationsYaml({
            formats: Object.fromEntries(routing.formats),
            routes: routing.routes,
          }),
        now: () => new Date("2026-12-13T12:00:00Z"),
        onHistoryError,
      }),
    /** What the kubelet does a minute after the ConfigMap changed. */
    sync: async () => {
      file = kubernetes.data["notifications.yaml"] ?? "";
      return config.reload();
    },
  };
}
