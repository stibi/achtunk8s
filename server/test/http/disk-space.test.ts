import { describe, expect, it } from "vitest";
import { getJson } from "../api.ts";
import { appWithAlerts, backendFor, diskSamples } from "../metrics-app.ts";
import { startPrometheusStub } from "../prometheus-stub.ts";

// A disk's used space against its size (ADR 0026), for a node's filesystem and for a PVC:
// the pod graphs' sibling, so only what differs is tested here.
const gib = 2 ** 30;

describe("GET /api/occurrences/{id} metricPanels of disk alerts", () => {
  it("offers filesystem-space for a node's filesystem, pvc-space for a claim, nothing for inodes", async () => {
    const stub = await startPrometheusStub();
    const { app, filesystem, claim, inodes } = await appWithAlerts({ metrics: backendFor(stub) });

    const panelsOf = async (id: number) =>
      (await getJson(app, `/api/occurrences/${id}`)).body.metricPanels;

    // node-exporter's own pod is in the filesystem alerts' labels, and gets no pod graphs.
    expect(await panelsOf(filesystem)).toEqual(["filesystem-space"]);
    expect(await panelsOf(claim)).toEqual(["pvc-space"]);
    expect(await panelsOf(inodes)).toEqual([]);
    expect(stub.requests).toEqual([]);
  });
});

describe("GET /api/occurrences/{id}/metrics/filesystem-space", () => {
  it("answers the filesystem's used space and size over the last day, and when it is full at this rate", async () => {
    const stub = await startPrometheusStub();
    // 50 GiB used, 1.5 GiB more an hour, up to now: 86 GiB of 100.
    const used = Array.from({ length: 145 }, (_, index) => 50 * gib + index * 0.25 * gib);
    stub.answer = (promql) => {
      if (promql.includes("node_filesystem_avail_bytes")) {
        return [{ metric: { mountpoint: "/var/lib/data" }, values: diskSamples(0, ...used) }];
      }
      return [
        { metric: { mountpoint: "/var/lib/data" }, values: diskSamples(0, 100 * gib, 100 * gib) },
      ];
    };
    const { app, filesystem } = await appWithAlerts({ metrics: backendFor(stub) });

    const { status, body } = await getJson(
      app,
      `/api/occurrences/${filesystem}/metrics/filesystem-space`,
    );

    expect(status).toBe(200);
    expect(body).toMatchObject({
      panel: "filesystem-space",
      unit: "bytes",
      from: "2026-10-12T09:00:00.000Z",
      to: "2026-10-13T09:00:00.000Z",
      stepSeconds: 600,
      truncated: false,
      // 14 GiB left at 1.5 GiB an hour: 9 hours 20 minutes from the last point.
      fullAt: "2026-10-13T18:20:00.000Z",
    });
    expect(
      body.series.map((one: { name: string; role: string; points: unknown[] }) => [
        one.name,
        one.role,
        one.points.length,
      ]),
    ).toEqual([
      ["/var/lib/data", "usage", 145],
      ["/var/lib/data", "capacity", 2],
    ]);
    const queries = stub.requests.map((request) => request.query.get("query"));
    const selector =
      'instance="worker-1.example.internal:9100", device="/dev/sdb1", mountpoint="/var/lib/data", fstype="ext4"';
    expect(queries).toEqual([
      `max by (mountpoint) (node_filesystem_size_bytes{${selector}} - node_filesystem_avail_bytes{${selector}})`,
      `max by (mountpoint) (node_filesystem_size_bytes{${selector}})`,
    ]);
    expect(stub.requests[0]?.query.get("step")).toBe("600");
  });

  it("answers 404 for an alert about the filesystem's inodes", async () => {
    const stub = await startPrometheusStub();
    const { app, inodes } = await appWithAlerts({ metrics: backendFor(stub) });

    const { status } = await getJson(app, `/api/occurrences/${inodes}/metrics/filesystem-space`);

    expect(status).toBe(404);
    expect(stub.requests).toEqual([]);
  });
});

describe("GET /api/occurrences/{id}/metrics/pvc-space", () => {
  it("answers the claim's used space and capacity, without an estimate when it doesn't fill steadily", async () => {
    const stub = await startPrometheusStub();
    // A sawtooth: a log volume, cleaned up every 4 hours.
    const used = Array.from({ length: 145 }, (_, index) => (6 + (index % 24) * 0.15) * gib);
    stub.answer = (promql) => {
      if (promql.includes("kubelet_volume_stats_available_bytes")) {
        return [
          { metric: { persistentvolumeclaim: "data-postgres-0" }, values: diskSamples(0, ...used) },
        ];
      }
      return [
        { metric: { persistentvolumeclaim: "data-postgres-0" }, values: diskSamples(0, 10 * gib) },
      ];
    };
    const { app, claim } = await appWithAlerts({
      metrics: backendFor(stub, { matchers: { cluster: "lab" } }),
    });

    const { status, body } = await getJson(app, `/api/occurrences/${claim}/metrics/pvc-space`);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      panel: "pvc-space",
      unit: "bytes",
      stepSeconds: 600,
      fullAt: null,
    });
    expect(body.series.map((one: { role: string }) => one.role)).toEqual(["usage", "capacity"]);
    const selector =
      'cluster="lab", namespace="example-prod", persistentvolumeclaim="data-postgres-0"';
    expect(stub.requests.map((request) => request.query.get("query"))).toEqual([
      `max by (persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes{${selector}} - kubelet_volume_stats_available_bytes{${selector}})`,
      `max by (persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes{${selector}})`,
    ]);
  });

  it("needs sign-in, like every client route", async () => {
    const stub = await startPrometheusStub();
    const { app, headers, claim } = await appWithAlerts({
      metrics: backendFor(stub),
      authRequired: true,
    });
    const url = `/api/occurrences/${claim}/metrics/pvc-space`;

    const anonymous = await app.inject({ method: "GET", url });
    const signedIn = await app.inject({ method: "GET", url, headers });

    expect(anonymous.statusCode).toBe(401);
    expect(signedIn.statusCode).toBe(200);
  });

  it("answers 404 for an alert about a pod", async () => {
    const stub = await startPrometheusStub();
    const { app, pod } = await appWithAlerts({ metrics: backendFor(stub) });

    const { status } = await getJson(app, `/api/occurrences/${pod}/metrics/pvc-space`);

    expect(status).toBe(404);
    expect(stub.requests).toEqual([]);
  });
});
