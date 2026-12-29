"""A fake Achtung server with made-up alerts, for demos and screen recordings.

Serves the client API (api/openapi.yaml) on 127.0.0.1 from an in-memory scenario: three
instances with a few channels each, alerts that fired, resolved, reopened and were resent
over the last day, and older occurrences for their history. Times are relative to when
the server starts, and a few events lie ahead of it, so the inbox changes while it's
recorded: a critical alert fires after 45 seconds and another resolves after 2.5 minutes.
Silencing works, stops the alert's notifications and lasts until the server stops. No real hosts or data; every link points
at example.com. Home has an Alertmanager per instance, made from the scenario plus a few
alerts only Alertmanager has (Watchdog among them), with IRM hearts in different states;
silencing alerts from a tile works, and the ignored alert names, which can be edited until
the server stops, leave alerts out of Home as the server does.

Reminders (ADR 0025) can be set and cancelled until the server stops. One set before the
start comes due 90 seconds after it (CertificateExpiringSoon), and BackupJobFailed has one
pending for later.

For trying notifications, and how resolved alerts leave Live (sooner with demo.sh
-liveGraceSeconds 30), endpoints outside the API make things happen now:
  curl -X POST 'http://127.0.0.1:8790/demo/fire?count=1'   # new critical alerts
  curl -X POST http://127.0.0.1:8790/demo/resend           # resend the newest firing one
  curl -X POST http://127.0.0.1:8790/demo/resolve          # resolve the newest firing one
  curl -X POST http://127.0.0.1:8790/demo/flap             # one that fired 4 times, resolved
  curl -X POST http://127.0.0.1:8790/demo/remind           # every pending reminder comes due
  curl -X POST http://127.0.0.1:8790/demo/handover-fail    # the next handover fails

Notification routing (ADR 0031, demo_notifications.py): a made-up routing with three Teams
destinations, one healthy, one held back, one failing, and the check replayed over these
alerts, saving, the history, previews and test cards (in memory).
curl -X POST http://127.0.0.1:8790/demo/notifications-invalid toggles an invalid
config file.

Handovers (ADR 0022): every alert offers "Investigate with Agent", a made-up plugin that
takes the handover after 2 seconds, reports progress and answers after 9 with made-up
findings, and "Explain with a Model", whose plugin isn't connected. The first takes a
note (the menu next to its button). The first alert has a handover with a note that ended
before the start. The change stream announces handovers moving on.

The change stream (GET /api/events, ADR 0019) announces both, the occurrences changing as
time goes by (the scenario's events, resends, repeats), silences set or ended, and edits to
the ignored alert names.

Graphs (ADR 0026): eu-prod and us-prod have a metrics backend, staging has none. Their
alerts about a workload's pod have a CPU and a memory graph (pod-cpu, pod-memory), made up
but believable: a climb to the CPU limit before a latency or error alert, with memory
steady; a crash-looping pod whose memory climbs to its limit until it's OOM-killed, whose
samples break off at each restart and end when it's replaced; a busy worker with a sidecar
(two containers, so no request and limit lines: the alert names neither). Two disk alerts
have a graph of the disk's space over the last day: a node's filesystem filling steadily
(filesystem-space, with when it is full at this rate) and a PVC with a sawtooth of
compactions (pvc-space, without an estimate: it doesn't fill steadily).
Sign-in (ADR 0028) is required, as on a real server, unless DEMO_SIGN_IN=optional. Any
invite code of the right shape signs in (the name typed becomes the demo person's), and
any well-formed token is accepted, as one of the demo person's devices; demo.sh stores
one for the app, so the demo starts signed in.

Usage: python3 demo-server.py [port]   (macos/scripts/demo.sh starts it with the app)
"""

import base64
import datetime
import importlib.util
import itertools
import json
import math
import os
import queue
import random
import secrets
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse


def load_sibling(name):
    """A module next to this script, by its path: demo.sh runs this with python3 -I, which
    keeps the script's folder off sys.path. Without a .pyc beside it."""
    sys.dont_write_bytecode = True
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"{name}.py")
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


demo_notifications = load_sibling("demo_notifications")

START = datetime.datetime.now(datetime.timezone.utc)
PAGE_SIZE = 50
REPEAT_MINUTES = 5  # how often Alertmanager repeats a firing alert


def at(minutes):
    """A time relative to the server's start: negative is in the past."""
    return START + datetime.timedelta(minutes=minutes)


def iso(time):
    return time.isoformat(timespec="milliseconds").replace("+00:00", "Z") if time else None


def parse_iso(text):
    """A time iso() wrote. Python before 3.11 (the Mac's own) doesn't read a "Z"."""
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))


DESCRIPTIONS = {
    "CardAuthorisationsFailing": (
        "Card authorisations through the PSP fail since the 07:30 deploy of payments-api.\n"
        "Most failures are timeouts to the PSP gateway; see "
        "https://status.psp.example.com for its status."),
    "KubePodCrashLooping": (
        "Container api in pod notifications-7f9c4d-x2kq exits with code 137 (OOMKilled).\n"
        "Its memory limit is 256Mi."),
}


def alert(key, instance, channel, severity, title, summary, service, namespace="prod"):
    cluster = f"{instance}-1"
    slug = title.lower()
    annotations = {"runbook_url": f"https://runbooks.example.com/{slug}"}
    if summary is not None:
        annotations = {"summary": summary, **annotations}
    if title in DESCRIPTIONS:
        annotations["description"] = DESCRIPTIONS[title]
        annotations["impact"] = "Customers see errors; on-call is paged."
    return {
        "sourceKey": key,
        "instance": instance,
        "channel": channel,
        "severity": severity,
        "title": title,
        "summary": summary,
        "labels": {
            "alertname": title,
            "severity": severity,
            "service": service,
            "namespace": namespace,
            "cluster": cluster,
            "job": service,
            "pod": f"{service}-7f9c4d-x2kq",
            "team": channel,
            "prometheus": "monitoring/k8s",
        },
        "annotations": annotations,
        "links": [
            {"kind": "source", "url": f"https://prometheus.example.com/graph?alert={title}"},
            {"kind": "runbook", "url": f"https://runbooks.example.com/{slug}"},
            {"kind": "dashboard", "url": f"https://grafana.example.com/d/{service}"},
        ],
    }


PAYMENTS = alert(
    "a1", "eu-prod", "payments", "critical", "CardAuthorisationsFailing",
    "7% of card authorisations failed over the last 10 minutes.", "payments-api")
QUEUE = alert(
    "a2", "eu-prod", "payments", "warning", "PaymentsQueueBacklog",
    "Settlement queue holds 12,400 messages, oldest 18 minutes old.", "settlement-worker")
LATENCY_EU = alert(
    "a3", "eu-prod", "payments", "warning", "HighLatencyP99",
    "p99 latency of payments-api is 1.8 s (threshold 1 s).", "payments-api")
CRASHLOOP = alert(
    "a4", "eu-prod", "platform", "warning", "KubePodCrashLooping",
    "Pod notifications-7f9c4d-x2kq is restarting 4 times every 10 minutes.", "notifications")
MEMORY = alert(
    "a5", "eu-prod", "platform", "warning", "NodeMemoryPressure",
    "Node worker-12 has less than 5% memory available.", "kubelet", "kube-system")
CERTIFICATE = alert(
    "a6", "eu-prod", "platform", "info", "CertificateExpiringSoon",
    "TLS certificate for api.example.com expires in 9 days.", "ingress", "ingress")
DISK = alert(
    "a7", "eu-prod", "platform", "critical", "DiskWillFillIn4Hours",
    "Volume data-logs-0 on worker-03 will be full in about 4 hours.", "loki", "logging")
REPLICATION = alert(
    "a8", "eu-prod", "databases", "warning", "PostgresReplicationLag",
    "Replica orders-db-2 is 45 s behind the primary.", "orders-db")
CONNECTIONS = alert(
    "a9", "eu-prod", "databases", "warning", "PostgresConnectionsHigh",
    "orders-db uses 92% of max_connections.", "orders-db")
BACKUP = alert(
    "a10", "eu-prod", "databases", "critical", "BackupJobFailed",
    "Nightly backup of orders-db did not complete.", "backup")
CHECKOUT_LATENCY = alert(
    "b1", "us-prod", "checkout", "critical", "CheckoutLatencyHigh",
    "Checkout p95 latency is 4.2 s for 5 minutes.", "checkout-api")
ERRORS = alert(
    "b2", "us-prod", "checkout", "critical", "HighErrorRate",
    "5xx rate above 5% for 10 minutes.", "checkout-api")
CART = alert(
    "b3", "us-prod", "checkout", "critical", "CartServiceDown",
    "cart-service has no healthy instances.", "cart-service")
TARGET = alert(
    "b4", "us-prod", "platform", "warning", "TargetDown",
    "2 of 6 node-exporter targets are down.", "node-exporter", "monitoring")
KAFKA = alert(
    "b5", "us-prod", "platform", "warning", "KafkaConsumerLag",
    "Consumer group order-events lags 85,000 messages.", "kafka", "streaming")
REPLICAS = alert(
    "b6", "us-prod", "platform", "info", "KubeDeploymentReplicasMismatch",
    "Deployment search-indexer runs 2 of 3 replicas.", "search-indexer")
FLAKY = alert(
    "c1", "staging", "ci", "info", "FlakyTestRate",
    "12% of test runs on main were retried in the last hour.", "ci", "ci")
RUNNER = alert(
    "c2", "staging", "ci", "warning", "BuildRunnerOffline",
    "Build runner mac-runner-2 hasn't checked in for 15 minutes.", "ci-runners", "ci")
# A long name with a long summary, and one without a summary, for Live's collapsed cards.
REMOTE_WRITE = alert(
    "c3", "staging", "ci", "warning", "PrometheusRemoteWriteDesiredShards",
    "Prometheus monitoring/k8s wants to run 48 remote write shards for queue thanos-receive, "
    "more than its maximum of 32.", "prometheus", "monitoring")
STATEFUL_SET = alert(
    "c4", "staging", "ci", "info", "KubeStatefulSetUpdateNotRolledOut", None, "build-cache",
    "ci")
# Flaps: fires and resolves several times a day, for Live's card with its occurrences folded
# in.
INGRESS_VOLUME = alert(
    "e1", "eu-prod", "platform", "warning", "IngressRequestVolumeHigh",
    "ingress-nginx serves more than 2,000 requests/s for 5 minutes.", "ingress-nginx", "ingress")
# One name, two label sets: two alerts, two cards.
SEARCH_MEMORY = alert(
    "e2", "eu-prod", "platform", "warning", "ContainerMemoryNearLimit",
    "search-api uses 91% of its memory limit.", "search-api")
RESIZER_MEMORY = alert(
    "e3", "eu-prod", "platform", "warning", "ContainerMemoryNearLimit",
    "image-resizer uses 94% of its memory limit.", "image-resizer")

# Disk alerts carry the labels of the series they are about (ADR 0026), not a workload's.
NODE_DISK = alert(
    "e4", "eu-prod", "platform", "warning", "NodeFilesystemSpaceFillingUp",
    "Filesystem on /dev/nvme1n1 at worker-07:9100 has 14% available space left and is filling "
    "up.", "node-exporter", "monitoring")
NODE_DISK["labels"] = {
    "alertname": "NodeFilesystemSpaceFillingUp", "severity": "warning", "cluster": "eu-prod-1",
    "container": "node-exporter", "device": "/dev/nvme1n1", "fstype": "ext4",
    "instance": "worker-07:9100", "job": "node-exporter", "mountpoint": "/var/lib/containerd",
    "namespace": "monitoring", "pod": "node-exporter-5mx8q", "prometheus": "monitoring/k8s",
}
CLAIM_DISK = alert(
    "e5", "us-prod", "platform", "critical", "KubePersistentVolumeFillingUp",
    "The PersistentVolume claimed by data-loki-ingester-0 in Namespace logging is only 2.8% "
    "free.", "kubelet", "logging")
CLAIM_DISK["labels"] = {
    "alertname": "KubePersistentVolumeFillingUp", "severity": "critical", "cluster": "us-prod-1",
    "instance": "10.0.3.17:10250", "job": "kubelet", "metrics_path": "/metrics",
    "namespace": "logging", "node": "worker-12", "persistentvolumeclaim": "data-loki-ingester-0",
    "prometheus": "monitoring/k8s",
}

# Each occurrence: its alert and the events that change its state, in minutes relative to
# the start. Events ahead of the start happen while the demo runs; an occurrence appears
# with its first event. Resends aren't listed: like the server (ADR 0009), `events` adds
# one for every hour an occurrence keeps firing without another event. Nor are reminders
# coming due: `events` adds a `reminded` one when a ("reminder_set", minutes, due minutes)
# comes due without a later reminder_set or reminder_cancelled before it (ADR 0025).
SCENARIO = [
    (PAYMENTS, [("fired", -35), ("resolved", 2.5)]),
    (QUEUE, [("fired", -26 * 60), ("resolved", -25 * 60)]),
    (QUEUE, [("fired", -200)]),
    (LATENCY_EU, [("fired", -500), ("resolved", -470)]),
    (CRASHLOOP, [("fired", -2 * 24 * 60), ("resolved", -2 * 24 * 60 + 25)]),
    (CRASHLOOP, [("fired", -95), ("resolved", -60)]),
    (MEMORY, [("fired", -720), ("resolved", -690)]),
    (CERTIFICATE, [("fired", -170), ("reminder_set", -160, 1.5)]),
    (DISK, [("fired", -15 * 60), ("resolved", -14 * 60)]),
    (REPLICATION, [("fired", -180), ("resolved", -150), ("reopened", -40)]),
    (CONNECTIONS, [("fired", -600), ("resolved", -560)]),
    (BACKUP, [("fired", -380), ("reminder_set", -290, 16 * 60)]),
    (CHECKOUT_LATENCY, [("fired", 0.75)]),
    (ERRORS, [("fired", -3 * 24 * 60), ("resolved", -3 * 24 * 60 + 40)]),
    (ERRORS, [("fired", -1000), ("resolved", -980)]),
    (CART, [("fired", -260), ("resolved", -245)]),
    (TARGET, [("fired", -55)]),
    # Ended while silenced (that silence has expired since): Alertmanager never sent the
    # resolve, so Achtung resolved it itself once it was gone (ADR 0014).
    (KAFKA, [("fired", -440), ("vanished", -400)]),
    (REPLICAS, [("fired", -900), ("resolved", -860)]),
    (FLAKY, [("fired", -120), ("resolved", -100)]),
    (RUNNER, [("fired", -30)]),
    # Over a day ago, so Home and the timeline don't show them.
    (REMOTE_WRITE, [("fired", -27 * 60), ("resolved", -26 * 60)]),
    (STATEFUL_SET, [("fired", -28 * 60), ("resolved", -27 * 60)]),
    # Appended, so the ids above stay as they were.
    (INGRESS_VOLUME, [("fired", -11 * 60), ("resolved", -10 * 60 - 40)]),
    (INGRESS_VOLUME, [("fired", -7 * 60), ("resolved", -6 * 60 - 45)]),
    (INGRESS_VOLUME, [("fired", -4 * 60 - 10), ("resolved", -3 * 60 - 55)]),
    (INGRESS_VOLUME, [("fired", -110), ("resolved", -95)]),
    (INGRESS_VOLUME, [("fired", -20)]),
    (SEARCH_MEMORY, [("fired", -140), ("resolved", -120)]),
    (RESIZER_MEMORY, [("fired", -75)]),
    (NODE_DISK, [("fired", -50)]),
    (CLAIM_DISK, [("fired", -25)]),
]
# A channel with nothing in it yet, as a new receiver URL would create.
EMPTY_CHANNELS = [("us-prod", "search")]
# Occurrence id -> (since, until). The backup was silenced before the demo started: it's
# known and being worked on. Alertmanager sends nothing for a silenced alert.
SILENCED = {12: (at(-300), at(3 * 60))}
# What people did through Achtung that isn't in the scenario (ADR 0028): occurrence id ->
# [(kind, time, silencedUntil, actor)]. A colleague silenced the backup.
ACTIONS = {12: [("silenced", at(-300), at(3 * 60), {"id": 7, "name": "Grace Example"})]}
RESEND_AFTER = datetime.timedelta(hours=1)
# Setting or cancelling a reminder is in the history, but isn't news: it doesn't move
# lastEventAt (ADR 0025).
REMINDER_NOTES = ("reminder_set", "reminder_cancelled")


def kind_of(kind):
    """The API's event kind: a "vanished" event is a resolve Achtung recorded itself because
    the alert was gone from its Alertmanager (ADR 0014); its cause says so."""
    return "resolved" if kind == "vanished" else kind


def with_reminders(scenario):
    """The scenario's events, oldest first, as (kind, minutes, due minutes or None), with a
    `reminded` event where a reminder came due before another replaced or cancelled it."""
    found = []
    due = None
    for kind, minutes, *rest in sorted(scenario, key=lambda event: event[1]):
        if due is not None and due <= minutes:
            found.append(("reminded", due, None))
            due = None
        if kind == "reminder_set":
            due = rest[0]
        elif kind == "reminder_cancelled":
            due = None
        found.append((kind, minutes, rest[0] if rest else None))
    if due is not None:
        found.append(("reminded", due, None))
    return found


def events(occurrence_id, now):
    """(id, kind, time, remindAt) of everything recorded up to `now`, oldest first."""
    recorded = [(kind, at(minutes), at(due) if due is not None else None)
                for kind, minutes, due in with_reminders(SCENARIO[occurrence_id - 1][1])
                if at(minutes) <= now]
    changes = [event for event in recorded if event[0] not in REMINDER_NOTES]
    # Notifications arrive until the alert is silenced; while it fires, each one an hour or
    # more after the last event records a resend. A reminder coming due is such an event:
    # the next resend is an hour after it, and the ones before it stay.
    since, until = SILENCED.get(occurrence_id, (None, None))
    notified_until = since if since and until > now else now
    firing = False
    for n, (kind, time, _) in enumerate(changes):
        if kind != "reminded":
            firing = kind not in ("resolved", "vanished")
        if not firing:
            continue
        last = n + 1 == len(changes)
        end = notified_until if last else min(changes[n + 1][1], notified_until)
        time += RESEND_AFTER
        while time < end or (last and time == end):
            recorded.append(("resent", time, None))
            time += RESEND_AFTER
    recorded.sort(key=lambda event: event[1])
    return [(occurrence_id * 1000 + n, kind, time, due)
            for n, (kind, time, due) in enumerate(recorded)]


def pending_reminder(occurrence_id, now):
    """When the occurrence's pending reminder comes due, or None."""
    due = None
    for _, kind, _, remind_at in events(occurrence_id, now):
        if kind in ("reminder_set", "reminder_cancelled", "reminded"):
            due = remind_at
    return due


def occurrence(occurrence_id, now):
    """The occurrence as the server describes it at `now`, or None before its first event."""
    alert_fields = SCENARIO[occurrence_id - 1][0]
    recorded = events(occurrence_id, now)
    if not recorded:
        return None
    changes = [event for event in recorded if event[1] not in REMINDER_NOTES]
    state = [event for event in changes if event[1] != "reminded"][-1]
    first, last = recorded[0][2], changes[-1]
    resolved_at = state[2] if state[1] in ("resolved", "vanished") else None
    vanished = state[1] == "vanished"
    since, until = SILENCED.get(occurrence_id, (None, None))
    silenced = until is not None and until > now
    notified_until = resolved_at or (min(since, now) if silenced else now)
    if vanished:
        # As ADR 0014 has it: notifications stopped (the alert was silenced), it was gone
        # from Alertmanager 5 minutes before Achtung resolved it, and Achtung waited 10
        # minutes after the last notification before even looking.
        notified_until = resolved_at - datetime.timedelta(minutes=16)
    repeats = max(int((notified_until - first).total_seconds() // (REPEAT_MINUTES * 60)), 0)
    last_received = first + datetime.timedelta(minutes=repeats * REPEAT_MINUTES)
    return {
        "id": occurrence_id,
        "instance": alert_fields["instance"],
        "channel": alert_fields["channel"],
        "source": "alertmanager",
        "sourceKey": alert_fields["sourceKey"],
        "status": "resolved" if resolved_at else "firing",
        "severity": alert_fields["severity"],
        "title": alert_fields["title"],
        "summary": alert_fields["summary"],
        "labels": alert_fields["labels"],
        "annotations": alert_fields["annotations"],
        "links": alert_fields["links"],
        # Alertmanager reports the start a little before the first notification.
        "startsAt": iso(first - datetime.timedelta(seconds=30)),
        "endsAt": iso(resolved_at - datetime.timedelta(minutes=5) if vanished else resolved_at),
        "firstReceivedAt": iso(first),
        "lastReceivedAt": iso(last_received if vanished else max(last_received, state[2])),
        "lastEventAt": iso(last[2]),
        "lastEventKind": kind_of(last[1]),
        # A vanished resolve came with no notification.
        "notificationCount": repeats + 1 + (1 if resolved_at and not vanished else 0),
        "remindAt": iso(pending_reminder(occurrence_id, now)),
        "silencedUntil": iso(until) if silenced else None,
    }


def occurrences(now, instance=None, channel=None, status=None):
    """Newest change first, in the server's (lastEventAt, id) order."""
    found = []
    for occurrence_id in range(1, len(SCENARIO) + 1):
        described = occurrence(occurrence_id, now)
        if described is None:
            continue
        if instance and (described["instance"], described["channel"]) != (instance, channel):
            continue
        if status and described["status"] != status:
            continue
        found.append(described)
    return sorted(found, key=lambda o: (o["lastEventAt"], o["id"]), reverse=True)


def page(items, cursor):
    """One page and the cursor of the next: here simply the offset, encoded."""
    offset = int(base64.urlsafe_b64decode(cursor).decode()) if cursor else 0
    end = offset + PAGE_SIZE
    next_cursor = base64.urlsafe_b64encode(str(end).encode()).decode() if end < len(items) else None
    return {"occurrences": items[offset:end], "nextCursor": next_cursor}


def channels(now):
    found = {(a["instance"], a["channel"]): [] for a, _ in SCENARIO}
    for instance, channel in EMPTY_CHANNELS:
        found[(instance, channel)] = []
    for described in occurrences(now):
        found[(described["instance"], described["channel"])].append(described)
    return {
        "channels": [
            {
                "instance": instance,
                "slug": channel,
                "firing": sum(1 for o in listed if o["status"] == "firing"),
                "lastEventAt": max((o["lastEventAt"] for o in listed), default=None),
            }
            for (instance, channel), listed in sorted(found.items())
        ]
    }


def detail(occurrence_id, now):
    described = occurrence(occurrence_id, now) if 1 <= occurrence_id <= len(SCENARIO) else None
    if described is None:
        return None
    others = [
        o for o in occurrences(now)
        if o["id"] != occurrence_id
        and (o["instance"], o["channel"], o["sourceKey"])
        == (described["instance"], described["channel"], described["sourceKey"])
    ]
    # The demo person sets every reminder (they are personal, ADR 0028).
    history = [
        {
            "id": event_id,
            "kind": kind_of(kind),
            "cause": "vanished" if kind == "vanished" else None,
            "recordedAt": iso(time),
            "remindAt": iso(remind_at),
            "silencedUntil": None,
            "actor": PERSON if kind in ("reminder_set", "reminder_cancelled", "reminded") else None,
        }
        for event_id, kind, time, remind_at in events(occurrence_id, now)
    ] + [
        {
            "id": occurrence_id * 1000 + 500 + n,
            "kind": kind,
            "cause": None,
            "recordedAt": iso(time),
            "remindAt": None,
            "silencedUntil": iso(until),
            "actor": actor,
        }
        for n, (kind, time, until, actor) in enumerate(ACTIONS.get(occurrence_id, []))
        if time <= now
    ]
    history.sort(key=lambda event: event["recordedAt"])
    others.sort(key=lambda o: o["startsAt"], reverse=True)
    return {
        "occurrence": described,
        "events": history,
        "otherOccurrences": others[:20],
        "metricPanels": metric_panels(described),
        "actions": [action_offer(plugin, now) for plugin in PLUGINS],
        "handovers": [
            handover_view(handover, now) for handover in reversed(HANDOVERS)
            if handover["occurrenceId"] == occurrence_id
        ],
    }


# Handovers (ADR 0022): two made-up plugins. "Investigate with Agent" takes a handover
# after 2 seconds, reports progress and answers after 9; "Explain with a Model" isn't
# connected, so its button is off. One handover of the first alert ended before the start.
PLUGINS = [
    {"handler": "demo-agent", "handlerName": "Demo agent", "handlerVersion": "0.1.0",
     "action": "investigate", "title": "Investigate with Agent", "connected": True,
     "acceptsNote": True,
     "description": "Starts an agent that looks into the alert, read-only, and reports back."},
    {"handler": "demo-model", "handlerName": "Demo model", "handlerVersion": "0.3.0",
     "action": "explain", "title": "Explain with a Model", "connected": False,
     "acceptsNote": False,
     "description": "Asks a language model what the alert means and where to look."},
]
PROGRESS = [(2, "agent demo-1 started"), (4, "reading the pod's logs"),
            (7, "comparing with the last deploy")]
FINDINGS = """## What I found

The pod was **OOM-killed** four times in the last hour: its memory climbs to the limit \
within minutes of each start.

- The limit is 512 MiB; the last deploy raised the worker pool from 4 to 16.
- Nothing else in the namespace is affected.

## Where to look

Roll back the pool size, or raise the limit: see [the deploy](https://deploys.example.com/1842).
"""
# As asked for; the state is made from the time since (handover_view).
HANDOVERS = [{"id": 1, "occurrenceId": 1, "plugin": PLUGINS[0], "cancelledAt": None,
              "cancelledBy": None, "requestedBy": {"id": 2, "name": "Sam Example"},
              "note": "The api was deployed an hour ago. Start with its rollout.",
              "requestedAt": START - datetime.timedelta(minutes=25), "fails": False}]
FAIL_NEXT = [False]  # POST /demo/handover-fail: the next handover fails


def action_offer(plugin, now):
    seen = now if plugin["connected"] else START - datetime.timedelta(hours=3)
    return {
        "handler": plugin["handler"], "handlerName": plugin["handlerName"],
        "action": plugin["action"], "title": plugin["title"],
        "description": plugin["description"], "acceptsNote": plugin["acceptsNote"],
        "available": plugin["connected"],
        "lastSeenAt": iso(seen),
    }


def handover_view(handover, now):
    """The handover as the API has it, its state made from how long ago it was asked for."""
    plugin, asked = handover["plugin"], handover["requestedAt"]
    age = (now - asked).total_seconds()
    claimed = asked + datetime.timedelta(seconds=2)
    finished = asked + datetime.timedelta(seconds=9)
    cancelled = handover["cancelledAt"]
    ends = cancelled or finished
    seen = (ends - asked).total_seconds() if now >= ends else age
    view = {
        "id": handover["id"], "occurrenceId": handover["occurrenceId"],
        "handler": plugin["handler"], "handlerName": plugin["handlerName"],
        "handlerVersion": plugin["handlerVersion"], "action": plugin["action"],
        "title": plugin["title"], "state": "requested", "requestedAt": iso(asked),
        "requestedBy": handover["requestedBy"], "note": handover["note"], "cancelledBy": None,
        "claimedAt": iso(claimed) if seen >= 2 else None, "deadlineAt": None,
        "finishedAt": None, "summary": None, "body": None, "links": [], "error": None,
        "progress": [{"at": iso(asked + datetime.timedelta(seconds=after)), "message": message}
                     for after, message in PROGRESS if after <= seen],
    }
    if cancelled and now >= cancelled:
        view.update(state="cancelled", finishedAt=iso(cancelled),
                    cancelledBy=handover["cancelledBy"])
    elif age >= 9 and handover["fails"]:
        view.update(state="failed", finishedAt=iso(finished),
                    error="The agent wrote no findings before it stopped")
    elif age >= 9:
        view.update(
            state="succeeded", finishedAt=iso(finished),
            summary="The pod runs out of memory since the last deploy", body=FINDINGS,
            links=[{"title": "Memory dashboard", "url": "https://grafana.example.com/d/memory"}])
    elif age >= 2:
        view.update(state="running", deadlineAt=iso(claimed + datetime.timedelta(minutes=10)))
    return view


def hand_over(occurrence_id, body, now):
    if not 1 <= occurrence_id <= len(SCENARIO):
        return 404, {"error": "Occurrence not found"}
    plugin = next((p for p in PLUGINS
                   if (p["handler"], p["action"]) == (body.get("handler"), body.get("action"))), None)
    if plugin is None:
        return 409, {"error": "No handler offers this action"}
    note = body.get("note")
    if note is not None and not (isinstance(note, str) and 1 <= len(note.strip()) <= 4000):
        return 400, {"error": "body/note 1 to 4000 characters"}
    if note is not None and not plugin["acceptsNote"]:
        return 409, {"error": "This action takes no note"}
    for handover in HANDOVERS:
        view = handover_view(handover, now)
        if (handover["occurrenceId"], handover["plugin"]) == (occurrence_id, plugin) \
                and view["state"] in ("requested", "running"):
            return 200, view
    if not plugin["connected"]:
        return 409, {"error": f"{plugin['handlerName']} isn't connected"}
    handover = {"id": len(HANDOVERS) + 1, "occurrenceId": occurrence_id, "plugin": plugin,
                "requestedAt": now, "requestedBy": dict(PERSON), "cancelledAt": None,
                "note": None if note is None else note.strip(),
                "cancelledBy": None, "fails": FAIL_NEXT[0]}
    FAIL_NEXT[0] = False
    HANDOVERS.append(handover)
    return 201, handover_view(handover, now)


def cancel_handover(handover_id, now):
    if not 1 <= handover_id <= len(HANDOVERS):
        return 404, {"error": "Handover not found"}
    handover = HANDOVERS[handover_id - 1]
    state = handover_view(handover, now)["state"]
    if state not in ("requested", "running"):
        return 409, {"error": f"The handover is {state} already"}
    handover["cancelledAt"] = now
    handover["cancelledBy"] = dict(PERSON)
    return 200, handover_view(handover, now)


def fail_next_handover():
    FAIL_NEXT[0] = True
    return 200, {"next": "fails"}


IGNORED = ["InfoInhibitor", "Watchdog"]  # the ignored alert names (Settings)


def set_ignored(body):
    names = body.get("names")
    if not isinstance(names, list) or len(names) > 200:
        return 400, {"error": "names must be a list of at most 200 alert names"}
    trimmed = [name.strip() if isinstance(name, str) else "" for name in names]
    if any(not name or len(name) > 200 for name in trimmed):
        return 400, {"error": "An alert name must have 1 to 200 characters"}
    IGNORED[:] = sorted(set(trimmed))
    return 200, {"names": IGNORED}


def matching(items, query):
    """The search parameters (q, label, severity, instance), like the server (ADR 0017)."""
    text = (query.get("q", [""])[0] or "").strip().lower()
    labels = [entry.split("=", 1) for entry in query.get("label", []) if "=" in entry]
    severities = query.get("severity", [])
    instance = query.get("instance", [None])[0]

    def matches(item):
        haystack = [item["title"], item.get("summary") or "", *item["labels"], *item["labels"].values()]
        return (
            (not text or any(text in part.lower() for part in haystack))
            and all(item["labels"].get(name) == value for name, value in labels)
            and (not severities or item["severity"] in severities)
            and (instance is None or item["instance"] == instance)
        )

    return [item for item in items if matches(item)]


# Home (ADR 0010): each instance's Alertmanager as it would read. Its alerts are the firing
# occurrences of that instance, plus a few Alertmanager has that Achtung doesn't: one that
# never arrived (the delivery check flags it) and some inhibited ones.
ALERTMANAGERS = ["eu-prod", "staging", "us-prod"]
# Every Alertmanager fires these all the time; the default ignored names leave them out. They
# go to the IRM heartbeat and a null receiver, not to Achtung, so they're never "missing".
ALWAYS_FIRING = [
    ("watchdog", "unknown", "Watchdog", "The alerting pipeline works.", "active", -3 * 24 * 60, {}),
    ("info-inhibitor", "unknown", "InfoInhibitor", "Inhibits info alerts.", "active", -3 * 24 * 60,
     {}),
]
ONLY_IN_ALERTMANAGER = {
    "eu-prod": [
        ("x1", "warning", "KubeJobFailed", "Job reports-nightly-29384 failed.", "active", -42,
         {"namespace": "reports", "job": "reports-nightly"}),
        ("x2", "info", "TargetDown", "1 of 4 blackbox targets is down.", "inhibited", -30,
         {"namespace": "monitoring", "job": "blackbox"}),
    ],
    "us-prod": [
        ("x3", "warning", "KubeHpaMaxedOut", "HPA checkout-api has run at max replicas for 15 "
         "minutes.", "inhibited", -20, {"namespace": "prod", "horizontalpodautoscaler": "checkout-api"}),
    ],
    "staging": [],
}
# Grafana IRM's heartbeat per Alertmanager: receiving with a miss yesterday, missing for a
# while, and none for staging, which has no IRM integration.
IRM = {
    "eu-prod": ("receiving", None, (-26 * 60, -26 * 60 + 2)),
    "us-prod": ("missing", -12, None),
    "staging": None,
}
# Silences made from a tile for alerts only Alertmanager has:
# (instance, fingerprint) -> (since, until).
SILENCED_IN_ALERTMANAGER = {}
# A maintenance silence for a whole namespace, made in Alertmanager itself.
MAINTENANCE = {"instance": "eu-prod", "id": "s-maintenance", "startsAt": -60, "endsAt": 100,
               "createdBy": "ops@example.com", "comment": "Loki storage migration",
               "matchers": [("namespace", "logging")]}
SEVERITY_ORDER = ["critical", "warning", "info", "unknown"]


def alertmanager_alerts(instance, now, ignoring=True):
    """The instance's alerts as its Alertmanager has them, in the API's order; without the
    ignored alert names, as Home shows them (ADR 0011), unless `ignoring` is false."""
    alerts = []
    for o in occurrences(now, status="firing"):
        if o["instance"] != instance:
            continue
        silenced = o["silencedUntil"] is not None
        alerts.append({
            "fingerprint": o["sourceKey"], "title": o["title"], "severity": o["severity"],
            "summary": o["summary"], "startsAt": o["startsAt"], "labels": o["labels"],
            "annotations": o["annotations"], "state": "silenced" if silenced else "active",
            "silencedUntil": o["silencedUntil"], "occurrenceId": o["id"],
        })
    for key, severity, title, summary, state, minutes, labels in (
        ALWAYS_FIRING + ONLY_IN_ALERTMANAGER[instance]
    ):
        _, until = SILENCED_IN_ALERTMANAGER.get((instance, key), (None, None))
        silenced = until is not None and until > now
        alerts.append({
            "fingerprint": key, "title": title, "severity": severity, "summary": summary,
            "startsAt": iso(at(minutes)),
            "labels": {"alertname": title, "severity": severity, **labels},
            "annotations": {"summary": summary},
            "state": "silenced" if silenced else state,
            "silencedUntil": iso(until) if silenced else None, "occurrenceId": None,
            "_routedToAchtung": title not in ("Watchdog", "InfoInhibitor"),
        })
    if ignoring:
        alerts = [a for a in alerts if a["labels"].get("alertname") not in IGNORED]
    alerts.sort(key=lambda a: a["startsAt"], reverse=True)
    alerts.sort(key=lambda a: SEVERITY_ORDER.index(a["severity"]))
    return alerts


def alert_list(instance, now):
    if instance not in ALERTMANAGERS:
        return 404, {"error": f"Instance {instance} has no Alertmanager configured"}
    alerts = [{k: v for k, v in a.items() if not k.startswith("_")}
              for a in alertmanager_alerts(instance, now)]
    return 200, {"instance": instance, "reachable": True, "error": None,
                 "checkedAt": iso(now - datetime.timedelta(seconds=20)), "alerts": alerts}


def irm(instance, now):
    if IRM[instance] is None:
        return None
    status, since, missed = IRM[instance]
    return {"status": status, "since": iso(at(since)) if since is not None else None,
            "lastMissedFrom": iso(at(missed[0])) if missed else None,
            "lastMissedTo": iso(at(missed[1])) if missed else None,
            "checkedAt": iso(now - datetime.timedelta(seconds=40)), "error": None}


def overview(instance, now):
    alerts = alertmanager_alerts(instance, now)
    active = [a for a in alerts if a["state"] == "active"]
    count = lambda severity: sum(1 for a in active if a["severity"] == severity)
    ten_minutes_ago = iso(now - datetime.timedelta(minutes=10))
    return {
        "instance": instance, "reachable": True, "error": None,
        "checkedAt": iso(now - datetime.timedelta(seconds=20)),
        "open": {"total": len(active), "critical": count("critical"),
                 "warning": count("warning"), "info": count("info"), "other": count("unknown")},
        "silenced": sum(1 for a in alerts if a["state"] == "silenced"),
        "inhibited": sum(1 for a in alerts if a["state"] == "inhibited"),
        # Watchdog's heart doesn't depend on the ignored names.
        "watchdog": "firing" if any(
            a["labels"].get("alertname") == "Watchdog"
            for a in alertmanager_alerts(instance, now, ignoring=False)) else "absent",
        "delivery": {
            "missingInAchtung": sorted(
                ({k: a[k] for k in ("fingerprint", "title", "severity", "startsAt")}
                 for a in active if a["occurrenceId"] is None and a["startsAt"] < ten_minutes_ago
                 and a.get("_routedToAchtung", True)),
                key=lambda missing: missing["startsAt"]),
            "staleInAchtung": [],
        },
        "irm": irm(instance, now),
    }


def silences(now):
    """Every active silence, the soonest to end first."""
    found = []
    for occurrence_id, (since, until) in SILENCED.items():
        described = occurrence(occurrence_id, now)
        if described is None or until <= now:
            continue
        found.append({
            "instance": described["instance"], "id": f"s-{occurrence_id}", "startsAt": iso(since),
            "endsAt": iso(until), "createdBy": "Achtung",
            "comment": f"Silenced from Achtung: {described['instance']} #{described['channel']}, "
                       f"{described['title']}",
            "matchers": [{"name": name, "value": value, "isRegex": False, "isEqual": True}
                         for name, value in sorted(described["labels"].items())],
        })
    for (instance, key), (since, until) in SILENCED_IN_ALERTMANAGER.items():
        alert = next((a for a in alertmanager_alerts(instance, now, ignoring=False)
                      if a["fingerprint"] == key), None)
        if until > now and alert is not None:
            found.append({
                "instance": instance, "id": f"s-{key}", "startsAt": iso(since),
                "endsAt": iso(until), "createdBy": "Achtung",
                "comment": f"Silenced from Achtung: {instance}, {alert['title']}",
                # Exactly the alert's labels, as ADR 0016 makes them.
                "matchers": [{"name": name, "value": value, "isRegex": False, "isEqual": True}
                             for name, value in sorted(alert["labels"].items())],
            })
    m = MAINTENANCE
    if at(m["endsAt"]) <= now:
        return sorted(found, key=lambda s: s["endsAt"])
    found.append({
        "instance": m["instance"], "id": m["id"], "startsAt": iso(at(m["startsAt"])),
        "endsAt": iso(at(m["endsAt"])), "createdBy": m["createdBy"], "comment": m["comment"],
        "matchers": [{"name": name, "value": value, "isRegex": False, "isEqual": True}
                     for name, value in m["matchers"]],
    })
    return sorted(found, key=lambda s: s["endsAt"])


def home(now):
    every = occurrences(now)
    day_ago = now - datetime.timedelta(hours=24)
    # Per alert (channel and source key) across its occurrences, shown as its newest one;
    # ties go to the alert with the newest event.
    by_alert = {}
    for o in every:
        recent = [e[2] for e in events(o["id"], now)
                  if e[1] in ("fired", "reopened", "resent") and e[2] >= day_ago]
        key = (o["instance"], o["channel"], o["sourceKey"])
        count, newest, shown = by_alert.get(key, (0, None, None))
        if shown is None or o["startsAt"] > shown["startsAt"]:
            shown = o
        latest = max(recent + ([newest] if newest else []), default=None)
        by_alert[key] = (count + len(recent), latest, shown)
    noisy = [{"occurrence": shown, "events": count, "_newest": newest}
             for count, newest, shown in by_alert.values() if count >= 2]
    noisy.sort(key=lambda n: (n["events"], n["_newest"]), reverse=True)
    for n in noisy:
        del n["_newest"]
    firing = sorted((o for o in every if o["status"] == "firing"), key=lambda o: o["startsAt"])
    return {"alertmanagers": [overview(instance, now) for instance in ALERTMANAGERS],
            "silences": silences(now), "noisiest": noisy[:10], "longestFiring": firing[:10]}


def still_since(silences, key, now):
    """When a silence still on began, so changing its end keeps its history (ADR 0015)."""
    since, until = silences.get(key, (None, None))
    return since if until is not None and until > now else now


def silence_alerts(instance, body, now):
    """Silences each alert of the instance's Alertmanager by fingerprint (ADR 0016)."""
    if instance not in ALERTMANAGERS:
        return 404, {"error": f"Instance {instance} has no Alertmanager configured"}
    fingerprints, seconds = body.get("fingerprints"), body.get("durationSeconds")
    if (not isinstance(fingerprints, list) or not 1 <= len(fingerprints) <= 500
            or not all(isinstance(key, str) and key for key in fingerprints)):
        return 400, {"error": "fingerprints must list 1 to 500 alerts"}
    if not isinstance(seconds, int) or not 60 <= seconds <= 30 * 24 * 3600:
        return 400, {"error": "durationSeconds must be between 60 and 2592000"}
    until = now + datetime.timedelta(seconds=seconds)
    # A fresh read, with the ignored names too, as the server's.
    alerts = {a["fingerprint"]: a for a in alertmanager_alerts(instance, now, ignoring=False)}
    results = []
    for key in fingerprints:
        found = alerts.get(key)
        if found is None:
            results.append({"fingerprint": key, "silencedUntil": None,
                            "error": "No longer in Alertmanager"})
            continue
        if found["occurrenceId"] is not None:
            SILENCED[found["occurrenceId"]] = (still_since(SILENCED, found["occurrenceId"], now), until)
        else:
            SILENCED_IN_ALERTMANAGER[(instance, key)] = (
                still_since(SILENCED_IN_ALERTMANAGER, (instance, key), now), until)
        results.append({"fingerprint": key, "silencedUntil": iso(until), "error": None})
    return 200, {"alerts": results}


def get(path, query, now):
    cursor = query.get("cursor", [None])[0]
    status = query.get("status", [None])[0]
    if path == "/api/channels":
        return 200, channels(now)
    if path == "/api/settings/ignored-alerts":
        return 200, {"names": IGNORED}
    if path == "/api/home":
        return 200, home(now)
    if path == "/api/notifications/config":
        return 200, demo_notifications.config()
    if path == "/api/notifications/destinations":
        return demo_notifications.destinations(now)
    if path == "/api/notifications/config/versions":
        return demo_notifications.versions()
    if match := re.fullmatch(r"/api/notifications/config/versions/(\d+)", path):
        return demo_notifications.version(int(match.group(1)))
    if path == "/api/notifications/labels":
        return demo_notifications.labels(occurrences(now))
    if match := re.fullmatch(r"/api/alertmanagers/([^/]+)/alerts", path):
        return alert_list(match.group(1), now)
    if any("=" not in entry or entry.startswith("=") for entry in query.get("label", [])):
        return 400, {"error": "A label filter is name=value"}
    if path == "/api/occurrences":
        return 200, page(matching(occurrences(now, status=status), query), cursor)
    if match := re.fullmatch(r"/api/instances/([^/]+)/channels/([^/]+)/occurrences", path):
        instance, channel = match.groups()
        if not any((c["instance"], c["slug"]) == (instance, channel)
                   for c in channels(now)["channels"]):
            return 404, {"error": f"Channel {instance}/{channel} not found"}
        return 200, page(matching(occurrences(now, instance, channel, status), query), cursor)
    if match := re.fullmatch(r"/api/occurrences/(\d+)/metrics/([^/]+)", path):
        panel = match.group(2)
        if panel not in GRAPHS:
            return 400, {"error": "params/panel must be one of " + ", ".join(GRAPHS)}
        found = detail(int(match.group(1)), now)
        if found is None:
            return 404, {"error": "Occurrence not found"}
        if panel not in found["metricPanels"]:
            return 404, {"error": "The occurrence has no such graph"}
        return 200, GRAPHS[panel](found["occurrence"], now)
    if match := re.fullmatch(r"/api/handovers/(\d+)", path):
        if not 1 <= int(match.group(1)) <= len(HANDOVERS):
            return 404, {"error": "Handover not found"}
        return 200, handover_view(HANDOVERS[int(match.group(1)) - 1], now)
    if match := re.fullmatch(r"/api/occurrences/(\d+)", path):
        found = detail(int(match.group(1)), now)
        return (200, found) if found else (404, {"error": "Occurrence not found"})
    return 404, {"error": "Not found"}


# Which alerts have a CPU graph, and its shape: the instances with a metrics backend, and
# alerts about a workload's pod. Alerts fired on demand climb to the limit.
CPU_SHAPES = {"a1": "climb", "a2": "worker", "a3": "climb", "a4": "crashloop",
              "b1": "climb", "b2": "climb", "b3": "crashloop"}
METRICS_INSTANCES = ("eu-prod", "us-prod")


def cpu_shape(described):
    if described["instance"] not in METRICS_INSTANCES:
        return None
    key = described["sourceKey"]
    return CPU_SHAPES.get(key, "climb" if key.startswith("d") else None)


# The disk alerts' panels, by their keys.
DISK_PANELS = {"e4": "filesystem-space", "e5": "pvc-space"}


def metric_panels(described):
    """The panels the server would list: a pod's two, a disk's one, none without a backend."""
    if described["instance"] not in METRICS_INSTANCES:
        return []
    if described["sourceKey"] in DISK_PANELS:
        return [DISK_PANELS[described["sourceKey"]]]
    return ["pod-cpu", "pod-memory"] if cpu_shape(described) else []


def metric_window(described, now, scale=1):
    """The server's window (domain/metrics.ts): the last 3 hours while firing, else from
    2.5 hours before the start to 30 minutes after the end, 3 hours to a day, at 1 minute.
    A disk's (scale 8) is 8 times as long, at most a week."""
    hours = lambda count: datetime.timedelta(hours=count * scale)  # noqa: E731
    if described["status"] == "firing":
        end = now
        start = end - hours(3)
    else:
        starts = parse_iso(described["startsAt"])
        ends = parse_iso(described["endsAt"])
        end = min(now, ends + hours(0.5))
        start = min(starts - hours(2.5), end - hours(3))
        end = min(end, start + datetime.timedelta(days=7 if scale > 1 else 1))
    span = (end - start).total_seconds()
    step = next((step for step in (60, 120, 300, 600, 900, 1800) if span / step <= 240), 3600)
    floor = lambda t: datetime.datetime.fromtimestamp(  # noqa: E731
        t.timestamp() // step * step, datetime.timezone.utc)
    return floor(start), floor(end), step


def cpu_graph(described, now):
    """Made-up CPU per container, the same on every reload: noise is seeded by the time."""
    shape = cpu_shape(described)
    start, end, step = metric_window(described, now)
    fired = parse_iso(described["startsAt"])
    ended = parse_iso(described["endsAt"]) if described["endsAt"] else None
    container = "worker" if shape == "worker" else "api"
    request, limit = (0.5, 1.0) if shape == "worker" else (0.25, 0.5)
    main, sidecar, requests, limits = [], [], [], []
    time_ = start
    while time_ <= end:
        minutes = (time_ - fired).total_seconds() / 60
        noise = random.Random(f"{described['sourceKey']}{time_.timestamp()}")
        value = None
        if shape == "climb":
            # Steady, then a climb from 40 minutes before the alert to the limit, throttled
            # there while it fires, back down once it resolved.
            value = 0.16 + 0.02 * math.sin(minutes / 9) + noise.uniform(-0.015, 0.015)
            if minutes > -40:
                value += min((minutes + 40) / 40, 1) * 0.32
            if ended and time_ > ended:
                value = 0.18 + noise.uniform(-0.015, 0.015)
            value = min(value, limit * 0.98 + noise.uniform(0, 0.01))
        elif shape == "worker":
            value = 0.62 + 0.18 * math.sin(minutes / 23) + noise.uniform(-0.05, 0.05)
            if minutes > -20:
                value += 0.2
            value = min(value, limit * 0.97 + noise.uniform(0, 0.02))
        elif shape == "crashloop":
            # Builds up after each restart until it's killed, a few minutes of nothing while
            # it restarts; after the alert resolved the pod is gone, replaced by another.
            if ended and time_ > ended - datetime.timedelta(minutes=4):
                value = None
            elif minutes < 0:
                value = 0.12 + noise.uniform(-0.01, 0.01)
            else:
                cycle = minutes % 9
                value = None if cycle > 7 else 0.12 + cycle * 0.045 + noise.uniform(-0.01, 0.01)
        if value is not None:
            point = {"at": iso(time_), "value": round(max(value, 0), 4)}
            main.append(point)
            sidecar.append({"at": point["at"], "value": round(0.012 + noise.uniform(0, 0.006), 4)})
            requests.append({"at": point["at"], "value": request})
            limits.append({"at": point["at"], "value": limit})
        time_ += datetime.timedelta(seconds=step)
    series = [
        {"name": container, "role": "usage", "points": main},
        {"name": container, "role": "request", "points": requests},
        {"name": container, "role": "limit", "points": limits},
    ]
    if shape == "worker":
        series.append({"name": "istio-proxy", "role": "usage", "points": sidecar})
    return {"panel": "pod-cpu", "unit": "cores", "from": iso(start), "to": iso(end),
            "stepSeconds": step, "series": [one for one in series if one["points"]],
            "truncated": False, "fullAt": None}


MIB = 2 ** 20


def memory_graph(described, now):
    """Made-up memory per container, the same on every reload, like cpu_graph's. The
    crash-looping pod climbs to its limit and is OOM-killed, restarted after each kill."""
    shape = cpu_shape(described)
    start, end, step = metric_window(described, now)
    fired = parse_iso(described["startsAt"])
    ended = parse_iso(described["endsAt"]) if described["endsAt"] else None
    container = "worker" if shape == "worker" else "api"
    # The crash-looping pod's limit is the one its alert's description names.
    request, limit = {"worker": (768 * MIB, 1024 * MIB), "crashloop": (128 * MIB, 256 * MIB)}.get(
        shape, (256 * MIB, 512 * MIB))
    main, sidecar, requests, limits, kills = [], [], [], [], []
    stopped = False
    time_ = start
    while time_ <= end:
        minutes = (time_ - fired).total_seconds() / 60
        noise = random.Random(f"mem{described['sourceKey']}{time_.timestamp()}")
        value = None
        if shape == "climb":
            # Steady, with a garbage collector's sawtooth: the CPU is the story here.
            value = (190 + 14 * ((minutes % 17) / 17) + noise.uniform(-3, 3)) * MIB
        elif shape == "worker":
            value = (760 + 120 * math.sin(minutes / 31) + noise.uniform(-10, 10)) * MIB
        elif shape == "crashloop":
            # As its CPU: up for 7 minutes of every 9, gone for 2. After the alert fired it
            # climbs to the limit each time and is killed there; the restart is when the
            # server sees the kill.
            if ended and time_ > ended - datetime.timedelta(minutes=4):
                value = None
            elif minutes < 0:
                value = (90 + noise.uniform(-3, 3)) * MIB
            else:
                cycle = minutes % 9
                value = None if cycle > 7 else min(
                    (90 + cycle / 6 * 170 + noise.uniform(-3, 3)) * MIB,
                    limit - noise.uniform(1, 3) * MIB)
        if value is not None:
            point = {"at": iso(time_), "value": round(value)}
            if stopped and shape == "crashloop" and minutes > 0:
                kills.append({"at": point["at"], "value": 1})
            main.append(point)
            sidecar.append({"at": point["at"], "value": round((58 + noise.uniform(0, 4)) * MIB)})
            requests.append({"at": point["at"], "value": request})
            limits.append({"at": point["at"], "value": limit})
        stopped = value is None
        time_ += datetime.timedelta(seconds=step)
    series = [
        {"name": container, "role": "usage", "points": main},
        {"name": container, "role": "request", "points": requests},
        {"name": container, "role": "limit", "points": limits},
        {"name": container, "role": "oom-kill", "points": kills},
    ]
    if shape == "worker":
        series.append({"name": "istio-proxy", "role": "usage", "points": sidecar})
    return {"panel": "pod-memory", "unit": "bytes", "from": iso(start), "to": iso(end),
            "stepSeconds": step, "series": [one for one in series if one["points"]],
            "truncated": False, "fullAt": None}


GIB = 2 ** 30


def disk_graph(described, now):
    """Made-up used space against the disk's size over the last day, the same on every
    reload: the node's filesystem fills steadily, the claim saw-tooths with compactions."""
    panel = DISK_PANELS[described["sourceKey"]]
    start, end, step = metric_window(described, now, scale=8)
    size = 196.7 * GIB if panel == "filesystem-space" else 50 * GIB
    used = []
    time_ = start
    while time_ <= end:
        hours = (time_ - now).total_seconds() / 3600
        noise = random.Random(f"disk{described['sourceKey']}{time_.timestamp()}")
        if panel == "filesystem-space":
            # Image pulls fill it 1% an hour, a little faster during the day's deploys.
            share = 0.86 + hours * 0.0105 + 0.004 * math.sin(hours / 3.8)
        else:
            # Grows 3.6% an hour until a compaction frees 18% every 5 hours; nearly full now.
            share = 0.79 + 0.18 * ((hours / 5 + 0.98) % 1)
        used.append({"at": iso(time_), "value": round((share + noise.uniform(-0.001, 0.001)) * size)})
        time_ += datetime.timedelta(seconds=step)
    name = "/var/lib/containerd" if panel == "filesystem-space" else "data-loki-ingester-0"
    firing = described["status"] == "firing"
    return {"panel": panel, "unit": "bytes", "from": iso(start), "to": iso(end),
            "stepSeconds": step, "series": [
                {"name": name, "role": "usage", "points": used},
                {"name": name, "role": "capacity",
                 "points": [{"at": point["at"], "value": round(size)} for point in used]},
            ], "truncated": False,
            "fullAt": full_at(used, size, end, step) if firing else None}


def full_at(used, size, end, step):
    """The server's estimate (domain/disk.ts fullAtOf): where a line through the last 6
    hours reaches the size, if it rises, fits closely and gets there within a week."""
    recent = [(parse_iso(p["at"]), p["value"]) for p in used
              if parse_iso(p["at"]) >= end - datetime.timedelta(hours=6)]
    if len(recent) < 12 or (end - recent[-1][0]).total_seconds() > 2 * step:
        return None
    last = recent[-1][0]
    xs = [(time_ - last).total_seconds() / 3600 for time_, _ in recent]
    ys = [value for _, value in recent]
    mean_x, mean_y = sum(xs) / len(xs), sum(ys) / len(ys)
    sxx = sum((x - mean_x) ** 2 for x in xs)
    sxy = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys))
    syy = sum((y - mean_y) ** 2 for y in ys)
    if sxx == 0 or syy == 0 or sxy <= 0 or sxy * sxy / (sxx * syy) < 0.9:
        return None
    slope = sxy / sxx
    fitted = mean_y - slope * mean_x
    full = last + datetime.timedelta(hours=(size - fitted) / slope)
    if fitted >= size or full > end + datetime.timedelta(days=7):
        return None
    full = datetime.datetime.fromtimestamp(round(full.timestamp() / 60) * 60, datetime.timezone.utc)
    return iso(full)


GRAPHS = {"pod-cpu": cpu_graph, "pod-memory": memory_graph,
          "filesystem-space": disk_graph, "pvc-space": disk_graph}

FIRED_ON_DEMAND = [
    ("eu-prod", "payments", "PaymentsApiDown", "payments-api answers 503 on every request.",
     "payments-api"),
    ("us-prod", "checkout", "CheckoutErrorBudgetBurn", "Checkout burns its error budget 14x.",
     "checkout-api"),
    ("eu-prod", "databases", "PostgresPrimaryDown", "orders-db primary is unreachable.",
     "orders-db"),
    ("us-prod", "platform", "NodeNotReady", "Node worker-21 has been NotReady for 5 minutes.",
     "kubelet"),
    ("eu-prod", "platform", "IngressCertificateExpired", "TLS certificate for shop.example.com "
     "expired.", "ingress"),
]


def fire(count, now):
    """Adds `count` new critical occurrences firing now; returns their ids."""
    minutes = (now - START).total_seconds() / 60
    ids = []
    for n in range(count):
        instance, channel, title, summary, service = FIRED_ON_DEMAND[
            (len(SCENARIO) + n) % len(FIRED_ON_DEMAND)]
        key = f"d{len(SCENARIO) + 1}"
        SCENARIO.append((alert(key, instance, channel, "critical", title, summary, service),
                         [("fired", minutes)]))
        ids.append(len(SCENARIO))
    return 200, {"fired": ids}


def resend(now):
    """Records a resend now on the newest firing occurrence, as an hour's quiet would."""
    firing = occurrences(now, status="firing")
    if not firing:
        return 404, {"error": "Nothing is firing"}
    occurrence_id = firing[0]["id"]
    SCENARIO[occurrence_id - 1][1].append(("resent", (now - START).total_seconds() / 60))
    return 200, {"resent": occurrence_id}


def resolve(now):
    """Resolves the newest firing occurrence now."""
    firing = occurrences(now, status="firing")
    if not firing:
        return 404, {"error": "Nothing is firing"}
    occurrence_id = firing[0]["id"]
    SCENARIO[occurrence_id - 1][1].append(("resolved", minutes_of(now)))
    return 200, {"resolved": occurrence_id}


def flap(now):
    """Adds an alert that fired and resolved four times in the last hour, just now last."""
    key = f"d{len(SCENARIO) + 1}"
    flapping = alert(
        key, "us-prod", "platform", "warning", "ProbeSuccessRateLow",
        "Blackbox probes of status.example.com succeed less than 90% of the time.",
        "blackbox-exporter", "monitoring")
    minutes = minutes_of(now)
    ids = []
    for ago in (54, 36, 18, 0):
        SCENARIO.append(
            (flapping, [("fired", minutes - ago - 6), ("resolved", minutes - ago)]))
        ids.append(len(SCENARIO))
    return 200, {"flapped": ids}


def minutes_of(time):
    return (time - START).total_seconds() / 60


def set_reminder(occurrence_id, body, now):
    if not 1 <= occurrence_id <= len(SCENARIO) or occurrence(occurrence_id, now) is None:
        return 404, {"error": "Occurrence not found"}
    try:
        remind_at = datetime.datetime.fromisoformat(body.get("remindAt", ""))
    except (TypeError, ValueError):
        return 400, {"error": "remindAt must be a date-time with an offset"}
    if remind_at.tzinfo is None:
        return 400, {"error": "remindAt must be a date-time with an offset"}
    if remind_at <= now:
        return 400, {"error": "A reminder must be in the future"}
    if remind_at - now > datetime.timedelta(days=365):
        return 400, {"error": "A reminder can be at most a year ahead"}
    SCENARIO[occurrence_id - 1][1].append(
        ("reminder_set", minutes_of(now), minutes_of(remind_at)))
    return 200, occurrence(occurrence_id, now)


def cancel_reminder(occurrence_id, now):
    if not 1 <= occurrence_id <= len(SCENARIO) or occurrence(occurrence_id, now) is None:
        return 404, {"error": "Occurrence not found"}
    if pending_reminder(occurrence_id, now) is not None:
        SCENARIO[occurrence_id - 1][1].append(("reminder_cancelled", minutes_of(now)))
    return 200, occurrence(occurrence_id, now)


def remind_now(now):
    """Makes every pending reminder come due now, as if its time had come."""
    reminded = []
    for occurrence_id in range(1, len(SCENARIO) + 1):
        if pending_reminder(occurrence_id, now) is None:
            continue
        scenario = SCENARIO[occurrence_id - 1][1]
        latest = max(
            (n for n, event in enumerate(scenario) if event[0] == "reminder_set"),
            key=lambda n: scenario[n][1])
        scenario[latest] = (*scenario[latest][:2], minutes_of(now))
        reminded.append(occurrence_id)
    return 200, {"reminded": reminded}


def silence(occurrence_id, body, now):
    described = occurrence(occurrence_id, now) if 1 <= occurrence_id <= len(SCENARIO) else None
    if described is None:
        return 404, {"error": "Occurrence not found"}
    seconds = body.get("durationSeconds")
    if not isinstance(seconds, int) or not 60 <= seconds <= 30 * 24 * 3600:
        return 400, {"error": "durationSeconds must be between 60 and 2592000"}
    until = now + datetime.timedelta(seconds=seconds)
    SILENCED[occurrence_id] = (still_since(SILENCED, occurrence_id, now), until)
    ACTIONS.setdefault(occurrence_id, []).append(("silenced", now, until, dict(PERSON)))
    return 200, occurrence(occurrence_id, now)


def unsilence(occurrence_id, now):
    if not 1 <= occurrence_id <= len(SCENARIO) or occurrence(occurrence_id, now) is None:
        return 404, {"error": "Occurrence not found"}
    if SILENCED.pop(occurrence_id, None) is not None:
        ACTIONS.setdefault(occurrence_id, []).append(("silence_ended", now, None, dict(PERSON)))
    return 200, occurrence(occurrence_id, now)


STREAMS = []  # a queue per open change stream
STREAMS_LOCK = threading.Lock()
KEEPALIVE_SECONDS = 20


def publish(kind):
    """Tells every open change stream that `kind` changed."""
    with STREAMS_LOCK:
        for stream in STREAMS:
            stream.put(kind)


def announce_occurrences():
    """Announces the occurrences changing as time goes by, as ingesting would: the
    scenario's events as their time comes, resends, and repeated notifications."""
    def state():
        now = datetime.datetime.now(datetime.timezone.utc)
        return [(o["id"], o["lastEventAt"], o["lastReceivedAt"]) for o in occurrences(now)]

    last = state()
    while True:
        time.sleep(1)
        current = state()
        if current != last:
            last = current
            publish("occurrences")


# Sign-in (ADR 0028): one made-up person, signed in on this Mac and one other device.
SIGN_IN_REQUIRED = os.environ.get("DEMO_SIGN_IN", "required") != "optional"
PERSON = {"id": 1, "name": "Alex Example"}
DEVICES = {"achtung_demo-laptop": {"id": 2, "name": "Alex's MacBook Air",
                                   "createdAt": iso(at(-60 * 24 * 30)),
                                   "lastUsedAt": iso(at(-60 * 3))}}
REVOKED = set()
DEVICE_IDS = itertools.count(3)
TOKEN = re.compile(r"achtung_[A-Za-z0-9_-]+")
CODE_CHARACTERS = set("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
ACCOUNT_LOCK = threading.Lock()


def device_of(token, now, name="Alex's iMac"):
    """The demo person's device with this token, made on first sight."""
    with ACCOUNT_LOCK:
        if token not in DEVICES:
            DEVICES[token] = {"id": next(DEVICE_IDS), "name": name,
                              "createdAt": iso(now), "lastUsedAt": iso(now)}
        DEVICES[token]["lastUsedAt"] = iso(now)
        return DEVICES[token]


def devices():
    return {"devices": sorted(DEVICES.values(), key=lambda device: device["id"])}


def enrol(body, now):
    code = (body.get("code") or "").upper().replace("-", "").replace(" ", "")
    code = code.replace("O", "0").replace("I", "1").replace("L", "1")
    name = (body.get("name") or "").strip()
    if len(code) != 16 or not set(code) <= CODE_CHARACTERS:
        return 400, {"error": "This code is not valid (any more)"}
    if not name:
        return 400, {"error": "A name can't be empty"}
    PERSON["name"] = name
    token = f"achtung_{secrets.token_urlsafe(32)}"
    # Not the name the app sends, which is the real Mac's: the demo shows made-up data only.
    device = device_of(token, now, "Alex's iMac")
    return 200, {"token": token, "me": {"actor": PERSON, "device": device}}


def account(path, method, token, body, now):
    """The account routes; None for any other path."""
    if path == "/api/me" and method == "GET":
        me = None if token is None else {"actor": PERSON, "device": device_of(token, now, "Alex's iMac")}
        return 200, {"signIn": "required" if SIGN_IN_REQUIRED else "optional", "me": me}
    if path.startswith("/api/me/") or path == "/api/invites":
        if token is None:
            return 401, {"error": "Sign in to use this server"}
        if path == "/api/me/devices" and method == "GET":
            return 200, devices()
        if (match := re.fullmatch(r"/api/me/devices/(\d+)", path)) and method == "DELETE":
            with ACCOUNT_LOCK:
                found = [t for t, d in DEVICES.items() if d["id"] == int(match.group(1))]
                for revoked in found:
                    REVOKED.add(revoked)
                    del DEVICES[revoked]
            return (200, devices()) if found else (404, {"error": "Device not found"})
        if path == "/api/invites" and method == "POST":
            code = "".join(secrets.choice(sorted(CODE_CHARACTERS)) for _ in range(16))
            return 200, {"code": "-".join(code[i:i + 4] for i in range(0, 16, 4)),
                         "expiresAt": iso(now + datetime.timedelta(hours=24))}
    return None


def announce_handovers():
    """Announces the handovers moving on as time goes by, as a handler's calls would."""
    def state():
        now = datetime.datetime.now(datetime.timezone.utc)
        return [(view["state"], len(view["progress"]))
                for view in (handover_view(handover, now) for handover in HANDOVERS)]

    last = state()
    while True:
        time.sleep(0.5)
        current = state()
        if current != last:
            last = current
            publish("handovers")


class DemoAPI(BaseHTTPRequestHandler):
    def signed_in(self):
        """The request's token, None without one where that's allowed, or False after
        answering 401."""
        header = self.headers.get("Authorization") or ""
        token = header[len("Bearer "):] if header.startswith("Bearer ") else None
        if token is not None and TOKEN.fullmatch(token) and token not in REVOKED:
            return token
        if token is None and header == "" and not SIGN_IN_REQUIRED:
            return None
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Bearer realm="achtung"')
        data = json.dumps({"error": "Sign in to use this server" if not header
                           else "This device is signed out: sign in again"}).encode()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        return False

    def handle_account(self, method, body=None):
        """Answers the sign-in routes and checks the token for the rest of the API; True
        when the request was answered."""
        path = urlparse(self.path).path
        now = datetime.datetime.now(datetime.timezone.utc)
        if path == "/api/enrol" and method == "POST":
            self.reply(*enrol(body or {}, now))
            return True
        if not path.startswith("/api/"):
            return False
        token = self.signed_in()
        if token is False:
            return True
        answer = account(path, method, token, body or {}, now)
        if answer is not None:
            self.reply(*answer)
            return True
        return False

    def do_GET(self):  # noqa: N802 (http.server's naming)
        url = urlparse(self.path)
        if self.handle_account("GET"):
            return
        if url.path == "/api/events":
            self.stream_changes()
            return
        self.reply(*get(url.path, parse_qs(url.query), datetime.datetime.now(datetime.timezone.utc)))

    def stream_changes(self):
        """The change stream, open until the client goes. Each request has its own thread,
        so an open stream holds up nothing else."""
        changes = queue.Queue()
        with STREAMS_LOCK:
            STREAMS.append(changes)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(b"retry: 5000\nevent: ready\ndata: {}\n\n")
            while True:
                try:
                    kind = changes.get(timeout=KEEPALIVE_SECONDS)
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                    continue
                self.wfile.write(f"event: changed\ndata: {json.dumps({'kind': kind})}\n\n".encode())
        except (BrokenPipeError, ConnectionResetError):
            pass  # the client went
        finally:
            with STREAMS_LOCK:
                STREAMS.remove(changes)

    def do_POST(self):  # noqa: N802
        url = urlparse(self.path)
        match = re.fullmatch(r"/api/occurrences/(\d+)/silence", url.path)
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if self.handle_account("POST", body):
            return
        now = datetime.datetime.now(datetime.timezone.utc)
        if url.path == "/demo/fire":
            count = int(parse_qs(url.query).get("count", ["1"])[0])
            self.reply(*fire(max(1, min(count, 20)), now), announce="occurrences")
        elif url.path == "/demo/resend":
            self.reply(*resend(now), announce="occurrences")
        elif url.path == "/demo/resolve":
            self.reply(*resolve(now), announce="occurrences")
        elif url.path == "/demo/flap":
            self.reply(*flap(now), announce="occurrences")
        elif url.path == "/demo/remind":
            self.reply(*remind_now(now), announce="occurrences")
        elif url.path == "/demo/handover-fail":
            self.reply(*fail_next_handover())
        elif url.path == "/demo/notifications-invalid":
            self.reply(*demo_notifications.toggle_invalid())
        elif url.path == "/api/notifications/check":
            self.reply(*demo_notifications.check(occurrences(now), now, parse_iso, body))
        elif url.path == "/api/notifications/preview":
            found = detail(int(body.get("occurrenceId", 0)), now)
            self.reply(*demo_notifications.preview(found, body))
        elif tested := re.fullmatch(r"/api/notifications/destinations/([^/]+)/test", url.path):
            self.reply(*demo_notifications.test_card(tested.group(1)))
        elif created := re.fullmatch(r"/api/occurrences/(\d+)/handovers", url.path):
            self.reply(*hand_over(int(created.group(1)), body, now), announce="handovers")
        elif cancelled := re.fullmatch(r"/api/handovers/(\d+)/cancel", url.path):
            self.reply(*cancel_handover(int(cancelled.group(1)), now), announce="handovers")
        elif bulk := re.fullmatch(r"/api/alertmanagers/([^/]+)/silences", url.path):
            self.reply(*silence_alerts(bulk.group(1), body, now), announce="silences")
        elif match:
            self.reply(*silence(int(match.group(1)), body, now), announce="silences")
        else:
            self.reply(404, {"error": "Not found"})

    def do_DELETE(self):  # noqa: N802
        path = urlparse(self.path).path
        match = re.fullmatch(r"/api/occurrences/(\d+)/silence", path)
        reminder = re.fullmatch(r"/api/occurrences/(\d+)/reminder", path)
        if self.handle_account("DELETE"):
            return
        now = datetime.datetime.now(datetime.timezone.utc)
        if reminder:
            self.reply(*cancel_reminder(int(reminder.group(1)), now), announce="occurrences")
        elif match:
            self.reply(*unsilence(int(match.group(1)), now), announce="silences")
        else:
            self.reply(404, {"error": "Not found"})

    def do_PUT(self):  # noqa: N802
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        path = urlparse(self.path).path
        reminder = re.fullmatch(r"/api/occurrences/(\d+)/reminder", path)
        if self.handle_account("PUT", body):
            return
        if path == "/api/settings/ignored-alerts":
            self.reply(*set_ignored(body), announce="settings")
        elif path == "/api/notifications/config":
            now = datetime.datetime.now(datetime.timezone.utc)
            self.reply(*demo_notifications.save(body, now))
        elif reminder:
            now = datetime.datetime.now(datetime.timezone.utc)
            self.reply(*set_reminder(int(reminder.group(1)), body, now), announce="occurrences")
        else:
            self.reply(404, {"error": "Not found"})

    def reply(self, status, payload, announce=None):
        """Answers, then announces `announce` on the change stream if the request did
        something. Like the server, a silence that failed is announced too: Alertmanager may
        have taken part of it."""
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        if announce and status != 404 and (status < 400 or announce == "silences"):
            publish(announce)

    def log_message(self, *args):
        pass  # quiet: the demo's terminal shows only what demo.sh prints


demo_notifications.seed_history(datetime.datetime.now(datetime.timezone.utc))
threading.Thread(target=announce_occurrences, daemon=True).start()
threading.Thread(target=announce_handovers, daemon=True).start()
ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 8790), DemoAPI).serve_forever()
