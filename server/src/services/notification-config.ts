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
  | { readonly status: "loaded"; readonly routes: number; readonly formats: number }
  | { readonly status: "invalid"; readonly error: string; readonly keeping: "last" | "none" };

export interface NotificationConfigOptions {
  /** Checks the file's text as at start; main.ts passes the config's parser. */
  readonly parse: (text: string) => Parsed;
  readonly read?: (path: string) => Promise<string>;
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
  { parse, read = (path) => readFile(path, "utf8") }: NotificationConfigOptions,
) {
  let current = file === null ? fixed : none;
  let loadedOnce = false;
  let error: string | null = null;
  let seen: string | null = null;
  // A file that stays unreadable is reported once, not every few seconds.
  let unreadable: string | null = null;
  return {
    current: (): NotificationRouting => current,
    status: (): NotificationConfigStatus => ({
      source: sourceOf(file, fixed),
      error,
    }),
    async reload(): Promise<ReloadResult | null> {
      if (file === null) {
        return null;
      }
      let text: string;
      try {
        text = await read(file);
      } catch (error) {
        const reason = `cannot read ${file}: ${(error as NodeJS.ErrnoException).code ?? error}`;
        if (reason === unreadable) {
          return null;
        }
        unreadable = reason;
        seen = null;
        return invalid(reason);
      }
      unreadable = null;
      const hash = createHash("sha256").update(text).digest("hex");
      if (hash === seen) {
        return null;
      }
      seen = hash;
      const parsed = parse(text);
      if (!parsed.ok) {
        return invalid(parsed.error);
      }
      current = parsed.value;
      loadedOnce = true;
      error = null;
      return { status: "loaded", routes: current.routes.length, formats: current.formats.size };
    },
  };

  function invalid(reason: string): ReloadResult {
    error = reason;
    return { status: "invalid", error: reason, keeping: loadedOnce ? "last" : "none" };
  }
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
