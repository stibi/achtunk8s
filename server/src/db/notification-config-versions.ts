import { desc, eq, sql } from "drizzle-orm";
import type { Database } from "./client.ts";
import { actors } from "./schema.ts";
import { notificationConfigVersions } from "./schema-notifications.ts";

// The notification routing's history (ADR 0031): every save from the app, and every change
// the server saw in the file without one.

/** One version, without its YAML. */
export interface ConfigVersionSummary {
  readonly id: number;
  readonly savedAt: Date;
  /** app: saved through the API; outside: seen in the file. */
  readonly origin: "app" | "outside";
  /** Who saved it; null outside the app, or with sign-in off. */
  readonly savedBy: string | null;
}

export interface ConfigVersion extends ConfigVersionSummary {
  readonly yaml: string;
}

const summary = {
  id: notificationConfigVersions.id,
  savedAt: notificationConfigVersions.savedAt,
  origin: sql<"app" | "outside">`${notificationConfigVersions.origin}`,
  savedBy: actors.name,
};

/** The newest `limit` versions, newest first. */
export async function listConfigVersions(
  db: Database,
  limit: number,
): Promise<ConfigVersionSummary[]> {
  return db
    .select(summary)
    .from(notificationConfigVersions)
    .leftJoin(actors, eq(actors.id, notificationConfigVersions.actorId))
    .orderBy(desc(notificationConfigVersions.savedAt), desc(notificationConfigVersions.id))
    .limit(limit);
}

export async function findConfigVersion(db: Database, id: number): Promise<ConfigVersion | null> {
  const [found] = await db
    .select({ ...summary, yaml: notificationConfigVersions.yaml })
    .from(notificationConfigVersions)
    .leftJoin(actors, eq(actors.id, notificationConfigVersions.actorId))
    .where(eq(notificationConfigVersions.id, id));
  return found ?? null;
}

/**
 * Records `yaml` as the newest version, unless it already is (two replicas seeing the
 * same change, or the file catching up with a save). Serialized by a transaction-scoped
 * lock, so two at once can't both decide it's new.
 */
export async function recordConfigVersion(
  db: Database,
  version: { yaml: string; origin: "app" | "outside"; actorId: number | null; savedAt: Date },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('notification_config_versions'))`);
    const [latest] = await tx
      .select({ yaml: notificationConfigVersions.yaml })
      .from(notificationConfigVersions)
      .orderBy(desc(notificationConfigVersions.savedAt), desc(notificationConfigVersions.id))
      .limit(1);
    if (version.origin === "outside" && latest?.yaml === version.yaml) {
      return false;
    }
    await tx.insert(notificationConfigVersions).values(version);
    return true;
  });
}
