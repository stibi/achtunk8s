// What an alert about a disk is about, and when the disk is full at its rate (ADR 0026): the
// disk panels' half of the graphs in an alert's details.

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** A sample of a series: a `MetricPoint`. */
interface Sample {
  readonly at: Date;
  readonly value: number;
}

/**
 * Alerts about a disk's inodes rather than its bytes: they carry the same labels as those
 * about its space, so only the name tells them apart. The node-mixin's and the
 * kubernetes-mixin's, and any whose name says inodes. A graph of bytes would mislead there.
 */
const inodeAlerts: ReadonlySet<string> = new Set([
  "NodeFilesystemFilesFillingUp",
  "NodeFilesystemAlmostOutOfFiles",
  "KubePersistentVolumeInodesFillingUp",
]);

function isAboutInodes(labels: Readonly<Record<string, string>>): boolean {
  const name = labels["alertname"] ?? "";
  return inodeAlerts.has(name) || /inode/i.test(name);
}

/**
 * The node_exporter filesystem an alert names, as the equality matchers that select it: its
 * host (`instance`, and `node` where a setup relabels to it; at least one), `device` and
 * `mountpoint`, and `fstype` when the alert has it. node_exporter tells filesystems apart by
 * device and mountpoint, so an alert without both (aggregated away) names no one filesystem.
 * Null for that, and for an alert about inodes.
 */
export function filesystemOf(
  labels: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | null {
  const identity = pick(labels, ["instance", "node", "device", "mountpoint", "fstype"]);
  if (
    (!identity["instance"] && !identity["node"]) ||
    !identity["device"] ||
    !identity["mountpoint"] ||
    isAboutInodes(labels)
  ) {
    return null;
  }
  return identity;
}

/**
 * The PersistentVolumeClaim an alert names with its `namespace` and `persistentvolumeclaim`
 * labels, as the kubelet's volume stats do; null without both, and for an alert about inodes.
 */
export function claimOf(
  labels: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | null {
  const identity = pick(labels, ["namespace", "persistentvolumeclaim"]);
  if (!identity["namespace"] || !identity["persistentvolumeclaim"] || isAboutInodes(labels)) {
    return null;
  }
  return identity;
}

/** The labels of `names` that `labels` has with a value, in that order. */
function pick(
  labels: Readonly<Record<string, string>>,
  names: readonly string[],
): Record<string, string> {
  return Object.fromEntries(names.flatMap((name) => (labels[name] ? [[name, labels[name]]] : [])));
}

/** How far back the estimate looks: the node-mixin's predict_linear looks 6 hours back. */
const trendMs = 6 * hour;
/** The fewest points it fits a line through. */
const minTrendPoints = 12;
/** How well a line must fit the points (R²): a sawtooth or a cleanup in between doesn't. */
const minFit = 0.9;
/** The furthest ahead it says anything: beyond, a rate is no forecast. */
const horizonMs = 7 * day;

/**
 * When `used` reaches the capacity if it keeps growing as over the window's last 6 hours:
 * a least-squares line through those points, null unless it is rising, fits them closely
 * (R² ≥ 0.9, which a sawtooth of cleanups or a drop in between fails), its samples reach the
 * window's end, and it reaches the capacity within a week. An estimate, and said as one.
 */
export function fullAtOf(
  used: readonly Sample[],
  capacity: readonly Sample[],
  window: { readonly end: Date; readonly stepSeconds: number },
): Date | null {
  const end = window.end.getTime();
  const recent = used.filter((point) => point.at.getTime() >= end - trendMs);
  const size = capacity.at(-1)?.value;
  const last = recent.at(-1);
  if (
    size === undefined ||
    last === undefined ||
    recent.length < minTrendPoints ||
    end - last.at.getTime() > 2 * window.stepSeconds * 1000
  ) {
    return null;
  }
  // Times in hours from the last point, so the sums stay small.
  const xs = recent.map((point) => (point.at.getTime() - last.at.getTime()) / hour);
  const ys = recent.map((point) => point.value);
  const mean = (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const meanX = mean(xs);
  const meanY = mean(ys);
  const sxx = xs.reduce((sum, x) => sum + (x - meanX) ** 2, 0);
  const sxy = xs.reduce((sum, x, index) => sum + (x - meanX) * ((ys[index] ?? 0) - meanY), 0);
  const syy = ys.reduce((sum, y) => sum + (y - meanY) ** 2, 0);
  if (sxx === 0 || syy === 0 || sxy <= 0 || (sxy * sxy) / (sxx * syy) < minFit) {
    return null;
  }
  const slope = sxy / sxx;
  // The line's value at the last point, where x is 0.
  const fitted = meanY - slope * meanX;
  // To the minute: it is an estimate.
  const fullAt =
    Math.round((last.at.getTime() + ((size - fitted) / slope) * hour) / minute) * minute;
  return fitted < size && fullAt <= end + horizonMs ? new Date(fullAt) : null;
}
