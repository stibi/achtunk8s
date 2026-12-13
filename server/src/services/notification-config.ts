import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { FormatOverrides } from "../domain/notification-message.ts";
import type { NotificationRoute } from "../domain/notification-route.ts";

/** Which alerts go where and how they read (ADR 0030): what ingest and the sweep use. */
export interface NotificationRouting {
  readonly routes: readonly NotificationRoute[];
  readonly formats: ReadonlyMap<string, FormatOverrides>;
}

type Parsed = { ok: true; value: NotificationRouting } | { ok: false; error: string };

/** What happened when the file was read; nothing when it hadn't changed. */
export type ReloadResult =
  | {
      readonly status: "loaded";
      readonly routes: number;
      readonly formats: number;
      /** The file's text, now in use. */
      readonly text: string;
    }
  | { readonly status: "invalid"; readonly error: string; readonly keeping: "last" | "none" };

export interface NotificationConfigOptions {
  /** Checks the file's text as at start; main.ts passes the config's parser. */
  readonly parse: (text: string) => Parsed;
  readonly read?: (path: string) => Promise<string>;
  /** Milliseconds since the epoch; for how long a saved-over file is ignored. */
  readonly now?: () => number;
}

/** Where the routing comes from, and why the file isn't used now, if it isn't. */
export interface NotificationConfigStatus {
  /** file: NOTIFICATIONS_FILE; env: NOTIFICATIONS; none: neither is set. */
  readonly source: "file" | "env" | "none";
  /** The file's current problem; null when it loaded, or without a file. */
  readonly error: string | null;
}

const none: NotificationRouting = { routes: [], formats: new Map() };

/**
 * Routing that comes from `file` and changes with it (ADR 0031), or `fixed` when there is
 * no file. `reload` rereads the file and applies it when its content changed; main.ts calls
 * it at start and every few seconds. An invalid or unreadable file never stops the server:
 * the last good routing stays, or none before the first.
 */
export function notificationConfigFrom(
  file: string | null,
  fixed: NotificationRouting,
  { parse, read = (path) => readFile(path, "utf8"), now = Date.now }: NotificationConfigOptions,
) {
  let current = file === null ? fixed : none;
  let loadedOnce = false;
  let error: string | null = null;
  let seen: string | null = null;
  // The text of the routing in use, from the file or a save; null before the first.
  let inUse: string | null = null;
  // The file a save replaced, until the kubelet brings the new one: still reading it is
  // no news. Forgotten once the file changes, or after a while if it never does.
  let superseded: { hash: string; until: number } | null = null;
  // A file that stays unreadable is reported once, not every few seconds.
  let unreadable: string | null = null;
  return {
    current: (): NotificationRouting => current,
    /** The file's text that the routing in use came from; null without one. */
    text: (): string | null => inUse,
    /**
     * Uses `routing`, saved as `text`, from now on: the app saved it (ADR 0031), and the
     * kubelet updates the file a minute or so later. The same text then isn't news.
     */
    apply(text: string, routing: NotificationRouting): void {
      const hash = hashOf(text);
      if (seen !== null && seen !== hash) {
        superseded = { hash: seen, until: now() + supersededForMs };
      }
      seen = hash;
      use(text, routing);
    },
    status: (): NotificationConfigStatus => ({ source: sourceOf(file, fixed), error }),
    async reload(): Promise<ReloadResult | null> {
      if (file === null) {
        return null;
      }
      const text = await readOrReport(file);
      if (typeof text !== "string") {
        return text;
      }
      const hash = hashOf(text);
      if (isSuperseded(hash) || hash === seen) {
        return null;
      }
      seen = hash;
      const parsed = parse(text);
      if (!parsed.ok) {
        return invalid(parsed.error);
      }
      use(text, parsed.value);
      return {
        status: "loaded",
        routes: current.routes.length,
        formats: current.formats.size,
        text,
      };
    },
  };

  function use(text: string, routing: NotificationRouting): void {
    current = routing;
    inUse = text;
    loadedOnce = true;
    error = null;
  }

  /** The file's text; else what to report, once while it stays unreadable. */
  async function readOrReport(path: string): Promise<string | ReloadResult | null> {
    try {
      const text = await read(path);
      unreadable = null;
      return text;
    } catch (error) {
      const reason = `cannot read ${path}: ${(error as NodeJS.ErrnoException).code ?? error}`;
      if (reason === unreadable) {
        return null;
      }
      unreadable = reason;
      seen = null;
      return invalid(reason);
    }
  }

  /** Whether `hash` is the file a save replaced, which the kubelet hasn't swapped yet. */
  function isSuperseded(hash: string): boolean {
    if (superseded !== null && (hash !== superseded.hash || now() > superseded.until)) {
      superseded = null;
    }
    return superseded !== null;
  }

  function invalid(reason: string): ReloadResult {
    error = reason;
    return { status: "invalid", error: reason, keeping: loadedOnce ? "last" : "none" };
  }
}

// The kubelet syncs a mounted ConfigMap within about two minutes.
const supersededForMs = 5 * 60_000;

function hashOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function sourceOf(
  file: string | null,
  fixed: NotificationRouting,
): NotificationConfigStatus["source"] {
  if (file !== null) {
    return "file";
  }
  return fixed.routes.length > 0 || fixed.formats.size > 0 ? "env" : "none";
}

/** Routing as the API reads it: as it is now, and where it comes from. */
export type NotificationConfigView = Pick<
  ReturnType<typeof notificationConfigFrom>,
  "current" | "status"
>;
