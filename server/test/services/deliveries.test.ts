import { asc } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { postToTeams } from "../../src/clients/teams-webhook.ts";
import type { Database } from "../../src/db/client.ts";
import { deliveries } from "../../src/db/schema-notifications.ts";
import type { IncomingAlert } from "../../src/domain/alert.ts";
import { parseChannelSlug, parseInstanceName } from "../../src/domain/channel.ts";
import type { NotificationRoute } from "../../src/domain/notification-route.ts";
import { deliveriesFrom } from "../../src/services/deliveries.ts";
import { ingestNotification } from "../../src/services/ingest.ts";
import { alertmanagerSource } from "../../src/sources/alertmanager/index.ts";
import { createTestDatabase } from "../database.ts";
import { loadFixture } from "../fixtures.ts";
import { startTeamsStub } from "../teams-stub.ts";

function alertsFrom(fixture: "firing" | "resolved"): readonly IncomingAlert[] {
  const result = alertmanagerSource.parse(loadFixture("alertmanager", fixture));
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.alerts;
}

const [crashLoop, targetDown] = alertsFrom("firing") as [IncomingAlert, IncomingAlert];
const [crashLoopResolved] = alertsFrom("resolved") as [IncomingAlert];

const everything: NotificationRoute = {
  destination: "team",
  format: "default",
  match: {},
  resolved: true,
  resent: false,
};

/** A database, a stub webhook as destination `team`, and a clock the test moves. */
async function setUp(routes: readonly NotificationRoute[] = [everything], timeoutMs = 2000) {
  const { db } = await createTestDatabase();
  const teams = await startTeamsStub();
  let clock = new Date("2026-10-13T08:30:00Z");
  const sweeper = deliveriesFrom(
    db,
    {
      destinations: new Map([
        ["team", { kind: "teams-webhook", url: teams.url }],
        ["other", { kind: "teams-webhook", url: teams.url }],
      ]),
      formats: () => new Map(),
    },
    {
      now: () => clock,
      post: (destination, body) => postToTeams(destination.url, body, timeoutMs),
    },
  );
  return {
    db,
    teams,
    sweep: () => sweeper.sweep(),
    heldUntil: sweeper.heldUntil,
    later: (seconds: number) => {
      clock = new Date(clock.getTime() + seconds * 1000);
    },
    ingest: (alerts: readonly IncomingAlert[]) =>
      ingestNotification(
        db,
        {
          source: "alertmanager",
          channel: {
            instance: parseInstanceName("lab")!,
            slug: parseChannelSlug("example-prod")!,
          },
          alerts,
          receiver: null,
          receivedAt: clock,
        },
        routes,
      ),
  };
}

function rows(db: Database) {
  return db
    .select({
      destination: deliveries.destination,
      status: deliveries.status,
      attempts: deliveries.attempts,
      outcome: deliveries.outcome,
    })
    .from(deliveries)
    .orderBy(asc(deliveries.id));
}

/** The card's title: the large, bold text. */
function titleOf(post: unknown): string {
  return JSON.stringify(post).match(/"text":"([^"]*)","size":"Large"/)?.[1] ?? "";
}

describe("deliveries", () => {
  it("posts one card per occurrence that fires, and nothing for a redelivery", async () => {
    const { teams, sweep, later, ingest } = await setUp();

    await ingest([crashLoop, targetDown]);
    const results = await sweep();

    expect(results.map((result) => [result.kind, result.status, result.outcome])).toEqual([
      ["fired", "sent", "HTTP 202"],
      ["fired", "sent", "HTTP 202"],
    ]);
    expect(teams.posts.map(titleOf).toSorted()).toEqual(["KubePodCrashLooping", "TargetDown"]);
    expect(teams.posts[0]).toMatchObject({
      type: "message",
      attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null }],
    });

    later(300);
    await ingest([crashLoop, targetDown]);
    expect(await sweep()).toEqual([]);
    expect(teams.posts).toHaveLength(2);
  });

  it("posts the resolve after its firing, and only where the firing went", async () => {
    const critical: NotificationRoute = {
      ...everything,
      destination: "other",
      severity: ["critical"],
    };
    const { db, teams, sweep, later, ingest } = await setUp([everything, critical]);

    await ingest([crashLoop]);
    later(600);
    await ingest([crashLoopResolved]);
    await sweep();

    expect(
      teams.posts.map((post) => JSON.stringify(post).match(/(FIRING|RESOLVED)[^"]*/)?.[0]),
    ).toEqual(["FIRING · warning", "RESOLVED · was warning · after 26 min"]);
    expect(await rows(db)).toEqual([
      { destination: "team", status: "sent", attempts: 1, outcome: "HTTP 202" },
      { destination: "team", status: "sent", attempts: 1, outcome: "HTTP 202" },
    ]);
  });

  it("holds a resolve while its firing is retried, and skips it when the firing failed", async () => {
    const { db, teams, sweep, later, ingest } = await setUp();
    teams.answer({ kind: "status", status: 503 }, { kind: "status", status: 404 });

    await ingest([crashLoop]);
    await sweep();
    await ingest([crashLoopResolved]);
    expect(await sweep()).toEqual([]);

    later(31);
    const results = await sweep();

    expect(results.map((result) => [result.kind, result.status, result.outcome])).toEqual([
      ["fired", "failed", "HTTP 404"],
      ["resolved", "skipped", "its firing wasn't posted here"],
    ]);
    expect(teams.posts).toHaveLength(2);
    expect((await rows(db)).map((row) => row.status)).toEqual(["failed", "skipped"]);
  });

  it("honours Retry-After and sends nothing to a throttled destination meanwhile", async () => {
    const { teams, sweep, later, ingest, heldUntil } = await setUp();
    teams.answer({ kind: "status", status: 429, headers: { "retry-after": "120" } });

    await ingest([crashLoop, targetDown]);
    expect(heldUntil("team")).toBeNull();
    const throttled = await sweep();
    expect(heldUntil("team")).toEqual(new Date("2026-10-13T08:32:00Z"));
    expect(heldUntil("other")).toBeNull();

    expect(throttled.map((result) => [result.status, result.outcome])).toEqual([
      ["retry", "HTTP 429"],
    ]);
    later(60);
    expect(await sweep()).toEqual([]);
    later(61);
    expect((await sweep()).map((result) => result.status)).toEqual(["sent", "sent"]);
    expect(teams.posts).toHaveLength(3);
  });

  it("holds the destination for Retry-After, not for one card's longer backoff", async () => {
    const { teams, sweep, later, ingest } = await setUp();
    teams.answer(
      { kind: "status", status: 503 },
      { kind: "status", status: 429, headers: { "retry-after": "5" } },
    );

    await ingest([crashLoop]);
    await sweep();
    later(30);
    expect((await sweep()).map((result) => result.outcome)).toEqual(["HTTP 429"]);
    await ingest([targetDown]);
    later(6);

    // The throttled card waits its 60 s backoff; the destination only Retry-After's 5 s.
    expect((await sweep()).map((result) => [result.kind, result.status])).toEqual([
      ["fired", "sent"],
    ]);
    expect(teams.posts.map(titleOf)).toEqual([
      "KubePodCrashLooping",
      "KubePodCrashLooping",
      "TargetDown",
    ]);
  });

  it("holds the destination after a 429 without Retry-After too", async () => {
    const { teams, sweep, later, ingest } = await setUp();
    teams.answer({ kind: "throttled-in-body" });

    await ingest([crashLoop, targetDown]);
    expect((await sweep()).map((result) => result.status)).toEqual(["retry"]);
    later(31);
    expect((await sweep()).map((result) => result.status)).toEqual(["sent", "sent"]);
    expect(teams.posts).toHaveLength(3);
  });

  it("retries a server error, a 200 that reports a 429 and a timeout with backoff", async () => {
    const { db, teams, sweep, later, ingest } = await setUp([everything], 200);
    teams.answer({ kind: "status", status: 502 }, { kind: "throttled-in-body" }, { kind: "hang" });

    await ingest([crashLoop]);
    expect((await sweep()).map((result) => result.outcome)).toEqual(["HTTP 502"]);
    later(30);
    expect((await sweep()).map((result) => result.outcome)).toEqual(["HTTP 200 reporting 429"]);
    later(59);
    expect(await sweep()).toEqual([]);
    later(1);
    expect((await sweep()).map((result) => result.outcome)).toEqual(["unreachable (TimeoutError)"]);
    later(120);
    expect((await sweep()).map((result) => result.status)).toEqual(["sent"]);
    expect(await rows(db)).toEqual([
      { destination: "team", status: "sent", attempts: 4, outcome: "HTTP 202" },
    ]);
  });

  it("gives up 30 minutes after the event: an alert's news that late misleads", async () => {
    const { db, teams, sweep, later, ingest } = await setUp();
    teams.answer(...Array.from({ length: 10 }, () => ({ kind: "status", status: 500 }) as const));

    await ingest([crashLoop]);
    for (let minute = 0; minute < 40; minute += 1) {
      await sweep();
      later(60);
    }

    expect(await rows(db)).toEqual([
      {
        destination: "team",
        status: "failed",
        attempts: 7,
        outcome: "HTTP 500; gave up after 7 attempts",
      },
    ]);
    // Backoff 30 s, doubling, at most 10 minutes: the 7th try's next one would be too late.
    expect(teams.posts).toHaveLength(7);
  });

  it("paces each destination to 20 posts per 5 minutes", async () => {
    const { teams, sweep, later, ingest, heldUntil } = await setUp();
    const storm = Array.from({ length: 25 }, (_, index) => ({
      ...crashLoop,
      sourceKey: `storm-${index}`,
    }));

    await ingest(storm);
    expect(await sweep()).toHaveLength(20);
    // The app shows the destination held until its first post leaves the window.
    expect(heldUntil("team")).toEqual(new Date("2026-10-13T08:35:00Z"));
    later(299);
    expect(await sweep()).toEqual([]);
    later(2);
    expect(await sweep()).toHaveLength(5);
    expect(teams.posts).toHaveLength(25);
  });

  it("never stores or reports the webhook's URL", async () => {
    const { db, teams, sweep, ingest } = await setUp([everything], 200);
    teams.answer({ kind: "hang" });

    await ingest([crashLoop]);
    const results = await sweep();

    const seen = JSON.stringify([results, await db.select().from(deliveries)]);
    expect(seen).not.toContain("127.0.0.1");
    expect(seen).not.toContain("sig=");
    expect(seen).not.toContain("workflows");
  });
});
