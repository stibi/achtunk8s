import { beforeEach, describe, expect, it } from "vitest";
import { beat, call, listedChecks, readToken, secrets } from "./beats.ts";
import { minute } from "./clock.ts";
import { fakeIrm } from "./irm.ts";

beforeEach(() => {
  fakeIrm();
});

function checks(authorization?: string): Promise<Response> {
  return call(
    new Request("https://witness.example.com/checks", {
      headers: authorization === undefined ? {} : { Authorization: authorization },
    }),
  );
}

describe("GET /checks", () => {
  it.each([
    ["no token", undefined],
    ["another token", "Bearer made-up-read-token-of-the-witness-testz"],
    ["a sender's secret", `Bearer ${secrets.inbox}`],
    ["the token without the scheme", readToken],
  ])("refuses %s", async (_name, authorization) => {
    const response = await checks(authorization);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "a valid bearer token is required" });
  });

  it("lists every configured check and the canary, also before anything beat", async () => {
    const response = await checks(`Bearer ${readToken}`);

    expect(response.status).toBe(200);
    const waiting = {
      status: "waiting",
      lastBeatAt: null,
      deadline: null,
      since: null,
      failures: [],
      payload: null,
      lastNotification: null,
      undelivered: 0,
    };
    expect(await response.json()).toEqual({
      checks: [
        { id: "inbox", intervalSeconds: 60, graceSeconds: 120, ...waiting },
        { id: "prod-eu-cluster", intervalSeconds: 60, graceSeconds: 120, ...waiting },
        { id: "witness-canary", intervalSeconds: 60, graceSeconds: 180, ...waiting },
      ],
    });
  });

  it("shows a beaten check's last beat and deadline", async () => {
    await beat("prod-eu-cluster", { secret: secrets.prodEu });

    expect((await listedChecks())["prod-eu-cluster"]).toEqual({
      id: "prod-eu-cluster",
      status: "ok",
      intervalSeconds: 60,
      graceSeconds: 120,
      lastBeatAt: minute(0),
      deadline: minute(3),
      since: null,
      failures: [],
      payload: null,
      lastNotification: null,
      undelivered: 0,
    });
  });

  it("answers 404 to anything else", async () => {
    const response = await call(new Request("https://witness.example.com/"));

    expect(response.status).toBe(404);
  });
});
