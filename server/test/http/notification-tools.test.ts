import { describe, expect, it } from "vitest";
import { postToTeams } from "../../src/clients/teams-webhook.ts";
import { deliveriesFrom } from "../../src/services/deliveries.ts";
import { crashLoop, deliver, getJson } from "../api.ts";
import { appWithDatabase } from "../app.ts";
import { routingFile } from "../routing-file.ts";
import { signIn } from "../sign-in.ts";
import { startTeamsStub } from "../teams-stub.ts";

// Trying the routing from the app (ADR 0031): a format's card for an alert, a test card.

const formats = new Map([["short", { title: "{{labels.pod}} crashed" }]]);

/** The app with destination team behind a stub webhook, a crash loop, and Ada signed in. */
async function setUp() {
  const teams = await startTeamsStub();
  // The real parser, for formats being edited; nothing to save into.
  const file = await routingFile({ store: false });
  const { app, identity, services, db } = await appWithDatabase({
    notifications: {
      config: {
        current: () => ({ routes: [], formats }),
        status: () => ({ source: "file", error: null }),
      },
      destinations: [{ id: "team", kind: "teams-webhook" }],
      heldUntil: () => null,
      sendTest: (destination, by) => sweep.sendTest(destination, by),
    },
    notificationEditing: file.editingFor,
  });
  const sweep = deliveriesFrom(
    db,
    {
      destinations: new Map([["team", { kind: "teams-webhook", url: teams.url }]]),
      formats: () => formats,
    },
    { post: (target, body) => postToTeams(target.url, body) },
  );
  await deliver(services, [crashLoop], "2026-12-13T10:00:00Z", "example-prod", "lab");
  const { body } = await getJson(app, "/api/occurrences");
  const ada = await signIn(app, identity, "Ada Example");
  const post = (url: string, payload: object) =>
    app.inject({ method: "POST", url, headers: ada.headers, body: payload });
  return { app, teams, post, occurrenceId: body.occurrences[0].id as number };
}

describe("POST /api/notifications/preview (ADR 0031)", () => {
  it("builds the card a format makes of the alert, firing or resolved", async () => {
    const { post, occurrenceId } = await setUp();

    const firing = await post("/api/notifications/preview", {
      occurrenceId,
      format: "short",
      resolved: false,
    });
    const resolved = await post("/api/notifications/preview", {
      occurrenceId,
      format: "default",
      resolved: true,
    });

    expect(firing.statusCode).toBe(200);
    expect(firing.json()).toMatchObject({
      state: "firing",
      severity: "warning",
      title: "api-7c9d8b6f5-x2k4q crashed",
      where: expect.stringContaining("lab"),
      links: expect.arrayContaining([
        { title: "Runbook", url: expect.stringContaining("kubepodcrashlooping") },
      ]),
    });
    expect(resolved.json()).toMatchObject({ state: "resolved", title: "KubePodCrashLooping" });
  });

  it("uses formats being edited, checked as the file would be", async () => {
    const { post, occurrenceId } = await setUp();
    const draft = (title: string) => ({
      occurrenceId,
      format: "draft",
      resolved: false,
      formats: [
        {
          id: "draft",
          title,
          subject: null,
          summary: null,
          text: null,
          facts: null,
          links: null,
          labels: null,
        },
      ],
    });

    const edited = await post("/api/notifications/preview", draft("{{labels.namespace}}"));
    const invalid = await post("/api/notifications/preview", draft("{{labels.namespace"));

    expect(edited.json()).toMatchObject({ title: "example-prod" });
    expect(invalid.statusCode).toBe(422);
  });

  it("answers 422 for an unknown format and 404 for an unknown alert", async () => {
    const { post, occurrenceId } = await setUp();

    const format = await post("/api/notifications/preview", {
      occurrenceId,
      format: "nowhere",
      resolved: false,
    });
    const alert = await post("/api/notifications/preview", {
      occurrenceId: 999_999,
      format: "default",
      resolved: false,
    });

    expect(format.statusCode).toBe(422);
    expect(format.json()).toEqual({ error: "No format nowhere" });
    expect(alert.statusCode).toBe(404);
  });
});

describe("POST /api/notifications/destinations/{id}/test (ADR 0031)", () => {
  it("posts a test card that says who sent it", async () => {
    const { post, teams } = await setUp();

    const response = await post("/api/notifications/destinations/team/test", {});

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ outcome: "HTTP 202" });
    expect(JSON.stringify(teams.posts)).toContain("Achtung test card");
    expect(JSON.stringify(teams.posts)).toContain("Ada Example sent this from Achtung");
  });

  it("answers 502 without the URL when Teams refuses, and 404 for an unknown destination", async () => {
    const { post, teams } = await setUp();
    teams.answer({ kind: "status", status: 404 });

    const refused = await post("/api/notifications/destinations/team/test", {});
    const unknown = await post("/api/notifications/destinations/nowhere/test", {});

    expect(refused.statusCode).toBe(502);
    expect(refused.body).not.toContain(teams.url);
    expect(refused.json().error).toMatch(/^The card didn't go out: HTTP 404/);
    expect(unknown.statusCode).toBe(404);
  });

  it("answers 409 while the destination is held by its pacing", async () => {
    const { post } = await setUp();

    for (let card = 0; card < 20; card += 1) {
      expect((await post("/api/notifications/destinations/team/test", {})).statusCode).toBe(200);
    }
    const held = await post("/api/notifications/destinations/team/test", {});

    expect(held.statusCode).toBe(409);
    expect(held.json().error).toMatch(/^The destination takes no card until /);
  });
});
