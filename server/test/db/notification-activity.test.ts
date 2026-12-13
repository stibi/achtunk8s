import { describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client.ts";
import { destinationRecords, pastFirings } from "../../src/db/notification-activity.ts";
import { events } from "../../src/db/schema.ts";
import { deliveries } from "../../src/db/schema-notifications.ts";
import { parseChannelSlug, parseInstanceName } from "../../src/domain/channel.ts";
import { ingestNotification } from "../../src/services/ingest.ts";
import { crashLoop, crashLoopResolved } from "../api.ts";
import { createTestDatabase } from "../database.ts";

// What the Notification Routing window reads (ADR 0031): past firings and each
// destination's health, straight from the tables.

const at = (time: string) => new Date(`2026-12-13T${time}Z`);

/** crashLoop fires at 09:00, resolves at 09:10 and reopens at 09:20: three events. */
async function flappingAlert(): Promise<{ db: Database; eventIds: number[] }> {
  const { db } = await createTestDatabase();
  for (const [alert, time] of [
    [crashLoop, "09:00:00"],
    [crashLoopResolved, "09:10:00"],
    [crashLoop, "09:20:00"],
  ] as const) {
    await ingestNotification(db, {
      source: "alertmanager",
      channel: {
        instance: parseInstanceName("lab"),
        slug: parseChannelSlug("example-prod"),
      } as Parameters<typeof ingestNotification>[1]["channel"],
      alerts: [alert],
      receiver: null,
      receivedAt: at(time),
    });
  }
  const recorded = await db.select({ id: events.id }).from(events).orderBy(events.id);
  return { db, eventIds: recorded.map(({ id }) => id) };
}

describe("pastFirings", () => {
  it("returns fired and reopened events after `since`, newest first, at most `limit`", async () => {
    const { db } = await flappingAlert();

    const all = await pastFirings(db, at("08:00:00"), 10);
    expect(all.map((firing) => firing.at)).toEqual([at("09:20:00"), at("09:00:00")]);
    expect(all[0]).toMatchObject({ title: "KubePodCrashLooping", instance: "lab" });

    expect(await pastFirings(db, at("09:00:00"), 10)).toHaveLength(1);
    expect((await pastFirings(db, at("08:00:00"), 1)).map((firing) => firing.at)).toEqual([
      at("09:20:00"),
    ]);
  });
});

describe("destinationRecords", () => {
  it("counts the last day by status, keeps an older latest card, and tells retries apart", async () => {
    const { db, eventIds } = await flappingAlert();
    const [first = 0, second = 0, third = 0] = eventIds;
    const [occurrence] = await db.select({ id: events.occurrenceId }).from(events).limit(1);
    const row = (
      eventId: number,
      destination: string,
      status: "pending" | "sent" | "failed",
      finishedAt: Date | null,
      outcome: string | null,
    ) => ({
      eventId,
      occurrenceId: occurrence?.id ?? 0,
      destination,
      format: "default",
      status,
      createdAt: at("09:00:00"),
      nextAttemptAt: at("12:00:00"),
      finishedAt,
      outcome,
    });
    await db.insert(deliveries).values([
      // Outside the day: no counts, but still the latest card.
      row(first, "old", "sent", new Date("2026-12-11T09:00:00Z"), "HTTP 202"),
      row(first, "mixed", "sent", at("10:00:00"), "HTTP 202"),
      row(second, "mixed", "failed", at("10:30:00"), "gave up after 30 minutes"),
      // Pending after a failed attempt: retrying, with that attempt's outcome.
      row(third, "mixed", "pending", null, "HTTP 500"),
      // Pending and never tried: queued, not retrying.
      row(first, "queued", "pending", null, null),
    ]);

    const records = await destinationRecords(db, at("09:30:00"));

    expect(records.get("old")).toEqual({
      destination: "old",
      last: { at: new Date("2026-12-11T09:00:00Z"), status: "sent", outcome: "HTTP 202" },
      sent: 0,
      failed: 0,
      skipped: 0,
      pending: 0,
      retrying: 0,
      retryOutcome: null,
    });
    expect(records.get("mixed")).toEqual({
      destination: "mixed",
      last: { at: at("10:30:00"), status: "failed", outcome: "gave up after 30 minutes" },
      sent: 1,
      failed: 1,
      skipped: 0,
      pending: 1,
      retrying: 1,
      retryOutcome: "HTTP 500",
    });
    expect(records.get("queued")).toMatchObject({ last: null, pending: 1, retrying: 0 });
  });
});
