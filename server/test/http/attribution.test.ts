import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { startAlertmanagerStub, stubAlert } from "../alertmanager-stub.ts";
import { crashLoop, deliver, getJson } from "../api.ts";
import { appWithDatabase, type TestAppOptions } from "../app.ts";
import { signIn } from "../sign-in.ts";

// Who did it (ADR 0028): every action through Achtung records its actor, and the history
// names them.

const hour = 3600;
const at9 = () => new Date("2026-10-13T09:00:00Z");

async function labWithCrashLoop(options: TestAppOptions = {}) {
  const stub = await startAlertmanagerStub();
  const { app, services, identity } = await appWithDatabase({
    alertmanagers: { lab: { url: stub.url, basicAuth: null } },
    silences: { now: at9 },
    alerts: { now: at9 },
    now: at9,
    ...options,
  });
  await deliver(services, [crashLoop], "2026-10-13T08:30:00Z", "ops", "lab");
  const { body } = await getJson(app, "/api/occurrences");
  const id: number = body.occurrences[0].id;
  return { stub, app, identity, id };
}

async function history(app: FastifyInstance, id: number, headers = {}) {
  const response = await app.inject({ method: "GET", url: `/api/occurrences/${id}`, headers });
  return response.json().events as {
    kind: string;
    actor: { id: number; name: string } | null;
    silencedUntil: string | null;
  }[];
}

describe("attribution", () => {
  it("records who silenced an alert and who ended the silence, and names them in Alertmanager", async () => {
    const { stub, app, identity, id } = await labWithCrashLoop();
    const ada = await signIn(app, identity);

    await app.inject({
      method: "POST",
      url: `/api/occurrences/${id}/silence`,
      headers: ada.headers,
      body: { durationSeconds: 4 * hour },
    });
    await app.inject({
      method: "DELETE",
      url: `/api/occurrences/${id}/silence`,
      headers: ada.headers,
    });

    expect(stub.silences[0]?.createdBy).toBe("Ada Example via Achtung");
    expect(await history(app, id, ada.headers)).toEqual([
      expect.objectContaining({ kind: "fired", actor: null, silencedUntil: null }),
      expect.objectContaining({
        kind: "silenced",
        actor: { id: ada.actorId, name: "Ada Example" },
        silencedUntil: "2026-10-13T13:00:00.000Z",
      }),
      expect.objectContaining({
        kind: "silence_ended",
        actor: { id: ada.actorId, name: "Ada Example" },
        silencedUntil: null,
      }),
    ]);
  });

  it("records an anonymous silence, during the rollout, without anyone", async () => {
    const { stub, app, id } = await labWithCrashLoop();

    await app.inject({
      method: "POST",
      url: `/api/occurrences/${id}/silence`,
      body: { durationSeconds: hour },
    });

    expect(stub.silences[0]?.createdBy).toBe("Achtung");
    expect((await history(app, id)).at(-1)).toMatchObject({ kind: "silenced", actor: null });
  });

  it("records nothing when there was no silence of its own to end", async () => {
    const { app, identity, id } = await labWithCrashLoop();
    const ada = await signIn(app, identity);

    await app.inject({
      method: "DELETE",
      url: `/api/occurrences/${id}/silence`,
      headers: ada.headers,
    });

    expect((await history(app, id)).map((event) => event.kind)).toEqual(["fired"]);
  });

  it("records who silenced alerts from a tile, on their occurrences in Achtung", async () => {
    const { stub, app, identity, id } = await labWithCrashLoop();
    stub.alerts.push(
      stubAlert(crashLoop.sourceKey, crashLoop.labels, {
        startsAt: crashLoop.startsAt.toISOString(),
      }),
      stubAlert("fp-elsewhere", { alertname: "OnlyInAlertmanager" }),
    );
    const grace = await signIn(app, identity, "Grace Example");

    await app.inject({
      method: "POST",
      url: "/api/alertmanagers/lab/silences",
      headers: grace.headers,
      body: { fingerprints: [crashLoop.sourceKey, "fp-elsewhere"], durationSeconds: hour },
    });

    expect(stub.silences.map((silence) => silence.createdBy)).toEqual([
      "Grace Example via Achtung",
      "Grace Example via Achtung",
    ]);
    expect((await history(app, id)).at(-1)).toMatchObject({
      kind: "silenced",
      actor: { id: grace.actorId, name: "Grace Example" },
      silencedUntil: "2026-10-13T10:00:00.000Z",
    });
  });

  it("records who set and cancelled a reminder", async () => {
    const { app, identity, id } = await labWithCrashLoop();
    const ada = await signIn(app, identity);

    await app.inject({
      method: "PUT",
      url: `/api/occurrences/${id}/reminder`,
      headers: ada.headers,
      body: { remindAt: "2026-10-14T08:00:00Z" },
    });
    await app.inject({
      method: "DELETE",
      url: `/api/occurrences/${id}/reminder`,
      headers: ada.headers,
    });

    const actor = { id: ada.actorId, name: "Ada Example" };
    expect((await history(app, id)).slice(1)).toEqual([
      expect.objectContaining({ kind: "reminder_set", actor }),
      expect.objectContaining({ kind: "reminder_cancelled", actor }),
    ]);
  });

  it("leaves silences out of the occurrence's news", async () => {
    const { app, identity, id } = await labWithCrashLoop();
    const ada = await signIn(app, identity);

    await app.inject({
      method: "POST",
      url: `/api/occurrences/${id}/silence`,
      headers: ada.headers,
      body: { durationSeconds: hour },
    });

    const { body } = await getJson(app, "/api/occurrences");
    expect(body.occurrences[0]).toMatchObject({
      lastEventKind: "fired",
      lastEventAt: "2026-10-13T08:30:00.000Z",
    });
  });
});
