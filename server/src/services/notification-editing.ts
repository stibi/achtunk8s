import type { Database } from "../db/client.ts";
import {
  type ConfigVersion,
  type ConfigVersionSummary,
  findConfigVersion,
  listConfigVersions,
  recordConfigVersion,
} from "../db/notification-config-versions.ts";
import type { NotificationConfigStatus, NotificationRouting } from "./notification-config.ts";

// Saving the notification routing from the app (ADR 0031): the server checks it as at
// start, writes it into the ConfigMap the file is mounted from, uses it at once and records
// it. The app never talks to Kubernetes.

/** The ConfigMap key holding the file; main.ts wires clients/kubernetes.ts. */
export interface RoutingStore {
  readonly read: () => Promise<
    | { readonly kind: "read"; readonly text: string | null; readonly version: string }
    | { readonly kind: "failed"; readonly reason: string }
  >;
  readonly write: (
    text: string,
    version: string,
  ) => Promise<
    | { readonly kind: "written"; readonly version: string }
    | { readonly kind: "conflict" }
    | { readonly kind: "failed"; readonly reason: string }
  >;
}

type Parsed = { ok: true; value: NotificationRouting } | { ok: false; error: string };

export interface NotificationEditingOptions {
  readonly config: {
    readonly status: () => NotificationConfigStatus;
    readonly text: () => string | null;
    readonly apply: (text: string, routing: NotificationRouting) => void;
  };
  /**
   * Null without NOTIFICATIONS_CONFIGMAP, `unavailable` when it is set but can't be used
   * (e.g. no service account): read only, saying why.
   */
  readonly store: RoutingStore | { readonly unavailable: string } | null;
  /** The file's checks, as at start; main.ts passes the config's parser. */
  readonly parse: (text: string) => Parsed;
  /** The canonical YAML of a routing. */
  readonly serialize: (routing: NotificationRouting) => string;
  readonly now: () => Date;
  /** A save took effect, but its history row wasn't written. */
  readonly onHistoryError?: (error: unknown) => void;
}

/** Whether the app may save, and what a save must name as its base. */
export type Editability =
  | { readonly editable: true; readonly version: string }
  | { readonly editable: false; readonly reason: string };

/** A save's new config: from the app's editor, or YAML from its YAML tab. */
export type Draft = { readonly routing: NotificationRouting } | { readonly yaml: string };

export type SaveResult =
  | { readonly kind: "saved"; readonly version: string }
  | { readonly kind: "invalid"; readonly error: string }
  | { readonly kind: "conflict" }
  | { readonly kind: "readOnly"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

const historyLength = 200;

export function notificationEditingFor(db: Database, options: NotificationEditingOptions) {
  const { config, parse, serialize, now } = options;
  const store = options.store !== null && "read" in options.store ? options.store : null;
  const readOnly = (): string =>
    options.store !== null && "unavailable" in options.store
      ? `The server can't save into its ConfigMap: ${options.store.unavailable}.`
      : readOnlyReason(config.status().source);

  /** The draft checked as the file would be, in its canonical form. */
  function checked(
    draft: Draft,
  ): { ok: true; text: string; routing: NotificationRouting } | { ok: false; error: string } {
    const parsed = parse("yaml" in draft ? draft.yaml : serialize(draft.routing));
    if (!parsed.ok) {
      return parsed;
    }
    return { ok: true, text: serialize(parsed.value), routing: parsed.value };
  }

  return {
    /**
     * Saving needs the ConfigMap, and the server using what it holds: otherwise a change
     * made in the ConfigMap that the server hasn't read yet would be saved over unseen. An
     * invalid file is the exception: saving is how the app fixes it.
     */
    async editability(): Promise<Editability> {
      const status = config.status();
      if (store === null) {
        return { editable: false, reason: readOnly() };
      }
      const read = await store.read();
      if (read.kind === "failed") {
        return {
          editable: false,
          reason: `The server couldn't read its ConfigMap: ${read.reason}`,
        };
      }
      if (status.error === null && read.text !== config.text()) {
        return {
          editable: false,
          reason:
            "The server is still reading the latest change to its file. Try again in a minute.",
        };
      }
      return { editable: true, version: read.version };
    },

    /** The draft checked as the file would be, and the canonical text a save would write. */
    checked,

    /** The file the routing in use came from; null without one (NOTIFICATIONS, or none). */
    yaml: (): string | null => config.text(),

    async save(draft: Draft, baseVersion: string, actorId: number | null): Promise<SaveResult> {
      if (store === null) {
        return { kind: "readOnly", reason: readOnly() };
      }
      const result = checked(draft);
      if (!result.ok) {
        return { kind: "invalid", error: result.error };
      }
      const written = await store.write(result.text, baseVersion);
      if (written.kind !== "written") {
        return written;
      }
      config.apply(result.text, result.routing);
      // The save is live from here: a lost history row mustn't make it look failed.
      await recordConfigVersion(db, {
        yaml: result.text,
        origin: "app",
        actorId,
        savedAt: now(),
      }).catch((error: unknown) => options.onHistoryError?.(error));
      return { kind: "saved", version: written.version };
    },

    /** The file's text, loaded from outside the app: a new version unless it is the latest. */
    recordSeen: (text: string): Promise<boolean> =>
      recordConfigVersion(db, { yaml: text, origin: "outside", actorId: null, savedAt: now() }),

    listVersions: (): Promise<ConfigVersionSummary[]> => listConfigVersions(db, historyLength),
    getVersion: (id: number): Promise<ConfigVersion | null> => findConfigVersion(db, id),
  };
}

export type NotificationEditing = ReturnType<typeof notificationEditingFor>;

function readOnlyReason(source: NotificationConfigStatus["source"]): string {
  switch (source) {
    case "env":
      return "The routing comes from the server's NOTIFICATIONS setting: change it in the deployment.";
    case "none":
      return "The server has no routing file (NOTIFICATIONS_FILE).";
    case "file":
      return "The server doesn't know which ConfigMap holds its file (NOTIFICATIONS_CONFIGMAP).";
  }
}
