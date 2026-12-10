import { describe, expect, it } from "vitest";
import { appWithDatabase } from "../app.ts";
import { loadFixture } from "../fixtures.ts";
import { enrol, signIn } from "../sign-in.ts";

// Sign-in with device tokens and invite codes (ADR 0028).

describe("sign-in required", () => {
  it("refuses a client route without a token, and says how to sign in", async () => {
    const { app } = await appWithDatabase({ authRequired: true });

    const response = await app.inject({ method: "GET", url: "/api/channels" });

    expect(response.statusCode).toBe(401);
    expect(response.headers["www-authenticate"]).toBe('Bearer realm="achtung"');
    expect(response.json()).toEqual({ error: "Sign in to use this server" });
  });

  it("serves a signed-in device", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const ada = await signIn(app, identity);

    const response = await app.inject({
      method: "GET",
      url: "/api/channels",
      headers: ada.headers,
    });

    expect(response.statusCode).toBe(200);
  });

  it("leaves health and ingest open", async () => {
    const { app } = await appWithDatabase({ authRequired: true });

    const health = await app.inject({ method: "GET", url: "/healthz" });
    const ingest = await app.inject({
      method: "POST",
      url: "/ingest/alertmanager/lab/example-prod",
      body: loadFixture("alertmanager", "firing") as object,
    });

    expect(health.statusCode).toBe(200);
    expect(ingest.statusCode).toBe(200);
  });

  it("refuses the change stream without a token", async () => {
    const { app } = await appWithDatabase({ authRequired: true });

    const response = await app.inject({ method: "GET", url: "/api/events" });

    expect(response.statusCode).toBe(401);
  });
});

describe("sign-in optional (AUTH_REQUIRED=false)", () => {
  it("serves a request without a token, and says sign-in is optional", async () => {
    const { app } = await appWithDatabase({ authRequired: false });

    const channels = await app.inject({ method: "GET", url: "/api/channels" });
    const me = await app.inject({ method: "GET", url: "/api/me" });

    expect(channels.statusCode).toBe(200);
    expect(me.json()).toEqual({ signIn: "optional", me: null });
  });

  it("still refuses a token that isn't valid, so the client knows it was signed out", async () => {
    const { app } = await appWithDatabase({ authRequired: false });

    for (const authorization of [
      `Bearer achtung_${"A".repeat(43)}`,
      "Bearer not-a-token",
      "Basic dXNlcjpwYXNz",
    ]) {
      const response = await app.inject({
        method: "GET",
        url: "/api/channels",
        headers: { authorization },
      });
      expect(response.statusCode).toBe(401);
      expect(response.headers["www-authenticate"]).toContain('error="invalid_token"');
    }
  });

  it("refuses the account's own routes without a token", async () => {
    const { app } = await appWithDatabase({ authRequired: false });

    const devices = await app.inject({ method: "GET", url: "/api/me/devices" });
    const invite = await app.inject({
      method: "POST",
      url: "/api/invites",
      body: { kind: "person" },
    });

    expect(devices.statusCode).toBe(401);
    expect(invite.statusCode).toBe(401);
  });
});

describe("POST /api/enrol", () => {
  it("exchanges a code from the CLI for a token, once", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const { code } = await identity.admin.invite();

    const ada = await enrol(app, code, "  Ada Example ", "Ada's MacBook");
    const again = await app.inject({
      method: "POST",
      url: "/api/enrol",
      body: { code, name: "Mallory", deviceName: "Elsewhere" },
    });
    const me = await app.inject({ method: "GET", url: "/api/me", headers: ada.headers });

    expect(ada.token).toMatch(/^achtung_[A-Za-z0-9_-]{43}$/);
    expect(again.statusCode).toBe(400);
    expect(again.json()).toEqual({ error: "This code is not valid (any more)" });
    expect(me.json()).toMatchObject({
      signIn: "required",
      me: { actor: { id: ada.actorId, name: "Ada Example" }, device: { name: "Ada's MacBook" } },
    });
  });

  it("takes the code however it was typed", async () => {
    const { app, identity } = await appWithDatabase();
    const { code } = await identity.admin.invite();
    const typed = ` ${code.toLowerCase().replaceAll("-", " ").replaceAll("0", "o")} `;

    await expect(enrol(app, typed)).resolves.toMatchObject({ token: expect.any(String) });
  });

  it("refuses an expired code and a made-up one alike", async () => {
    let now = new Date("2026-11-22T08:00:00Z");
    const { app, identity } = await appWithDatabase({ now: () => now });
    const { code } = await identity.admin.invite();
    now = new Date("2026-11-23T08:00:00Z");

    const expired = await app.inject({
      method: "POST",
      url: "/api/enrol",
      body: { code, name: "Ada", deviceName: "Mac" },
    });
    const madeUp = await app.inject({
      method: "POST",
      url: "/api/enrol",
      body: { code: "0000-0000-0000-0000", name: "Ada", deviceName: "Mac" },
    });

    expect(expired.json()).toEqual({ error: "This code is not valid (any more)" });
    expect(madeUp.json()).toEqual(expired.json());
  });

  it("needs a name", async () => {
    const { app, identity } = await appWithDatabase();
    const { code } = await identity.admin.invite();

    const response = await app.inject({
      method: "POST",
      url: "/api/enrol",
      body: { code, name: "   ", deviceName: "Mac" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "A name can't be empty" });
  });

  it("limits attempts per minute", async () => {
    const { app } = await appWithDatabase();
    const attempt = () =>
      app.inject({
        method: "POST",
        url: "/api/enrol",
        body: { code: "nope", name: "Mallory", deviceName: "Mac" },
      });

    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) {
      statuses.push((await attempt()).statusCode);
    }

    expect(statuses.slice(0, 30).every((status) => status === 400)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("logs neither the token nor the code", async () => {
    const logLines: Record<string, unknown>[] = [];
    const { app, identity } = await appWithDatabase({ logLines });
    const { code } = await identity.admin.invite();
    const ada = await enrol(app, code);
    await app.inject({
      method: "POST",
      url: "/api/enrol",
      body: { code, name: "Again", deviceName: "Mac" },
    });

    const logged = JSON.stringify(logLines);
    expect(logged).toContain("enrolment refused");
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(ada.token);
  });
});

describe("invites from the app", () => {
  it("adds another device to the person who asked, keeping their name", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const ada = await signIn(app, identity);

    const invite = await app.inject({
      method: "POST",
      url: "/api/invites",
      headers: ada.headers,
      body: { kind: "device" },
    });
    const laptop = await enrol(app, invite.json().code, "Someone Else", "Ada's laptop");

    expect(laptop.actorId).toBe(ada.actorId);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: laptop.headers });
    expect(me.json().me.actor.name).toBe("Ada Example");
  });

  it("invites someone new", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const ada = await signIn(app, identity);

    const invite = await app.inject({
      method: "POST",
      url: "/api/invites",
      headers: ada.headers,
      body: { kind: "person" },
    });
    const grace = await enrol(app, invite.json().code, "Grace Example");

    expect(grace.actorId).not.toBe(ada.actorId);
  });

  it("voids the invites a device made once it is signed out", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const ada = await signIn(app, identity);
    const invite = await app.inject({
      method: "POST",
      url: "/api/invites",
      headers: ada.headers,
      body: { kind: "person" },
    });

    await identity.admin.revokeDevice(ada.deviceId);
    const response = await app.inject({
      method: "POST",
      url: "/api/enrol",
      body: { code: invite.json().code, name: "Grace", deviceName: "Mac" },
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("devices", () => {
  it("lists the person's devices and revokes one, whose token stops working", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const mac = await signIn(app, identity);
    const invite = await app.inject({
      method: "POST",
      url: "/api/invites",
      headers: mac.headers,
      body: { kind: "device" },
    });
    const laptop = await enrol(app, invite.json().code, "Ada Example", "Ada's laptop");

    const listed = await app.inject({
      method: "GET",
      url: "/api/me/devices",
      headers: mac.headers,
    });
    const revoked = await app.inject({
      method: "DELETE",
      url: `/api/me/devices/${laptop.deviceId}`,
      headers: mac.headers,
    });
    const afterwards = await app.inject({
      method: "GET",
      url: "/api/channels",
      headers: laptop.headers,
    });

    expect(listed.json().devices.map((device: { name: string }) => device.name)).toEqual([
      "Ada Example's Mac",
      "Ada's laptop",
    ]);
    expect(revoked.json().devices).toEqual([expect.objectContaining({ id: mac.deviceId })]);
    expect(afterwards.statusCode).toBe(401);
  });

  it("signs out: revoking this device", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const ada = await signIn(app, identity);

    await app.inject({
      method: "DELETE",
      url: `/api/me/devices/${ada.deviceId}`,
      headers: ada.headers,
    });
    const me = await app.inject({ method: "GET", url: "/api/me", headers: ada.headers });

    expect(me.statusCode).toBe(401);
  });

  it("can't revoke someone else's device", async () => {
    const { app, identity } = await appWithDatabase({ authRequired: true });
    const ada = await signIn(app, identity);
    const grace = await signIn(app, identity, "Grace Example");

    const response = await app.inject({
      method: "DELETE",
      url: `/api/me/devices/${grace.deviceId}`,
      headers: ada.headers,
    });

    expect(response.statusCode).toBe(404);
    const stillIn = await app.inject({ method: "GET", url: "/api/me", headers: grace.headers });
    expect(stillIn.statusCode).toBe(200);
  });
});

describe("the change stream", () => {
  it("ends once its device is signed out", async () => {
    const { app, identity } = await appWithDatabase({
      authRequired: true,
      events: { keepaliveMs: 50 },
    });
    const ada = await signIn(app, identity);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const response = await fetch(`${address}/api/events`, { headers: ada.headers });
    const reader = response.body!.getReader();
    await reader.read();

    await identity.admin.revokeDevice(ada.deviceId);
    // The server drops the connection: the read ends, or fails as cut off.
    const ended = async (): Promise<boolean> => {
      for (;;) {
        const { done } = await reader.read();
        if (done) {
          return true;
        }
      }
    };

    await expect(ended().catch(() => true)).resolves.toBe(true);
  });
});
