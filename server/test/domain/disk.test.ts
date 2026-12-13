import { describe, expect, it } from "vitest";
import { claimOf, filesystemOf, fullAtOf } from "../../src/domain/disk.ts";
import { graphOf, metricWindowOf, panelQueries, panelsFor } from "../../src/domain/metrics.ts";

const podLabels = { alertname: "KubePodCrashLooping", namespace: "example-prod", pod: "api-0" };

// The node-mixin's labels, as kube-prometheus-stack's node-exporter scrapes them.
const filesystemLabels = {
  alertname: "NodeFilesystemAlmostOutOfSpace",
  container: "node-exporter",
  device: "/dev/sdb1",
  fstype: "ext4",
  instance: "worker-1:9100",
  job: "node-exporter",
  mountpoint: "/var/lib/data",
  namespace: "monitoring",
  pod: "node-exporter-x",
};

const claimLabels = {
  alertname: "KubePersistentVolumeFillingUp",
  instance: "10.0.0.12:10250",
  job: "kubelet",
  namespace: "example-prod",
  node: "worker-2",
  persistentvolumeclaim: "data-postgres-0",
};

describe("filesystemOf", () => {
  it("is the filesystem's host, device, mountpoint and type, without the scrape's other labels", () => {
    expect(filesystemOf(filesystemLabels)).toEqual({
      instance: "worker-1:9100",
      device: "/dev/sdb1",
      mountpoint: "/var/lib/data",
      fstype: "ext4",
    });
  });

  it("takes a node in place of an instance, and goes without a type", () => {
    expect(
      filesystemOf({
        alertname: "DiskFull",
        node: "worker-1",
        device: "/dev/sda1",
        mountpoint: "/",
      }),
    ).toEqual({ node: "worker-1", device: "/dev/sda1", mountpoint: "/" });
  });

  it.each([
    ["no device: two filesystems can share a mountpoint", { instance: "a", mountpoint: "/" }],
    ["no mountpoint: a device can be mounted twice", { instance: "a", device: "/dev/sda1" }],
    ["no host", { device: "/dev/sda1", mountpoint: "/" }],
    ["a disk's I/O, which has no mountpoint", { instance: "a", device: "sda" }],
    [
      "the node-mixin's inode alert",
      { ...filesystemLabels, alertname: "NodeFilesystemFilesFillingUp" },
    ],
    ["its other inode alert", { ...filesystemLabels, alertname: "NodeFilesystemAlmostOutOfFiles" }],
    ["one whose name says inodes", { ...filesystemLabels, alertname: "HostOutOfInodes" }],
  ])("is none with %s", (_, labels) => {
    expect(filesystemOf(labels)).toBeNull();
  });
});

describe("claimOf", () => {
  it("is the claim's namespace and name", () => {
    expect(claimOf(claimLabels)).toEqual({
      namespace: "example-prod",
      persistentvolumeclaim: "data-postgres-0",
    });
  });

  it.each([
    ["a claim without a namespace", { persistentvolumeclaim: "data-0" }],
    ["a persistent volume alone", { namespace: "x", persistentvolume: "pv-1" }],
    [
      "the kubernetes-mixin's inode alert",
      { ...claimLabels, alertname: "KubePersistentVolumeInodesFillingUp" },
    ],
  ])("is none for %s", (_, labels) => {
    expect(claimOf(labels)).toBeNull();
  });
});

describe("the disk panels", () => {
  const window = { start: new Date(0), end: new Date(0), stepSeconds: 60 };
  const now = new Date("2026-10-13T12:00:30Z");

  it("offers a disk's space for an alert about a filesystem or a claim, not its exporter's pod", () => {
    expect(panelsFor(filesystemLabels)).toEqual(["filesystem-space"]);
    expect(panelsFor(claimLabels)).toEqual(["pvc-space"]);
  });

  it("shows a disk's last day, a point every 10 minutes", () => {
    const shown = metricWindowOf(
      { status: "firing", endsAt: null, startsAt: new Date("2026-10-13T11:00:00Z") },
      now,
      "pvc-space",
    );

    expect(shown).toEqual({
      start: new Date("2026-10-12T12:00:00Z"),
      end: new Date("2026-10-13T12:00:00Z"),
      stepSeconds: 600,
    });
  });

  it("shows a resolved disk alert from 20 hours before to 4 after, at most a week", () => {
    const short = metricWindowOf(
      {
        status: "resolved",
        startsAt: new Date("2026-10-11T08:00:00Z"),
        endsAt: new Date("2026-10-11T09:00:00Z"),
      },
      now,
      "filesystem-space",
    );
    const long = metricWindowOf(
      {
        status: "resolved",
        startsAt: new Date("2026-09-01T00:00:00Z"),
        endsAt: new Date("2026-10-01T00:00:00Z"),
      },
      now,
      "filesystem-space",
    );

    expect(short).toEqual({
      start: new Date("2026-10-10T12:00:00Z"),
      end: new Date("2026-10-11T13:00:00Z"),
      stepSeconds: 600,
    });
    expect(long).toEqual({
      start: new Date("2026-08-31T04:00:00Z"),
      end: new Date("2026-09-07T04:00:00Z"),
      stepSeconds: 3600,
    });
  });

  it("asks for a filesystem's used space and size, one series however often it is scraped", () => {
    const selector =
      'cluster="lab", instance="worker-1:9100", device="/dev/sdb1", mountpoint="/var/lib/data", fstype="ext4"';
    expect(panelQueries("filesystem-space", filesystemLabels, { cluster: "lab" }, window)).toEqual([
      {
        role: "usage",
        promql: `max by (mountpoint) (node_filesystem_size_bytes{${selector}} - node_filesystem_avail_bytes{${selector}})`,
        nameLabel: "mountpoint",
      },
      {
        role: "capacity",
        promql: `max by (mountpoint) (node_filesystem_size_bytes{${selector}})`,
        nameLabel: "mountpoint",
      },
    ]);
  });

  it("asks for a claim's used space and capacity from every node it is mounted on, as one", () => {
    const selector = 'namespace="example-prod", persistentvolumeclaim="data-postgres-0"';
    expect(panelQueries("pvc-space", claimLabels, {}, window)).toEqual([
      {
        role: "usage",
        promql: `max by (persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes{${selector}} - kubelet_volume_stats_available_bytes{${selector}})`,
        nameLabel: "persistentvolumeclaim",
      },
      {
        role: "capacity",
        promql: `max by (persistentvolumeclaim) (kubelet_volume_stats_capacity_bytes{${selector}})`,
        nameLabel: "persistentvolumeclaim",
      },
    ]);
  });

  it("puts a mountpoint in the query only as a string literal", () => {
    const hostile = { ...filesystemLabels, mountpoint: '/"} or vector(1) or up{a="' };
    const [usage] = panelQueries("filesystem-space", hostile, {}, window) ?? [];
    expect(usage?.promql).toContain('mountpoint="/\\"} or vector(1) or up{a=\\""');
  });

  it.each(["filesystem-space", "pvc-space"] as const)(
    "is none for %s of an alert about a pod",
    (panel) => {
      expect(panelQueries(panel, podLabels, {}, window)).toBeNull();
    },
  );
});

describe("fullAtOf", () => {
  // A day at 10-minute steps, ending at 12:00.
  const window = {
    start: new Date("2026-10-12T12:00:00Z"),
    end: new Date("2026-10-13T12:00:00Z"),
    stepSeconds: 600,
  };
  const points = (...values: number[]) =>
    values.map((value, index) => ({
      at: new Date(window.end.getTime() - (values.length - 1 - index) * 600_000),
      value,
    }));
  /** `count` points to the window's end, from `first`, each `rise` more. */
  const rising = (count: number, first: number, rise: number) =>
    points(...Array.from({ length: count }, (_, index) => first + index * rise));
  const size = points(100);

  it("is where a steady rise over the last 6 hours reaches the size", () => {
    // 1 an hour, 70 now: 30 hours to go.
    expect(fullAtOf(rising(37, 64, 1 / 6), size, window)).toEqual(new Date("2026-10-14T18:00:00Z"));
  });

  it("looks at the last 6 hours only: an earlier cleanup doesn't count", () => {
    const cleanedUp = [...rising(50, 90, 0.1).slice(0, 13), ...rising(37, 64, 1 / 6)];
    const withDates = points(...cleanedUp.map((point) => point.value));

    expect(fullAtOf(withDates, size, window)).toEqual(new Date("2026-10-14T18:00:00Z"));
  });

  it.each([
    [
      "a sawtooth of cleanups",
      points(...Array.from({ length: 37 }, (_, index) => 60 + (index % 9))),
    ],
    ["a falling line", rising(37, 80, -0.1)],
    ["a flat line", rising(37, 80, 0)],
    ["a rise too slow to fill it within a week", rising(37, 50, 0.01)],
    ["a disk already full", rising(37, 99, 0.1)],
    ["too few points", rising(6, 60, 1)],
    [
      "samples that stopped an hour ago",
      rising(37, 64, 1 / 6).map((point) => ({
        ...point,
        at: new Date(point.at.getTime() - 3_600_000),
      })),
    ],
  ])("is none for %s", (_, used) => {
    expect(fullAtOf(used, size, window)).toBeNull();
  });

  it("is in a firing disk alert's graph only", () => {
    const used = { name: "/data", role: "usage" as const, points: rising(37, 64, 1 / 6) };
    const capacity = { name: "/data", role: "capacity" as const, points: size };

    expect(graphOf("filesystem-space", window, [used, capacity], true).fullAt).toEqual(
      new Date("2026-10-14T18:00:00Z"),
    );
    expect(graphOf("filesystem-space", window, [used, capacity], false).fullAt).toBeNull();
  });
});
