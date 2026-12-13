# 0026: Metrics of the alerted resource, from the server

- Status: proposed
- Date: 2026-11-19

## Context

The user wants an alert's details to show telemetry of what the alert is about: for an
OOM-killed pod, its memory over the last hours. The first version was one graph, a pod's
CPU over 3 hours, designed so memory, other resources (node, deployment, PVC) and a
selectable time span could follow. Its memory is the second (2026-12-10). A disk's free
space, a node's filesystem or a PVC, is the third (2026-12-11).

The metrics live in Prometheus or a Prometheus-compatible store (Mimir, Thanos,
VictoriaMetrics), usually one per cluster, i.e. per instance (ADR 0006), or one central
store holding many clusters. They are on private networks and may need credentials. The
macOS app only knows the Achtung server. There are no users (ADR 0002): whoever reaches
the API reaches whatever the server queries for it.

## Decision

- **The server queries the metrics backend; the app asks the server.** As with silences
  (ADR 0008), the backend's address and credentials stay with the server.
- **The client names a panel, never a query.** `GET /api/occurrences/{id}/metrics/{panel}`,
  with `panel` one of a fixed set (`pod-cpu`, `pod-memory`, `filesystem-space`, `pvc-space`). The server builds the PromQL from the
  alert's labels and the panel; label values go in as escaped string literals in equality
  matchers. The API can't run arbitrary PromQL, so it isn't a proxy into the metrics.
- **The occurrence's detail lists its panels** (`metricPanels`), so the app shows a graph
  only where there is one, without asking: none when the instance has no backend or the
  labels name nothing a panel draws. It is a list of strings, not an enum, so an older app
  skips panels it doesn't know.
- **What is "about a pod":** the `namespace` and `pod` labels, which the kubernetes-mixin
  (kube-prometheus-stack) alerts about pods and containers carry (KubePodCrashLooping,
  KubePodNotReady, KubeContainerWaiting, CPUThrottlingHigh, OOM-kill alerts on
  `kube_pod_container_status_last_terminated_reason`). Alerts with only a workload label
  (`deployment`, `statefulset`, `job_name`) or only a `container` get no graph for now.
  prometheus-operator adds the scrape target's `namespace`, `pod` and `container` to every
  series, so alerts about something else carry the exporter's pod: kube-state-metrics'
  alerts about a deployment or a job (`container="kube-state-metrics"`) and node-exporter's
  about a node (`job="node-exporter"`) get no graph. (Its alerts about a pod carry that pod
  and its container, which win over the target's.) Seen in real alerts.
- **`pod-cpu`:** `sum by (container) (rate(container_cpu_usage_seconds_total{namespace,pod,
  container!="",image!=""}[w]))` from cAdvisor (the kubernetes-mixin's own filter), `w` the larger of 3 minutes and the
  step; and `sum by (container)` of `kube_pod_container_resource_requests` and `_limits`
  with `resource="cpu"` from kube-state-metrics. Without kube-state-metrics the graph has
  no reference lines and still works.
- **`pod-memory`:** `sum by (container) (container_memory_working_set_bytes{namespace,pod,
  container!="",image!=""})`, the same filter, in bytes (the app formats them in binary
  units); the requests and limits with `resource="memory"`. The working set (usage less the
  inactive page cache the kernel can drop) is what the kubelet evicts on and what reaches
  the limit when the kernel OOM-kills the container, so an OOM kill reads as the line
  climbing to the limit dashes and stopping. `container_memory_rss` leaves out the active
  page cache and tmpfs the container is charged for: a container can be killed with its
  RSS well under the limit, which would make the graph lie about the very case it is for.
  `container_memory_usage_bytes` counts cache the kernel would drop first, so it sits near
  the limit for healthy containers that read files.
- **OOM kills (`pod-memory`'s `oom-kill` series):** from kube-state-metrics,
  `max by (container) (kube_pod_container_status_restarts_total - … offset <step>) > 0 and on
  (container) max by (container) (kube_pod_container_status_last_terminated_reason{reason=
  "OOMKilled"}) > 0`: a point at each step in which a container restarted while its last
  termination was an OOM kill, its value how many restarts. Comparing the count with one a
  step earlier puts each restart at exactly one point, whatever the scrape interval
  (`increase` or `changes` over the step miss a change that falls between two windows).
  The restart can come minutes after the kill (the restart back-off), so the app draws the
  cross where that container's samples stopped before the restart. It is cheap (one more
  query) and dependable for what it covers: a container killed and restarted in place. A
  pod that is replaced instead (a Job's, or `restartPolicy: Never`) has no restart to see,
  and its graph shows only where its samples end; a restart for another reason right after
  an OOM kill with the same last reason would be counted as one too.
- **What is "about a disk": the label set, not the alert's name**, so a rule nobody has heard
  of gets a graph when it keeps the labels of the series it is about, and an alert whose name
  says "disk" but that aggregated them away gets none. Labels of the alert are compared with
  labels of the series as equality matchers, so only labels the series itself has are used:
  never the ones a rule adds, nor Prometheus' external labels (`cluster`, `prometheus`) that
  Alertmanager sees and a local store's series don't (that's what `matchers` is for).
  - **A node's filesystem** (`filesystem-space`), node_exporter's
    `node_filesystem_{size,avail}_bytes`: a host (`instance`, or `node` where a setup
    relabels to it; both when the alert has both), `device` and `mountpoint` are required,
    `fstype` is added when present. node_exporter tells filesystems apart by device and
    mountpoint: without `device`, two filesystems stacked on one mountpoint would be one
    graph; without `mountpoint`, a device mounted twice (a bind mount) would. So an alert
    aggregated `by (instance, mountpoint)` gets no graph. `instance` is taken as the alert
    has it, `host:9100` or a node's name (kube-prometheus-stack relabels it to the node);
    `nodename`, which only a join with `node_uname_info` adds, is not used. The node-mixin's
    `NodeFilesystemSpaceFillingUp` and `NodeFilesystemAlmostOutOfSpace` keep every label of
    `node_filesystem_avail_bytes` ([node-mixin alerts](https://github.com/prometheus/node_exporter/blob/master/docs/node-mixin/alerts/alerts.libsonnet)),
    as does a hand-written `node_filesystem_avail_bytes / node_filesystem_size_bytes < 0.15`.
    node-exporter's own pod, in those alerts' labels as the scrape target's, gets no pod
    graphs (above).
  - **A PVC** (`pvc-space`), the kubelet's `kubelet_volume_stats_{capacity,available}_bytes`:
    `namespace` and `persistentvolumeclaim`, which is what the kubernetes-mixin's
    `KubePersistentVolumeFillingUp` carries ([kubernetes-mixin storage alerts](https://github.com/kubernetes-monitoring/kubernetes-mixin/blob/master/alerts/storage_alerts.libsonnet));
    the kubelet's `instance` and `node` are left out: a volume mounted on several nodes is
    reported by each, and a pod moved to another node moves its volume's series there.
  - Both queries take the `max` of the series that match, by `mountpoint` or
    `persistentvolumeclaim`: the same disk scraped twice, or a volume's stats from each node
    that mounts it, are one line; the labels never match two disks.
  - **Inodes:** `NodeFilesystemFilesFillingUp`, `NodeFilesystemAlmostOutOfFiles` and
    `KubePersistentVolumeInodesFillingUp` carry the same labels as the space alerts; a graph
    of bytes would mislead there. They are told apart by name, the one place a name is
    used: those three, and any alert whose name contains "inode" (any case). They get no
    graph; an inodes graph would be another panel with its own unit, not wanted yet. A
    hand-written inodes alert by another name gets the bytes graph.
- **`filesystem-space` and `pvc-space`** (one `diskPanel`): the used space, its size less
  what is available (so the free space the graph shows is what the alerts measure:
  node_exporter's `avail`, not `free`, which counts root's reserved blocks; the kubelet's
  `available`, not `capacity - used`), as series role `usage`, and the size as role
  `capacity`, in bytes. The app draws the used space as the filled area and the size as a
  plain line, and states the last point's share used and what is free; hovering shows the
  used space, its share and what is free at that time. One graph, not free and used and
  percent apart: someone looking at a "filling up" alert asks how full, how fast, and since
  when, and the area against the line answers all three.
- **When is it full (`fullAt`):** the response carries an estimate, computed by the server
  from the graph's own points (no other query): a least-squares line through the used
  space over the window's last 6 hours (the node-mixin's `predict_linear` window), where it
  reaches the last size, to the minute. Given only while the alert fires, when the line
  rises, fits the points closely (R² ≥ 0.9), the samples reach the window's end, at least
  12 points are in those 6 hours, and the disk is full within a week; null otherwise. A
  cleanup or a compaction in those hours, a sawtooth of log rotation, or a flat line fails
  the fit, so it says nothing rather than something wrong. The app words it as an estimate
  ("Full in about 9 hours at this rate").
- **The window:** a firing alert shows the last 3 hours. A resolved one shows from 2½ hours
  before it started to 30 minutes after it ended (or now), at least 3 hours and at most a
  day (its first day). The step is a minute, wider for longer windows, so a series has at
  most 240 points; both ends are aligned to the step. The app marks the alert's start and
  end on the time axis. A disk's window is the same, 8 times as long: the last day while
  firing, a resolved alert from 20 hours before to 4 hours after, at most a week; a 10-minute
  step for a day (144 points), an hour for a week. Disks fill over hours and days, so 3
  hours is often a flat line; a day shows the daily cycle (log rotation, backups, cleanup
  jobs) the alert sits in and the 6 hours the estimate reads. The panel picks its window;
  the API is unchanged.
- **Configuration:** `METRICS`, JSON of instance name → `{ url, username?, password?,
  bearerToken?, headers?, matchers? }`, set from a secret. `url` is the base the API hangs
  off (`<url>/api/v1/query_range`); basic auth or a bearer token, not both; `headers` for
  e.g. Mimir's `X-Scope-OrgID` (not `Authorization`); `matchers` adds equality matchers to
  every query, e.g. `{"cluster": "prod"}` for a store with many clusters. Credentials in
  the URL are rejected, like `ALERTMANAGERS`.
- **A polite client:** 10-second timeout, at most 200 series per answer, the 10 busiest
  containers sent; an answer is reused for 30 seconds per (instance, panel, query, window),
  so many open apps cost one query a step; at most 200 graphs are cached. Errors name a
  status or a code, never the URL or what the backend answered: 502 to the app.
- **The app refreshes a firing alert's graph every minute** while its details are open and
  the app is active; the change stream carries no metrics.

## Consequences

- **A new dependency and a new endpoint.** The server needs network access to each
  backend, and holds its credentials. Anyone signed in to Achtung (ADR 0028) can read the
  CPU and memory of the pods its alerts name, and the size and use of the filesystems and
  PVCs they name, nothing else.
- **Escaping matters.** Alert labels come from webhooks; the tests send a pod name that
  tries to close the matcher and add a selector.
- **Other exporters' alerts can graph the exporter.** An alert from another exporter scraped
  through a ServiceMonitor (a Redis or Postgres exporter, say) names the exporter's pod, which
  is often the pod in trouble, but not always. Only kube-state-metrics and node-exporter are
  known not to be.
- **A metric scraped twice adds up.** If the kubelet's `/metrics/resource` is scraped next
  to `/metrics/cadvisor`, both have `container_cpu_usage_seconds_total`; `matchers` can pin
  e.g. `{"metrics_path": "/metrics/cadvisor"}`.
- **The card appears when the occurrence's detail arrives**, which says whether it has a
  graph; that moves the annotations and labels below it down once, right after an alert is
  selected. The plot itself keeps its height from loading to drawn.
- **Pod names are not unique across clusters.** A central store needs `matchers` per
  instance; without it, two clusters' pods of the same name and namespace add up. For disks,
  the `max` hides it instead: the larger of two clusters' same-named claims is drawn.
- **A disk alert that names its disk differently gets no graph,** e.g. one aggregated to
  `instance` and `mountpoint`, a Windows exporter's `volume`, or a rule that relabels the
  host to `hostname`. A label of the alert that its series doesn't have (one the rule set)
  among those used makes the graph empty ("No data"), never another disk's.
- **A PVC's graph has gaps** while no pod mounts it: the kubelet reports a volume's stats
  only while it is mounted.
- **Request and limit lines are per container,** drawn for the alert's own container (its
  `container` label) or the only one; for a pod with several containers and an alert that
  names none, the legend lists the containers and no reference line is drawn.
- **Adding a panel** is an entry in `src/domain/metrics.ts`'s registry (which labels it
  needs, its unit, its window, its queries), a value in the route's enum, and in the app a
  `MetricPanel` case with its title and what it is of. The disks' recognition and estimate
  are `src/domain/disk.ts`; `filesystem-space` and `pvc-space` are both a `diskPanel`. `pod-cpu` and `pod-memory` are both a `podPanel`; the
  app draws every panel with the same `MetricChart` in a `MetricGraphCard`, by its unit,
  side by side when there is room, sharing the hovered time and refreshing together. A
  new unit (`bytes` came with memory) and a new series role (`oom-kill`) are values added
  to the response's enums: an older app never sees them, as it never asks for a panel it
  doesn't know. A node or a
  deployment needs its own target from the labels (`node`, or `deployment` joined through
  `kube_pod_owner` and `kube_replicaset_owner`). A time span to choose is a query parameter
  from a fixed set, passed to `metricWindowOf`.
