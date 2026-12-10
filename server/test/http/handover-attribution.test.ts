import { describe, expect, it } from "vitest";
import { handoverApp, register } from "../handover.ts";
import { signIn } from "../sign-in.ts";

// Who asked for a handover and who cancelled it (ADR 0028), and that a handler, which has a
// token of its own (ADR 0023), is not a signed-in device.

describe("handovers and sign-in", () => {
  it("records who asked for a handover and who cancelled it", async () => {
    const { app, identity, crashLoopId } = await handoverApp();
    const ada = await signIn(app, identity);
    const grace = await signIn(app, identity, "Grace Example");
    await register(app);

    const created = await app.inject({
      method: "POST",
      url: `/api/occurrences/${crashLoopId}/handovers`,
      headers: ada.headers,
      body: { handler: "herdr-agent", action: "investigate" },
    });
    const cancelled = await app.inject({
      method: "POST",
      url: `/api/handovers/${created.json().id}/cancel`,
      headers: grace.headers,
    });

    expect(created.json()).toMatchObject({
      requestedBy: { id: ada.actorId, name: "Ada Example" },
      cancelledBy: null,
    });
    expect(cancelled.json()).toMatchObject({
      state: "cancelled",
      requestedBy: { id: ada.actorId, name: "Ada Example" },
      cancelledBy: { id: grace.actorId, name: "Grace Example" },
    });
    const detail = await app.inject({
      method: "GET",
      url: `/api/occurrences/${crashLoopId}`,
      headers: grace.headers,
    });
    expect(detail.json().handovers[0]).toMatchObject({
      requestedBy: { id: ada.actorId, name: "Ada Example" },
      cancelledBy: { id: grace.actorId, name: "Grace Example" },
    });
  });

  it("names nobody for a handover asked for without signing in, during the rollout", async () => {
    const { app, crashLoopId } = await handoverApp();
    await register(app);

    const created = await app.inject({
      method: "POST",
      url: `/api/occurrences/${crashLoopId}/handovers`,
      body: { handler: "herdr-agent", action: "investigate" },
    });

    expect(created.json()).toMatchObject({ requestedBy: null, cancelledBy: null });
  });

  it("refuses the client's handover routes without a device token once sign-in is required", async () => {
    const { app, crashLoopId } = await handoverApp({ authRequired: true });

    const responses = await Promise.all([
      app.inject({
        method: "POST",
        url: `/api/occurrences/${crashLoopId}/handovers`,
        body: { handler: "herdr-agent", action: "investigate" },
      }),
      app.inject({ method: "GET", url: "/api/handovers" }),
      app.inject({ method: "GET", url: "/api/handovers/1" }),
      app.inject({ method: "POST", url: "/api/handovers/1/cancel" }),
    ]);

    expect(responses.map((response) => response.statusCode)).toEqual([401, 401, 401, 401]);
  });

  it("serves a handler without a device token, and gives a device token nothing there", async () => {
    const { app, identity } = await handoverApp({
      authRequired: true,
      handlers: { tokens: new Map([["herdr-agent", "an-example-token-1"]]) },
    });
    const ada = await signIn(app, identity);

    const asHandler = await register(app, "herdr-agent", undefined, {
      authorization: "Bearer an-example-token-1",
    });
    const asDevice = await register(app, "herdr-agent", undefined, ada.headers);

    expect(asHandler.statusCode).toBe(200);
    expect(asDevice.statusCode).toBe(401);
  });

  it("takes no handler at all where people must sign in and no handler has a token", async () => {
    const { app, identity } = await handoverApp({ authRequired: true });
    const ada = await signIn(app, identity);

    const anonymous = await register(app);
    const asDevice = await register(app, "herdr-agent", undefined, ada.headers);

    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json().error).toMatch(/HANDLER_TOKENS/);
    expect(asDevice.statusCode).toBe(401);
  });

  it("tells a handler nobody's name: not in the alert's history, not in its result's reply", async () => {
    const { app, identity, crashLoopId } = await handoverApp();
    const ada = await signIn(app, identity);
    await register(app);
    await app.inject({
      method: "PUT",
      url: `/api/occurrences/${crashLoopId}/reminder`,
      headers: ada.headers,
      body: { remindAt: "2026-11-16T10:00:00Z" },
    });
    await app.inject({
      method: "POST",
      url: `/api/occurrences/${crashLoopId}/handovers`,
      headers: ada.headers,
      body: { handler: "herdr-agent", action: "investigate" },
    });

    const claimed = await app.inject({
      method: "POST",
      url: "/api/handler/v0/handlers/herdr-agent/claim?wait=0",
    });
    const answered = await app.inject({
      method: "POST",
      url: `/api/handler/v0/handovers/${claimed.json().id}/result`,
      headers: { "achtung-claim": claimed.json().claimToken },
      body: { outcome: "failed", error: "Nothing to see" },
    });

    expect(claimed.json().events.map((event: { kind: string }) => event.kind)).toContain(
      "reminder_set",
    );
    expect(claimed.body).not.toContain("Ada Example");
    expect(answered.statusCode).toBe(200);
    expect(answered.json()).toMatchObject({ requestedBy: null, cancelledBy: null });
    expect(answered.body).not.toContain("Ada Example");
  });
});
