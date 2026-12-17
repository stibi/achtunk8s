import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckObject } from "../src/check-object.ts";
import { beat, listedChecks, secrets } from "./beats.ts";
import { atMinute, minute, runAlarm, runCron, start } from "./clock.ts";
import { fakeIrm, type IrmFake } from "./irm.ts";

let irm: IrmFake;

beforeEach(() => {
  irm = fakeIrm();
});

// prod-eu-cluster beats every 60 s with 120 s of grace: its deadline is 3 minutes away.
const alertId = `achtung-witness:prod-eu-cluster:${start + 3 * 60_000}`;

function liveness(): Promise<Response> {
  return beat("prod-eu-cluster", { secret: secrets.prodEu });
}

describe("a check whose beats stop", () => {
  it("alerts once when the deadline passes, and resolves once when a beat returns", async () => {
    expect((await liveness()).status).toBe(200);
    expect(irm.alerts).toEqual([]);

    atMinute(3);
    expect(await runAlarm("prod-eu-cluster")).toBe(true);

    expect(irm.alerts).toEqual([
      {
        alert_uid: alertId,
        state: "alerting",
        title: "Dead man's switch: prod-eu-cluster stopped beating",
        message:
          `No heartbeat by ${minute(3)}; the last one arrived: ${minute(0)}. ` +
          "Expected every 60 s, with 120 s of grace.",
      },
    ]);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      status: "missing",
      since: minute(3),
      lastBeatAt: minute(0),
      lastNotification: { state: "alerting", sentAt: minute(3) },
      undelivered: 0,
    });
    // Missing is final until a beat: nothing is left to wake up for.
    expect(await runAlarm("prod-eu-cluster")).toBe(false);

    atMinute(10);
    const response = await liveness();

    expect(await response.json()).toEqual({ status: "ok", deadline: minute(13) });
    expect(irm.alerts.slice(1)).toEqual([
      {
        alert_uid: alertId,
        state: "ok",
        title: "Dead man's switch: prod-eu-cluster is beating again",
        message: `A heartbeat arrived at ${minute(10)}, and it passes the check's rules.`,
      },
    ]);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({ status: "ok", since: null });
  });

  it("alerts once when the platform runs the alarm again", async () => {
    await liveness();
    atMinute(3);
    await runAlarm("prod-eu-cluster");

    const check = env.CHECK_OBJECTS.getByName("prod-eu-cluster");
    await runInDurableObject(check, (instance: CheckObject) => instance.alarm());
    atMinute(4);
    await runInDurableObject(check, (instance: CheckObject) => instance.alarm());

    expect(irm.alerts.map((alert) => alert.state)).toEqual(["alerting"]);
  });

  it("opens a new incident, with its own alert id, each time the beats stop", async () => {
    await liveness();
    atMinute(3);
    await runAlarm("prod-eu-cluster");
    atMinute(10);
    await liveness();
    atMinute(13);
    await runAlarm("prod-eu-cluster");

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", alertId],
      ["ok", alertId],
      ["alerting", `achtung-witness:prod-eu-cluster:${start + 13 * 60_000}`],
    ]);
  });

  it("does nothing when a beat moved the deadline after the alarm was set", async () => {
    await liveness();
    atMinute(1);
    await liveness();

    atMinute(3);
    await runAlarm("prod-eu-cluster");

    expect(irm.alerts).toEqual([]);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      status: "ok",
      deadline: minute(4),
    });
    atMinute(4);
    await runAlarm("prod-eu-cluster");
    expect(irm.alerts.map((alert) => alert.state)).toEqual(["alerting"]);
  });
});

describe("a missed beat while Grafana IRM is unavailable", () => {
  it("keeps the alert and delivers it once, on a later try", async () => {
    await liveness();
    irm.status = 503;
    atMinute(3);
    await runAlarm("prod-eu-cluster");

    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      status: "missing",
      lastNotification: null,
      undelivered: 1,
    });

    atMinute(4);
    expect(await runAlarm("prod-eu-cluster")).toBe(true);
    expect(irm.alerts).toEqual([]);

    irm.status = 200;
    atMinute(5);
    expect(await runAlarm("prod-eu-cluster")).toBe(true);

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", alertId],
    ]);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      lastNotification: { state: "alerting", sentAt: minute(5) },
      undelivered: 0,
    });
    expect(await runAlarm("prod-eu-cluster")).toBe(false);
  });

  it("sends only the resolve when the beat returns before the alert got through", async () => {
    await liveness();
    irm.status = 503;
    atMinute(3);
    await runAlarm("prod-eu-cluster");

    irm.status = 200;
    atMinute(4);
    await liveness();

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([["ok", alertId]]);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      status: "ok",
      undelivered: 0,
    });
  });

  it("retries a resolve that IRM refused", async () => {
    await liveness();
    atMinute(3);
    await runAlarm("prod-eu-cluster");
    irm.status = 500;
    atMinute(4);
    await liveness();

    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      status: "ok",
      undelivered: 1,
    });

    irm.status = 200;
    atMinute(5);
    await runAlarm("prod-eu-cluster");

    expect(irm.alerts.map((alert) => alert.state)).toEqual(["alerting", "ok"]);
    // The check is still watched: the next alarm is its deadline.
    atMinute(7);
    await runAlarm("prod-eu-cluster");
    expect(irm.alerts.map((alert) => alert.state)).toEqual(["alerting", "ok", "alerting"]);
  });
});

describe("a configured check nobody beats", () => {
  it("is watched from the first cron run, and alerts when no first beat arrives", async () => {
    await runCron();

    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      status: "waiting",
      lastBeatAt: null,
      deadline: minute(3),
    });

    atMinute(3);
    await runAlarm("prod-eu-cluster");

    expect(irm.alerts).toMatchObject([
      {
        alert_uid: alertId,
        state: "alerting",
        message:
          `No heartbeat by ${minute(3)}; the last one arrived: never. ` +
          "Expected every 60 s, with 120 s of grace.",
      },
    ]);
  });

  it("keeps its first deadline over later cron runs", async () => {
    await runCron();
    atMinute(1);
    await runCron();

    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({ deadline: minute(3) });
  });
});

describe("a check whose alarm didn't run", () => {
  it("is alerted for by the next cron run when the alarm was lost", async () => {
    await liveness();
    const check = env.CHECK_OBJECTS.getByName("prod-eu-cluster");
    await runInDurableObject(check, (_instance, state) => state.storage.deleteAlarm());

    atMinute(5);
    await runCron();

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", alertId],
    ]);
  });

  it("is alerted for by the next cron run when the alarm is late", async () => {
    await liveness();

    atMinute(5);
    await runCron();

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", alertId],
    ]);
    // The late alarm then finds nothing left to do.
    await runAlarm("prod-eu-cluster");
    expect(irm.alerts).toHaveLength(1);
  });

  it("has its waiting alert delivered by the next cron run", async () => {
    await liveness();
    irm.status = 503;
    atMinute(3);
    await runAlarm("prod-eu-cluster");

    irm.status = 200;
    atMinute(4);
    await runCron();

    expect(irm.alerts.map((alert) => alert.state)).toEqual(["alerting"]);
  });
});

describe("a beat that returns while the alert is on its way to IRM", () => {
  it("waits, so IRM gets the alert before its resolve", async () => {
    await liveness();
    let answer = (): void => undefined;
    irm.busy = new Promise((resolve) => {
      answer = resolve;
    });
    atMinute(3);
    const alarm = runAlarm("prod-eu-cluster");
    const returned = liveness();
    irm.busy = null;
    answer();
    await Promise.all([alarm, returned]);

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", alertId],
      ["ok", alertId],
    ]);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({
      status: "ok",
      undelivered: 0,
    });
  });
});

describe("a crash between IRM's answer and recording it", () => {
  it("sends the alert again with the same alert id, which IRM groups", async () => {
    await liveness();
    const check = env.CHECK_OBJECTS.getByName("prod-eu-cluster");
    atMinute(3);
    const crashed = runInDurableObject(check, async (instance: CheckObject, state) => {
      // The first store holds the alert to send; the second, after IRM accepted it, fails.
      const store = state.storage.put.bind(state.storage) as (
        key: string,
        value: unknown,
      ) => Promise<void>;
      let stores = 0;
      const put = vi.spyOn(state.storage, "put").mockImplementation((async (
        key: string,
        value: unknown,
      ) => {
        stores += 1;
        if (stores === 2) {
          throw new Error("storage is down");
        }
        await store(key, value);
      }) as typeof state.storage.put);
      try {
        await instance.alarm();
      } finally {
        put.mockRestore();
      }
    });
    await expect(crashed).rejects.toThrow("storage is down");
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({ undelivered: 1 });

    atMinute(4);
    await runAlarm("prod-eu-cluster");

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", alertId],
      ["alerting", alertId],
    ]);
    expect((await listedChecks())["prod-eu-cluster"]).toMatchObject({ undelivered: 0 });
  });
});

describe("a check removed from the configuration", () => {
  it("is forgotten when its alarm runs, without an alert", async () => {
    const retired = env.CHECK_OBJECTS.getByName("retired-cluster");
    await runInDurableObject(retired, async (_instance, state) => {
      await state.storage.put("state", {
        checkId: "retired-cluster",
        lastBeat: null,
        deadline: start,
        incident: null,
        outbox: [],
        lastSent: null,
      });
      await state.storage.setAlarm(start);
    });

    atMinute(1);
    await runAlarm("retired-cluster");

    expect(irm.alerts).toEqual([]);
    expect(await retired.status()).toBeNull();
    expect(await runAlarm("retired-cluster")).toBe(false);
  });
});
