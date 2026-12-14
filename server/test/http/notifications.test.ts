import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { postToTeams } from "../../src/clients/teams-webhook.ts";
import { events } from "../../src/db/schema.ts";
import { deliveries } from "../../src/db/schema-notifications.ts";
import type { FormatOverrides } from "../../src/domain/notification-message.ts";
import type { NotificationRoute } from "../../src/domain/notification-route.ts";
import { deliveriesFrom } from "../../src/services/deliveries.ts";
import type { NotificationConfigStatus } from "../../src/services/notification-config.ts";
import { crashLoop, crashLoopResolved, deliver, getJson, targetDown } from "../api.ts";
import { appWithDatabase } from "../app.ts";
import { startTeamsStub } from "../teams-stub.ts";

const routes: NotificationRoute[] = [
  {
    name: "Crash loops",
    destination: "team",
    format: "short",
    match: {
      alertname: ["KubePodCrashLooping"],
      team: { not: ["db"] },
      pod: { regex: "api-.*" },
      node: { present: false },
    },
    severity: ["warning", "critical"],
    resolved: true,
    resent: false,
  },
  { destination: "team", format: "default", match: {}, resolved: false, resent: true },
  {
    destination: "other",
    format: "default",
    match: {},
    enabled: false,
    instance: ["lab"],
    channel: ["example-prod"],
    resolved: true,
    resent: false,
  },
];
const formats = new Map<string, FormatOverrides>([
  ["short", { title: "{{labels.pod}}", facts: [{ name: "Team", value: "{{labels.team}}" }] }],
]);

/** The app, a stub webhook as destinations team and other, and the delivery sweep. */
async function setUp(status: NotificationConfigStatus = { source: "file", error: null }) {
  const teams = await startTeamsStub();
  const held = new Date("2026-12-13T12:05:00Z");
  const { app, db, services } = await appWithDatabase({
    notifications: {
      config: { current: () => ({ routes, formats }), status: () => status },
      destinations: [
        { id: "team", kind: "teams-webhook" },
        { id: "other", kind: "teams-webhook" },
      ],
      heldUntil: (id) => (id === "other" ? held : null),
    },
  });
  const sweeper = deliveriesFrom(
    db,
    {
      destinations: new Map([
        ["team", { kind: "teams-webhook", url: teams.url }],
        ["other", { kind: "teams-webhook", url: teams.url }],
      ]),
      formats: () => formats,
    },
    { post: (target, body) => postToTeams(target.url, body) },
  );
  return { app, db, services, teams, sweep: () => sweeper.sweep() };
}

describe("GET /api/notifications/config (ADR 0031)", () => {
  it("shows the routes with each label's condition spelled out, the formats and the destinations", async () => {
    const { app } = await setUp();

    const { status, body } = await getJson(app, "/api/notifications/config");

    expect(status).toBe(200);
    expect(body).toEqual({
      source: "file",
      // The stub routing has no file text (saving: test/http/notification-editing.test.ts).
      yaml: null,
      error: null,
      routes: [
        {
          name: "Crash loops",
          enabled: true,
          destination: "team",
          format: "short",
          severity: ["warning", "critical"],
          instance: null,
          channel: null,
          match: [
            { label: "alertname", operator: "in", values: ["KubePodCrashLooping"] },
            { label: "team", operator: "notIn", values: ["db"] },
            { label: "pod", operator: "regex", values: ["api-.*"] },
            { label: "node", operator: "absent", values: [] },
          ],
          resolved: true,
          resent: false,
        },
        expect.objectContaining({ name: null, destination: "team", match: [], resent: true }),
        expect.objectContaining({
          enabled: false,
          instance: ["lab"],
          channel: ["example-prod"],
        }),
      ],
      formats: [
        {
          id: "short",
          title: "{{labels.pod}}",
          subject: null,
          summary: null,
          text: null,
          facts: [{ name: "Team", value: "{{labels.team}}" }],
          links: null,
          labels: null,
        },
      ],
      destinations: [
        { id: "team", kind: "teams-webhook" },
        { id: "other", kind: "teams-webhook" },
      ],
      // Without NOTIFICATIONS_CONFIGMAP: read only (saving: test/http/notification-editing.test.ts).
      editing: {
        editable: false,
        version: null,
        reason: expect.stringContaining("NOTIFICATIONS_CONFIGMAP"),
      },
    });
  });

  it("says why the file isn't used", async () => {
    const { app } = await setUp({ source: "file", error: "routes.0.destination: bad" });

    const { body } = await getJson(app, "/api/notifications/config");

    expect(body).toMatchObject({ source: "file", error: "routes.0.destination: bad" });
  });
});

describe("GET /api/notifications/destinations (ADR 0031)", () => {
  it("shows each destination's latest card, the last day's counts and whether it is held", async () => {
    const { app, services, teams, sweep } = await setUp();
    await deliver(services, [crashLoop, targetDown], new Date().toISOString());
    await sweep();

    const { status, body } = await getJson(app, "/api/notifications/destinations");

    expect(status).toBe(200);
    expect(body).toEqual({
      destinations: [
        {
          id: "team",
          kind: "teams-webhook",
          last: { at: expect.any(String), status: "sent", outcome: "HTTP 202" },
          sent: 2,
          failed: 0,
          skipped: 0,
          pending: 0,
          retrying: 0,
          retryOutcome: null,
          heldUntil: null,
        },
        {
          id: "other",
          kind: "teams-webhook",
          last: null,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          retrying: 0,
          retryOutcome: null,
          heldUntil: "2026-12-13T12:05:00.000Z",
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain(teams.url);
  });
});

describe("POST /api/notifications/check (ADR 0031)", () => {
  it("says what each route would have posted in the last 7 days", async () => {
    const { app, services } = await setUp();
    await deliver(services, [crashLoop, targetDown], new Date().toISOString());

    const response = await app.inject({
      method: "POST",
      url: "/api/notifications/check",
      body: {},
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ firings: 2, truncated: false });
    // The crash loop (pod api-…) goes by the first route, which shadows the catch-all for it;
    // the catch-all takes the other. The third is off.
    expect(
      (body.routes as { sends: number; shadowed: number }[]).map(({ sends, shadowed }) => [
        sends,
        shadowed,
      ]),
    ).toEqual([
      [1, 0],
      [1, 1],
      [0, 0],
    ]);
    expect(body.routes[0].latest[0].title).toBe("KubePodCrashLooping");
    expect(body.destinations).toEqual([
      { id: "team", sends: 2 },
      { id: "other", sends: 0 },
    ]);
    expect(body.routes[1].latest[0]).toEqual({
      occurrenceId: expect.any(Number),
      title: expect.any(String),
      severity: expect.any(String),
      instance: "lab",
      channel: "example-prod",
      at: expect.any(String),
    });
  });

  it("counts what ingest queued for the same firings, reopens included", async () => {
    const { app, db, services } = await setUp();
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    await deliver(services, [crashLoop, targetDown], minutesAgo(30));
    await deliver(services, [crashLoopResolved], minutesAgo(20));
    await deliver(services, [crashLoop], minutesAgo(10));

    const response = await app.inject({
      method: "POST",
      url: "/api/notifications/check",
      body: {},
    });

    const queued = await db
      .select({ destination: deliveries.destination })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventId))
      .where(inArray(events.kind, ["fired", "reopened"]));
    const body = response.json();
    expect(body.firings).toBe(3);
    for (const { id, sends } of body.destinations as { id: string; sends: number }[]) {
      expect(sends).toBe(queued.filter(({ destination }) => destination === id).length);
    }
    expect(body.destinations).toEqual([
      { id: "team", sends: 3 },
      { id: "other", sends: 0 },
    ]);
  });
});
