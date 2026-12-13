import type { MetricsBackend } from "../src/services/metrics.ts";
import {
  claimFillingUp,
  crashLoop,
  deliver,
  filesystemFillingUp,
  inodesFillingUp,
  targetDown,
} from "./api.ts";
import { appWithDatabase, type TestAppOptions } from "./app.ts";
import type { PrometheusStub } from "./prometheus-stub.ts";
import { signIn } from "./sign-in.ts";

// The app the graph tests ask (ADR 0026). crashLoop fires at 08:15:30 for the pod
// example-prod/api-7c9d8b6f5-x2k4q; targetDown names no pod; the disk alerts name a node's
// filesystem, a PVC, and the filesystem's inodes. All are delivered to the instance "lab".
export const now = new Date("2026-10-13T09:00:20Z");
/** The firing alert's window's start, in unix seconds: 3 hours before `now`, to the minute. */
export const windowStart = Date.parse("2026-10-13T06:00:00Z") / 1000;

export function backendFor(
  stub: PrometheusStub,
  extra: Partial<MetricsBackend> = {},
): Record<string, MetricsBackend> {
  return { lab: { url: stub.url, auth: null, headers: {}, matchers: {}, ...extra } };
}

/**
 * The app with the alerts, the ids of their occurrences, and a device's headers when sign-in
 * is required.
 */
export async function appWithAlerts(options: TestAppOptions = {}) {
  const { app, services, identity } = await appWithDatabase({ now: () => now, ...options });
  const alerts = [crashLoop, targetDown, filesystemFillingUp, claimFillingUp, inodesFillingUp];
  await deliver(services, alerts, "2026-10-13T08:30:00Z", "ops", "lab");
  const headers = options.authRequired ? (await signIn(app, identity)).headers : {};
  const response = await app.inject({ method: "GET", url: "/api/occurrences", headers });
  const idOf = (title: string) =>
    response.json().occurrences.find((occurrence: { title: string }) => occurrence.title === title)
      .id as number;
  return {
    app,
    headers,
    pod: idOf(crashLoop.title),
    noPod: idOf(targetDown.title),
    filesystem: idOf(filesystemFillingUp.title),
    claim: idOf(claimFillingUp.title),
    inodes: idOf(inodesFillingUp.title),
  };
}

/** A minute's samples from the window's start. */
export const samples = (...values: string[]): [number, string][] =>
  values.map((value, index) => [windowStart + index * 60, value]);

/** A point's time, `minutes` after the window's start, as the API writes it. */
export const at = (minutes: number) => new Date((windowStart + minutes * 60) * 1000).toISOString();

/** A disk's window's start, in unix seconds: a day before `now`, to its 10-minute step. */
const diskWindowStart = Date.parse("2026-10-12T09:00:00Z") / 1000;

/** Samples every 10 minutes from `from` minutes after a disk's window's start. */
export const diskSamples = (from: number, ...values: number[]): [number, string][] =>
  values.map((value, index) => [diskWindowStart + (from + index * 10) * 60, String(value)]);
