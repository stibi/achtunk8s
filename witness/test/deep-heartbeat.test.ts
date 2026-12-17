import { beforeEach, describe, expect, it } from "vitest";
import { beat, listedChecks, secrets } from "./beats.ts";
import { atMinute, minute, runAlarm, start } from "./clock.ts";
import { fakeIrm, type IrmFake } from "./irm.ts";

let irm: IrmFake;

beforeEach(() => {
  irm = fakeIrm();
});

// The inbox check: both Watchdogs at most 300 s old, the last ingest at most 900 s.
const alertId = `achtung-witness:inbox:${start}`;

type Age = number | "never" | "absent";

interface Ages {
  /** How many minutes ago each was seen; a minute ago by default. */
  readonly prodEu?: Age;
  readonly prodUs?: Age;
  readonly lastIngest?: Exclude<Age, "absent">;
}

function seen(age: Exclude<Age, "absent">): string | null {
  return age === "never" ? null : new Date(Date.now() - age * 60_000).toISOString();
}

/** A beat of the inbox whose payload reports these ages. */
function inboxBeat({ prodEu = 1, prodUs = 1, lastIngest = 1 }: Ages = {}): Promise<Response> {
  const watchdogs = {
    ...(prodEu === "absent" ? {} : { "prod-eu": seen(prodEu) }),
    ...(prodUs === "absent" ? {} : { "prod-us": seen(prodUs) }),
  };
  return beat("inbox", {
    secret: secrets.inbox,
    payload: { v: 1, lastIngestAt: seen(lastIngest), watchdogs },
  });
}

describe("a beat whose payload passes the check's rules", () => {
  it("keeps the check ok and lists the payload", async () => {
    const response = await inboxBeat();

    expect(await response.json()).toEqual({ status: "ok", deadline: minute(3) });
    expect(irm.alerts).toEqual([]);
    expect((await listedChecks())["inbox"]).toMatchObject({
      status: "ok",
      failures: [],
      payload: {
        v: 1,
        lastIngestAt: minute(-1),
        watchdogs: { "prod-eu": minute(-1), "prod-us": minute(-1) },
      },
    });
  });

  it("accepts ages right at their limits", async () => {
    await inboxBeat({ prodEu: 5, prodUs: 5, lastIngest: 15 });

    expect(irm.alerts).toEqual([]);
  });

  it("drops fields the witness doesn't know", async () => {
    await beat("inbox", {
      secret: secrets.inbox,
      payload: {
        v: 1,
        lastIngestAt: minute(0),
        watchdogs: { "prod-eu": minute(0), "prod-us": minute(0) },
        reachable: ["prod-eu"],
      },
    });

    expect((await listedChecks())["inbox"]?.payload).toEqual({
      v: 1,
      lastIngestAt: minute(0),
      watchdogs: { "prod-eu": minute(0), "prod-us": minute(0) },
    });
  });
});

describe("an on-time beat whose payload fails a rule", () => {
  it("alerts once, however many beats repeat the failure, and resolves when it passes", async () => {
    const response = await inboxBeat({ prodEu: 6 });

    expect(await response.json()).toEqual({ status: "failing", deadline: minute(3) });
    expect(irm.alerts).toEqual([
      {
        alert_uid: alertId,
        state: "alerting",
        title: "Dead man's switch: inbox is beating, but its payload fails",
        message: "- prod-eu's Watchdog is 360 s old, the limit is 300 s",
      },
    ]);

    atMinute(1);
    await inboxBeat({ prodEu: 7 });

    expect(irm.alerts).toHaveLength(1);
    expect((await listedChecks())["inbox"]).toMatchObject({
      status: "failing",
      since: minute(0),
      lastBeatAt: minute(1),
      failures: ["prod-eu's Watchdog is 420 s old, the limit is 300 s"],
    });

    atMinute(2);
    await inboxBeat();

    expect(irm.alerts.slice(1)).toMatchObject([{ alert_uid: alertId, state: "ok" }]);
    expect((await listedChecks())["inbox"]).toMatchObject({ status: "ok", since: null });
  });

  it("names everything that fails", async () => {
    await inboxBeat({ prodEu: "absent", prodUs: "never", lastIngest: 16 });

    expect(irm.alerts.map((alert) => alert.message)).toEqual([
      [
        "- prod-eu's Watchdog is not in the payload",
        "- prod-us's Watchdog was never seen",
        "- last ingest is 960 s old, the limit is 900 s",
      ].join("\n"),
    ]);
  });

  it("alerts when the sender never ingested anything", async () => {
    await inboxBeat({ lastIngest: "never" });

    expect(irm.alerts.map((alert) => alert.message)).toEqual(["- last ingest was never seen"]);
  });

  it("alerts for a beat without a payload", async () => {
    await beat("inbox", { secret: secrets.inbox });

    expect(irm.alerts.map((alert) => alert.message)).toEqual(["- the beat carried no payload"]);
  });

  it("tells IRM again, in the same alert group, when other rules start failing", async () => {
    await inboxBeat({ prodEu: 6 });
    atMinute(1);
    await inboxBeat({ prodEu: 6, prodUs: 6 });

    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", alertId],
      ["alerting", alertId],
    ]);
    expect(irm.alerts[1]?.message).toBe(
      "- prod-eu's Watchdog is 360 s old, the limit is 300 s\n" +
        "- prod-us's Watchdog is 360 s old, the limit is 300 s",
    );
  });

  it("stays one incident when the beats then stop, and resolves once", async () => {
    await inboxBeat({ prodEu: 6 });
    atMinute(3);
    await runAlarm("inbox");

    expect((await listedChecks())["inbox"]).toMatchObject({ status: "missing", since: minute(3) });

    atMinute(5);
    await inboxBeat();

    expect(irm.alerts.map((alert) => [alert.state, alert.title, alert.alert_uid])).toEqual([
      ["alerting", "Dead man's switch: inbox is beating, but its payload fails", alertId],
      ["alerting", "Dead man's switch: inbox stopped beating", alertId],
      ["ok", "Dead man's switch: inbox is beating again", alertId],
    ]);
  });

  it("keeps a missing check's incident open when the beat that returns fails a rule", async () => {
    await inboxBeat();
    atMinute(3);
    await runAlarm("inbox");
    atMinute(4);
    await inboxBeat({ lastIngest: 20 });

    const missedId = `achtung-witness:inbox:${start + 3 * 60_000}`;
    expect(irm.alerts.map((alert) => [alert.state, alert.alert_uid])).toEqual([
      ["alerting", missedId],
      ["alerting", missedId],
    ]);
    expect((await listedChecks())["inbox"]).toMatchObject({ status: "failing", since: minute(4) });
  });
});
