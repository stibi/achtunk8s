import { describe, expect, it } from "vitest";
import { postToTeams } from "../../src/clients/teams-webhook.ts";
import type { IncomingAlert } from "../../src/domain/alert.ts";
import { parseChannelSlug, parseInstanceName } from "../../src/domain/channel.ts";
import type { FormatOverrides } from "../../src/domain/notification-message.ts";
import type { NotificationRoute } from "../../src/domain/notification-route.ts";
import { deliveriesFrom } from "../../src/services/deliveries.ts";
import { alertmanagerSource } from "../../src/sources/alertmanager/index.ts";
import { appWithDatabase } from "../app.ts";
import { loadFixture } from "../fixtures.ts";
import { startTeamsStub } from "../teams-stub.ts";

const parsed = alertmanagerSource.parse(loadFixture("alertmanager", "firing"));
if (!parsed.ok) {
  throw new Error(parsed.error);
}
const [crashLoop, targetDown] = parsed.alerts as [IncomingAlert, IncomingAlert];

const to = (destination: string): NotificationRoute => ({
  destination,
  format: "default",
  match: {},
  resolved: true,
  resent: false,
});

/**
 * Ingest and the sweep as main.ts wires them, with routes and formats the test changes
 * between calls, as a reload of NOTIFICATIONS_FILE does (ADR 0031).
 */
async function setUp() {
  const teams = await startTeamsStub();
  const current = {
    routes: [to("first")] as readonly NotificationRoute[],
    formats: new Map<string, FormatOverrides>(),
  };
  const { db, services } = await appWithDatabase({
    notifications: {
      config: { current: () => current, status: () => ({ source: "file", error: null }) },
      destinations: [],
      heldUntil: () => null,
    },
  });
  const destination = { kind: "teams-webhook", url: teams.url } as const;
  const sweeper = deliveriesFrom(
    db,
    {
      destinations: new Map([
        ["first", destination],
        ["second", destination],
      ]),
      formats: () => current.formats,
    },
    { post: (target, body) => postToTeams(target.url, body) },
  );
  const ingest = (alert: IncomingAlert) =>
    services.ingest({
      source: "alertmanager",
      channel: { instance: parseInstanceName("lab")!, slug: parseChannelSlug("example-prod")! },
      alerts: [alert],
      receiver: null,
      receivedAt: new Date(),
    });
  return { teams, current, ingest, sweep: () => sweeper.sweep() };
}

describe("notification routing that changes while the server runs (ADR 0031)", () => {
  it("routes each event by the routes as they are when it arrives", async () => {
    const { current, ingest, sweep } = await setUp();

    await ingest(crashLoop);
    current.routes = [to("second")];
    await ingest(targetDown);

    expect((await sweep()).map(({ destination }) => destination)).toEqual(["first", "second"]);
  });

  it("builds a card in the format as it is when the card goes out", async () => {
    const { teams, current, ingest, sweep } = await setUp();
    current.routes = [{ ...to("first"), format: "short" }];

    await ingest(crashLoop);
    current.formats = new Map([["short", { title: "Changed: {{alert.title}}" }]]);
    await sweep();

    expect(JSON.stringify(teams.posts[0])).toContain("Changed: KubePodCrashLooping");
  });
});
