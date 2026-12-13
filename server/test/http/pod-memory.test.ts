import { describe, expect, it } from "vitest";
import { getJson } from "../api.ts";
import { appWithAlerts, at, backendFor, samples, windowStart } from "../metrics-app.ts";
import { startPrometheusStub } from "../prometheus-stub.ts";

// The pod's memory (ADR 0026): pod-cpu's sibling, so only what differs is tested here.
describe("GET /api/occurrences/{id}/metrics/pod-memory", () => {
  const mi = (count: number) => String(count * 2 ** 20);

  it("answers each container's memory, request, limit and OOM kills, in bytes, over the same window", async () => {
    const stub = await startPrometheusStub();
    stub.answer = (promql) => {
      if (promql.includes("container_memory_working_set_bytes")) {
        // Climbs to the limit and stops: killed, restarted two minutes later.
        return [{ metric: { container: "api" }, values: samples(mi(300), mi(511), "NaN", mi(90)) }];
      }
      if (promql.includes("kube_pod_container_resource_limits")) {
        return [{ metric: { container: "api" }, values: samples(mi(512), mi(512)) }];
      }
      if (promql.includes("kube_pod_container_status_restarts_total")) {
        return [{ metric: { container: "api" }, values: [[windowStart + 3 * 60, "1"]] }];
      }
      return [];
    };
    const { app, pod } = await appWithAlerts({ metrics: backendFor(stub) });

    const { status, body } = await getJson(app, `/api/occurrences/${pod}/metrics/pod-memory`);

    expect(status).toBe(200);
    expect(body).toEqual({
      panel: "pod-memory",
      unit: "bytes",
      from: "2026-10-13T06:00:00.000Z",
      to: "2026-10-13T09:00:00.000Z",
      stepSeconds: 60,
      series: [
        {
          name: "api",
          role: "usage",
          points: [
            { at: at(0), value: 300 * 2 ** 20 },
            { at: at(1), value: 511 * 2 ** 20 },
            { at: at(3), value: 90 * 2 ** 20 },
          ],
        },
        {
          name: "api",
          role: "limit",
          points: [
            { at: at(0), value: 512 * 2 ** 20 },
            { at: at(1), value: 512 * 2 ** 20 },
          ],
        },
        { name: "api", role: "oom-kill", points: [{ at: at(3), value: 1 }] },
      ],
      truncated: false,
      fullAt: null,
    });
    expect(stub.requests).toHaveLength(4);
  });

  it("is cached apart from pod-cpu", async () => {
    const stub = await startPrometheusStub();
    const { app, pod } = await appWithAlerts({ metrics: backendFor(stub) });

    await getJson(app, `/api/occurrences/${pod}/metrics/pod-cpu`);
    await getJson(app, `/api/occurrences/${pod}/metrics/pod-memory`);
    await getJson(app, `/api/occurrences/${pod}/metrics/pod-memory`);

    expect(stub.requests).toHaveLength(3 + 4);
  });

  it("needs sign-in, like every client route", async () => {
    const stub = await startPrometheusStub();
    const { app, headers, pod } = await appWithAlerts({
      metrics: backendFor(stub),
      authRequired: true,
    });
    const url = `/api/occurrences/${pod}/metrics/pod-memory`;

    const anonymous = await app.inject({ method: "GET", url });
    const signedIn = await app.inject({ method: "GET", url, headers });

    expect(anonymous.statusCode).toBe(401);
    expect(signedIn.statusCode).toBe(200);
  });

  it("answers 404 for an alert without a pod", async () => {
    const stub = await startPrometheusStub();
    const { app, noPod } = await appWithAlerts({ metrics: backendFor(stub) });

    const { status } = await getJson(app, `/api/occurrences/${noPod}/metrics/pod-memory`);

    expect(status).toBe(404);
    expect(stub.requests).toEqual([]);
  });
});
