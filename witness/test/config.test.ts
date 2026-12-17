import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const check = { id: "inbox", sender: "inbox", intervalSeconds: 60, graceSeconds: 120 };

function withChecks(checks: unknown): Cloudflare.Env {
  return { ...env, CHECKS: JSON.stringify(checks) };
}

describe("loadConfig", () => {
  it("reads the checks, with no rules unless a check names some", () => {
    const { checks } = loadConfig(env);

    expect(checks.map(({ id, rules }) => [id, rules.length])).toEqual([
      ["inbox", 2],
      ["prod-eu-cluster", 0],
    ]);
  });

  it.each([
    ["two checks with one id", [check, check], "CHECKS: the id inbox is taken"],
    [
      "the canary's id",
      [{ ...check, id: "witness-canary" }],
      "CHECKS: the id witness-canary is taken",
    ],
    [
      "a sender without a secret",
      [{ ...check, sender: "prod-us" }],
      "CHECKS: inbox's sender prod-us has no secret in SENDER_SECRETS",
    ],
    ["an id that is not a lowercase name", [{ ...check, id: "Inbox" }], "CHECKS.0.id"],
    ["an interval under 10 s", [{ ...check, intervalSeconds: 5 }], "CHECKS.0.intervalSeconds"],
    ["a rule it doesn't know", [{ ...check, rules: [{ kind: "disk" }] }], "CHECKS.0.rules.0.kind"],
    ["a field it doesn't know", [{ ...check, graceSecond: 5 }], "CHECKS.0"],
  ])("rejects %s", (_name, checks, problem) => {
    expect(() => loadConfig(withChecks(checks))).toThrow(problem);
  });

  it.each([
    ["a sender secret under 32 characters", { SENDER_SECRETS: '{"inbox":["short"]}' }],
    [
      "three secrets for a sender",
      { SENDER_SECRETS: JSON.stringify({ inbox: Array(3).fill("x".repeat(32)) }) },
    ],
    ["a read token under 32 characters", { READ_TOKEN: "short" }],
    ["a plain HTTP webhook URL", { IRM_WEBHOOK_URL: "http://irm.example.com/hook" }],
    ["a missing heartbeat URL", { IRM_HEARTBEAT_URL: undefined }],
  ])("rejects %s", (_name, bindings) => {
    expect(() => loadConfig({ ...env, ...bindings } as Cloudflare.Env)).toThrow(
      "Invalid configuration",
    );
  });

  it("names what is wrong without quoting a secret", () => {
    const secret = "a-secret-that-is-too-short";

    expect(() =>
      loadConfig({
        ...env,
        SENDER_SECRETS: JSON.stringify({ inbox: [secret] }),
        READ_TOKEN: secret,
      }),
    ).toThrow(expect.not.stringContaining(secret));
  });
});
