import { describe, expect, it } from "vitest";
import {
  deliveriesFor,
  type NotificationRoute,
  type RoutedAlert,
} from "../../src/domain/notification-route.ts";

const alert: RoutedAlert = {
  labels: { alertname: "KubePodCrashLooping", namespace: "payments", pod: "api-0" },
  severity: "warning",
  instance: "prod",
  channel: "platform",
};

function route(overrides: Partial<NotificationRoute> = {}): NotificationRoute {
  return {
    destination: "team",
    format: "default",
    match: {},
    resolved: true,
    resent: false,
    ...overrides,
  };
}

const destinations = (
  routes: NotificationRoute[],
  kind: Parameters<typeof deliveriesFor>[2] = "fired",
) => deliveriesFor(routes, alert, kind).map(({ destination }) => destination);

describe("deliveriesFor", () => {
  it("sends to every destination whose route matches, once each, in the first route's format", () => {
    const routes = [
      route({ destination: "a", format: "first" }),
      route({ destination: "b", severity: ["critical"] }),
      route({ destination: "a", format: "second" }),
      route({ destination: "c", instance: ["prod"], channel: ["platform", "web"] }),
    ];

    expect(deliveriesFor(routes, alert, "fired")).toEqual([
      { destination: "a", format: "first" },
      { destination: "c", format: "default" },
    ]);
  });

  it("matches labels by value, list, not, regex and presence", () => {
    const matches = (match: NotificationRoute["match"]) =>
      destinations([route({ match })]).length === 1;

    expect(matches({ namespace: ["payments"] })).toBe(true);
    expect(matches({ namespace: ["checkout", "payments"], pod: ["api-0"] })).toBe(true);
    expect(matches({ namespace: ["checkout"] })).toBe(false);
    expect(matches({ team: ["payments"] })).toBe(false);
    expect(matches({ alertname: { not: ["Watchdog"] } })).toBe(true);
    expect(matches({ team: { not: ["payments"] } })).toBe(true);
    expect(matches({ namespace: { not: ["payments"] } })).toBe(false);
    expect(matches({ pod: { regex: "api-\\d+" } })).toBe(true);
    // The whole value must match, as in Alertmanager.
    expect(matches({ pod: { regex: "api" } })).toBe(false);
    expect(matches({ team: { regex: ".*" } })).toBe(false);
    expect(matches({ pod: { present: true } })).toBe(true);
    expect(matches({ team: { present: false } })).toBe(true);
    expect(matches({ constructor: { present: true } })).toBe(false);
  });

  it("skips a route turned off, so the next one for its destination decides", () => {
    const routes = [
      route({ destination: "a", format: "off", enabled: false }),
      route({ destination: "a", format: "on", enabled: true }),
      route({ destination: "b", enabled: false }),
    ];

    expect(deliveriesFor(routes, alert, "fired")).toEqual([{ destination: "a", format: "on" }]);
  });

  it("posts resolves and resends only where the first matching route asks for them", () => {
    const routes = [
      route({ destination: "quiet", resolved: false }),
      route({ destination: "chatty", resent: true }),
      route({ destination: "quiet", resolved: true }),
    ];

    expect(destinations(routes, "fired")).toEqual(["quiet", "chatty"]);
    expect(destinations(routes, "reopened")).toEqual(["quiet", "chatty"]);
    expect(destinations(routes, "resolved")).toEqual(["chatty"]);
    expect(destinations(routes, "resent")).toEqual(["chatty"]);
  });
});
