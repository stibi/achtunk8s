import { describe, expect, it } from "vitest";
import { type PastFiring, routingActivity } from "../../src/domain/notification-activity.ts";
import type { NotificationRoute } from "../../src/domain/notification-route.ts";

function firing(occurrenceId: number, labels: Record<string, string>, channel = "web"): PastFiring {
  return {
    occurrenceId,
    title: labels["alertname"] ?? "Alert",
    labels,
    severity: "warning",
    instance: "prod",
    channel,
    at: new Date(Date.UTC(2026, 11, 13, 12, 0, -occurrenceId)),
  };
}

function route(overrides: Partial<NotificationRoute>): NotificationRoute {
  return {
    destination: "team",
    format: "default",
    match: {},
    resolved: true,
    resent: false,
    ...overrides,
  };
}

describe("routingActivity (ADR 0031)", () => {
  const firings = [
    firing(1, { alertname: "PodDown", namespace: "payments" }),
    firing(2, { alertname: "DiskFull", namespace: "payments" }),
    firing(3, { alertname: "PodDown", namespace: "shop" }, "shop"),
    firing(4, { alertname: "Watchdog" }),
  ];

  it("counts what each route would have posted, and what an earlier route took from it", () => {
    const activity = routingActivity(
      [
        route({ destination: "payments", match: { namespace: ["payments"] } }),
        route({ destination: "payments", match: { alertname: ["PodDown"] } }),
        route({ destination: "everyone", match: { alertname: { not: ["Watchdog"] } } }),
        route({ destination: "nobody", channel: ["nowhere"] }),
      ],
      firings,
      5,
    );

    expect(activity.routes.map(({ sends, shadowed }) => [sends, shadowed])).toEqual([
      [2, 0],
      [1, 1],
      [3, 0],
      [0, 0],
    ]);
    expect(activity.routes[1]?.latest.map(({ occurrenceId }) => occurrenceId)).toEqual([3]);
    expect(activity.destinations).toEqual(
      new Map([
        ["payments", 3],
        ["everyone", 3],
      ]),
    );
  });

  it("keeps the newest few firings per route, and ignores a route turned off", () => {
    const activity = routingActivity(
      [route({ destination: "a", enabled: false }), route({ destination: "a" })],
      firings,
      2,
    );

    expect(activity.routes[0]).toEqual({ sends: 0, shadowed: 0, latest: [] });
    expect(activity.routes[1]?.sends).toBe(4);
    expect(activity.routes[1]?.latest.map(({ occurrenceId }) => occurrenceId)).toEqual([1, 2]);
  });
});
