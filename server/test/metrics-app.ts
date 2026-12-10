import type { MetricsBackend } from "../src/services/metrics.ts";
import { crashLoop, deliver, targetDown } from "./api.ts";
import { appWithDatabase, type TestAppOptions } from "./app.ts";
import type { PrometheusStub } from "./prometheus-stub.ts";
import { signIn } from "./sign-in.ts";

// The app the graph tests ask (ADR 0026). crashLoop fires at 08:15:30 for the pod
// example-prod/api-7c9d8b6f5-x2k4q; targetDown names no pod. Both are delivered to the
// instance "lab".
export const now = new Date("2026-10-13T09:00:20Z");
/** The firing alert's window's start, in unix seconds: 3 hours before `now`, to the minute. */
export const windowStart = Date.parse("2026-10-13T06:00:00Z") / 1000;

export function backendFor(
  stub: PrometheusStub,
  extra: Partial<MetricsBackend> = {},
): Record<string, MetricsBackend> {
  return { lab: { url: stub.url, auth: null, headers: {}, matchers: {}, ...extra } };
}

/** The app with both alerts, the ids of their occurrences, and a device's headers when sign-in is required. */
export async function appWithAlerts(options: TestAppOptions = {}) {
  const { app, services, identity } = await appWithDatabase({ now: () => now, ...options });
  await deliver(services, [crashLoop, targetDown], "2026-10-13T08:30:00Z", "ops", "lab");
  const headers = options.authRequired ? (await signIn(app, identity)).headers : {};
  const response = await app.inject({ method: "GET", url: "/api/occurrences", headers });
  const idOf = (title: string) =>
    response.json().occurrences.find((occurrence: { title: string }) => occurrence.title === title)
      .id as number;
  return { app, headers, pod: idOf(crashLoop.title), noPod: idOf(targetDown.title) };
}

/** A minute's samples from the window's start. */
export const samples = (...values: string[]): [number, string][] =>
  values.map((value, index) => [windowStart + index * 60, value]);

/** A point's time, `minutes` after the window's start, as the API writes it. */
export const at = (minutes: number) => new Date((windowStart + minutes * 60) * 1000).toISOString();
