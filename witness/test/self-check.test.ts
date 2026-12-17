import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CheckObject } from "../src/check-object.ts";
import { beat, listedChecks, secrets } from "./beats.ts";
import { atMinute, minute, runAlarm, runCron } from "./clock.ts";
import { fakeIrm, type IrmFake } from "./irm.ts";

let irm: IrmFake;

beforeEach(() => {
  irm = fakeIrm();
});

describe("the cron trigger", () => {
  it("beats the canary, then sends the witness's heartbeat to IRM", async () => {
    await runCron();

    expect(irm.heartbeats).toBe(1);
    expect((await listedChecks())["witness-canary"]).toMatchObject({
      status: "ok",
      lastBeatAt: minute(0),
      deadline: minute(4),
    });
    expect(irm.alerts).toEqual([]);
  });

  it("sends a heartbeat on every run", async () => {
    await runCron();
    atMinute(1);
    await runCron();

    expect(irm.heartbeats).toBe(2);
    expect((await listedChecks())["witness-canary"]).toMatchObject({ lastBeatAt: minute(1) });
  });

  it("sends no heartbeat when the canary's Durable Object fails", async () => {
    vi.spyOn(CheckObject.prototype, "beat").mockRejectedValue(new Error("storage is down"));

    await expect(runCron()).rejects.toThrow("storage is down");
    expect(irm.heartbeats).toBe(0);
  });

  it("sends no heartbeat when the canary doesn't hold the beat it accepted", async () => {
    vi.spyOn(CheckObject.prototype, "status").mockResolvedValue(null);

    await expect(runCron()).rejects.toThrow("The canary check did not store its beat");
    expect(irm.heartbeats).toBe(0);
  });

  it("sends no heartbeat when a configured check can't be armed", async () => {
    vi.spyOn(CheckObject.prototype, "arm").mockRejectedValue(new Error("storage is down"));

    await expect(runCron()).rejects.toThrow("storage is down");
    expect(irm.heartbeats).toBe(0);
  });

  it("sends no heartbeat with an invalid configuration", async () => {
    await expect(runCron({ ...env, CHECKS: "[{" })).rejects.toThrow(
      "Invalid configuration: CHECKS: not valid JSON",
    );
    expect(irm.heartbeats).toBe(0);
  });

  it("fails when IRM refuses the heartbeat, without naming its URL", async () => {
    irm.status = 502;

    const failure = await runCron().catch((error: Error) => error.message);

    expect(failure).toBe("The witness's heartbeat was not delivered: IRM answered 502");
  });

  it("stops the heartbeat while IRM hasn't accepted an alert for over five minutes", async () => {
    await beat("prod-eu-cluster", { secret: secrets.prodEu });
    irm.webhookStatus = 404;
    atMinute(3);
    await runAlarm("prod-eu-cluster");

    atMinute(8);
    await runCron();
    expect(irm.heartbeats).toBe(1);

    atMinute(9);
    await expect(runCron()).rejects.toThrow(
      "Grafana IRM does not accept the alerts of: prod-eu-cluster",
    );
    expect(irm.heartbeats).toBe(1);

    irm.webhookStatus = 200;
    atMinute(10);
    await runCron();
    expect(irm.heartbeats).toBe(2);
    expect(irm.alerts.map((alert) => [alert.state, alert.title])).toContainEqual([
      "alerting",
      "Dead man's switch: prod-eu-cluster stopped beating",
    ]);
  });

  it("alerts through the webhook, too, when the cron stopped beating the canary", async () => {
    const canaryAlerts = () =>
      irm.alerts
        .filter((alert) => alert.title.includes("witness-canary"))
        .map((alert) => alert.state);
    await runCron();
    atMinute(4);
    await runAlarm("witness-canary");

    expect(canaryAlerts()).toEqual(["alerting"]);
    expect(irm.alerts[0]?.title).toBe("Dead man's switch: witness-canary stopped beating");

    atMinute(6);
    await runCron();

    expect(canaryAlerts()).toEqual(["alerting", "ok"]);
  });
});
