import { describe, expect, it } from "vitest";
import { actors } from "../../src/db/schema.ts";
import { createTestDatabase } from "../database.ts";
import { firstRouting as first, routingFile } from "../routing-file.ts";

// Saving the routing from the app (ADR 0031): checked, written into the ConfigMap, used at
// once and recorded.

async function setUp(options: Parameters<typeof routingFile>[0] = {}) {
  const { db } = await createTestDatabase();
  const file = await routingFile(options);
  return { db, ...file, editing: file.editingFor(db) };
}

describe("notificationEditingFor", () => {
  it("saves a draft in canonical form, uses it at once and records who saved it", async () => {
    const { db, kubernetes, config, editing, sync } = await setUp();
    const [actor] = await db
      .insert(actors)
      .values({ kind: "human", name: "Alex Example", createdAt: new Date() })
      .returning({ id: actors.id });

    const editable = await editing.editability();
    expect(editable).toEqual({ editable: true, version: "100" });

    const saved = await editing.save(
      { yaml: '{"routes": [{"destination": "other", "severity": ["critical"]}]}' },
      "100",
      actor?.id ?? null,
    );

    expect(saved).toEqual({ kind: "saved", version: "101" });
    const canonical = "routes:\n  - destination: other\n    severity: critical\n";
    expect(kubernetes.data["notifications.yaml"]).toBe(canonical);
    expect(config.current().routes.map(({ destination }) => destination)).toEqual(["other"]);
    // The kubelet catching up is no news.
    expect(await sync()).toBeNull();
    expect(await editing.editability()).toEqual({ editable: true, version: "101" });
    const versions = await editing.listVersions();
    expect(versions).toEqual([
      { id: expect.any(Number), savedAt: expect.any(Date), origin: "app", savedBy: "Alex Example" },
    ]);
    expect((await editing.getVersion(versions[0]?.id ?? 0))?.yaml).toBe(canonical);
  });

  it("refuses a stale base, an invalid draft and a save without the ConfigMap, changing nothing", async () => {
    const { kubernetes, config, editing } = await setUp();
    kubernetes.edit(first);
    await expect(editing.save({ yaml: first }, "100", null)).resolves.toEqual({ kind: "conflict" });

    const invalid = await editing.save(
      { yaml: "routes:\n  - destination: nowhere\n" },
      "101",
      null,
    );
    expect(invalid).toMatchObject({ kind: "invalid", error: expect.stringContaining("nowhere") });
    expect(config.current().routes.map(({ destination }) => destination)).toEqual(["team"]);
    expect(await editing.listVersions()).toEqual([]);

    const readOnly = await setUp({ store: false });
    expect(await readOnly.editing.editability()).toEqual({
      editable: false,
      reason: expect.stringContaining("NOTIFICATIONS_CONFIGMAP"),
    });
    expect(await readOnly.editing.save({ yaml: first }, "100", null)).toMatchObject({
      kind: "readOnly",
    });
  });

  it("waits for the server to read a change made in the ConfigMap, but lets the app fix an invalid file", async () => {
    const { kubernetes, editing, sync } = await setUp();

    kubernetes.edit("routes:\n  - destination: other\n");
    expect(await editing.editability()).toEqual({
      editable: false,
      reason: expect.stringContaining("still reading"),
    });
    await sync();
    expect(await editing.editability()).toMatchObject({ editable: true });

    kubernetes.edit("routes: [");
    await sync();
    expect(await editing.editability()).toEqual({ editable: true, version: kubernetes.version() });
  });

  it("says why it can't save when the ConfigMap is set but unusable", async () => {
    const { editing } = await setUp({ store: { unavailable: "no service account" } });

    expect(await editing.editability()).toEqual({
      editable: false,
      reason: "The server can't save into its ConfigMap: no service account.",
    });
  });

  it("reports a save that took effect as saved, even when its history row fails", async () => {
    const failures: unknown[] = [];
    const { kubernetes, editing } = await setUp({
      onHistoryError: (error) => failures.push(error),
    });

    // No such person: the history row breaks its foreign key.
    const saved = await editing.save({ yaml: "routes: []\n" }, "100", 999_999);

    expect(saved).toEqual({ kind: "saved", version: "101" });
    expect(kubernetes.data["notifications.yaml"]).toBe("routes: []\n");
    expect(failures).toHaveLength(1);
  });

  it("records a change seen in the file once", async () => {
    const { editing } = await setUp();

    expect(await editing.recordSeen(first)).toBe(true);
    expect(await editing.recordSeen(first)).toBe(false);

    expect((await editing.listVersions()).map(({ origin, savedBy }) => [origin, savedBy])).toEqual([
      ["outside", null],
    ]);
  });
});
