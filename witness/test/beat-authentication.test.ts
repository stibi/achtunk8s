import { beforeEach, describe, expect, it } from "vitest";
import { beat, call, listedChecks, secrets, signedBeat } from "./beats.ts";
import { start } from "./clock.ts";
import { fakeIrm } from "./irm.ts";

beforeEach(() => {
  fakeIrm();
});

async function refused(response: Response, status: number): Promise<string> {
  expect(response.status).toBe(status);
  // Nothing was recorded for any check.
  const beaten = Object.values(await listedChecks()).filter((check) => check.status !== "waiting");
  expect(beaten).toEqual([]);
  return (await response.json<{ error: string }>()).error;
}

describe("POST /beat/<check>", () => {
  it("accepts a beat signed with the sender's secret", async () => {
    const response = await beat("prod-eu-cluster", { secret: secrets.prodEu });

    expect(response.status).toBe(200);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({ status: "ok" });
  });

  it("accepts the sender's previous secret, while it is being rotated", async () => {
    const response = await beat("inbox", { secret: secrets.inboxPrevious });

    expect(response.status).toBe(200);
  });

  it("refuses a beat signed with another secret", async () => {
    const response = await beat("prod-eu-cluster", {
      secret: "not-the-secret-of-the-prod-eu-sender",
    });

    expect(await refused(response, 401)).toBe("the signature does not match");
  });

  it("refuses a beat signed with another sender's secret", async () => {
    const response = await beat("prod-eu-cluster", { secret: secrets.inbox });

    expect(await refused(response, 401)).toBe("the signature does not match");
  });

  it("refuses a beat whose signature was made for another check", async () => {
    const response = await beat("inbox", { secret: secrets.inbox, signedFor: "inbox-staging" });

    expect(await refused(response, 401)).toBe("the signature does not match");
  });

  it("refuses a body that was changed after signing", async () => {
    const signed = await signedRequest();
    const response = await call(new Request(signed, { body: '{"v":1}' }));

    expect(await refused(response, 401)).toBe("the signature does not match");
  });

  it.each([
    ["old", -301_000],
    ["ahead", 301_000],
  ])("refuses a correctly signed beat whose timestamp is too %s", async (_name, skew) => {
    const response = await beat("prod-eu-cluster", {
      secret: secrets.prodEu,
      sentAt: start + skew,
    });

    expect(await refused(response, 401)).toBe(
      "X-Witness-Timestamp is too far from the witness's clock",
    );
  });

  it("accepts a timestamp within five minutes of its clock", async () => {
    const response = await beat("prod-eu-cluster", {
      secret: secrets.prodEu,
      sentAt: start - 299_000,
    });

    expect(response.status).toBe(200);
  });

  it("refuses a beat without the signature headers", async () => {
    const response = await call(
      new Request("https://witness.example.com/beat/prod-eu-cluster", { method: "POST" }),
    );

    expect(await refused(response, 401)).toBe(
      "X-Witness-Timestamp and X-Witness-Signature are required",
    );
  });

  it.each([
    ["X-Witness-Timestamp", "yesterday", "X-Witness-Timestamp is not a Unix time in seconds"],
    ["X-Witness-Signature", "v2=abcd", "X-Witness-Signature is not v1=<64 hex digits>"],
  ])("refuses a malformed %s", async (header, value, error) => {
    const signed = await signedRequest();
    signed.headers.set(header, value);

    expect(await refused(await call(signed), 401)).toBe(error);
  });

  it("answers 404 for a check that is not configured", async () => {
    const response = await beat("prod-us-cluster", { secret: secrets.prodEu });

    expect(await refused(response, 404)).toBe("not found");
  });

  it("answers 404 for the witness's own canary, whatever signs it", async () => {
    const response = await beat("witness-canary", { secret: secrets.inbox });

    expect(await refused(response, 404)).toBe("not found");
  });

  it("refuses a signed payload that is not version 1, and doesn't count it as a beat", async () => {
    const response = await beat("inbox", { secret: secrets.inbox, payload: { v: 2 } });

    expect(await refused(response, 400)).toContain("not a version 1 payload");
  });

  it("refuses a signed body that is not a payload object", async () => {
    const response = await beat("inbox", { secret: secrets.inbox, payload: "alive" });

    expect(await refused(response, 400)).toContain("not a version 1 payload");
  });

  it("refuses a body over 16 KB", async () => {
    const response = await beat("inbox", { secret: secrets.inbox, payload: "x".repeat(17_000) });

    expect(await refused(response, 413)).toBe("the body is over 16384 bytes");
  });

  it("refuses a body that announces over 16 KB without reading it", async () => {
    const response = await call(
      new Request("https://witness.example.com/beat/inbox", {
        method: "POST",
        headers: { "Content-Length": "17000" },
        body: new ReadableStream({
          pull() {
            throw new Error("the body was read");
          },
        }),
      }),
    );

    expect(await refused(response, 413)).toBe("the body is over 16384 bytes");
  });

  it.each(["GET", "PUT", "DELETE"])("answers 404 to %s", async (method) => {
    const response = await call(
      new Request("https://witness.example.com/beat/prod-eu-cluster", { method }),
    );

    expect(response.status).toBe(404);
  });
});

/** A valid liveness beat for prod-eu-cluster, to tamper with. */
function signedRequest(): Promise<Request> {
  return signedBeat("prod-eu-cluster", { secret: secrets.prodEu });
}
