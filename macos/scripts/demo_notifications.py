"""Notification routing for demo-server.py (ADR 0031): a made-up routing, three made-up
Teams destinations in different health, and the routing check replayed over the demo's
own alerts, as the server's GET /api/notifications/config, GET /api/notifications/
destinations and POST /api/notifications/check answer. No destination has a URL: the
server never sends one either.

  curl -X POST http://127.0.0.1:8790/demo/notifications-invalid   # toggle an invalid file
"""

import datetime
import re

WEEK = datetime.timedelta(days=7)
LATEST = 5

FORMATS = [
    {
        "id": "short",
        "title": "{{labels.alertname}} in {{labels.namespace}}",
        "subject": ["instance", "channel"],
        "summary": None,
        "text": "{{annotations.summary}}",
        "facts": [{"name": "Team", "value": "{{labels.team}}"}],
        "links": ["runbook", "dashboard"],
        "labels": False,
    },
]

DESTINATIONS = [
    {"id": "payments-oncall", "kind": "teams-webhook"},
    {"id": "platform-alerts", "kind": "teams-webhook"},
    {"id": "ci-builds", "kind": "teams-webhook"},
]


def condition(label, operator, *values):
    return {"label": label, "operator": operator, "values": list(values)}


def route(destination, name=None, enabled=True, format_id="default", severity=None,
          instance=None, channel=None, match=(), resolved=True, resent=False):
    return {
        "name": name, "enabled": enabled, "destination": destination, "format": format_id,
        "severity": severity, "instance": instance, "channel": channel, "match": list(match),
        "resolved": resolved, "resent": resent,
    }


ROUTES = [
    route("payments-oncall", "Payments on call", format_id="short",
          severity=["critical", "warning"], instance=["eu-prod", "us-prod"],
          channel=["payments", "checkout"]),
    route("payments-oncall", "Database replication", channel=["databases"],
          match=[condition("alertname", "regex", "Postgres.*")]),
    route("platform-alerts", "Platform criticals", severity=["critical"],
          match=[condition("namespace", "notIn", "ci")], resent=True),
    route("platform-alerts", channel=["platform"],
          match=[condition("namespace", "in", "ingress", "monitoring")], resolved=False),
    route("platform-alerts", "Every other critical", severity=["critical"]),
    route("ci-builds", "CI noise", enabled=False, channel=["ci"],
          match=[condition("team", "present")]),
]

INVALID = {"on": False}
INVALID_ERROR = (
    "routes[2].severity: Invalid option: expected one of \"critical\"|\"warning\"|\"info\""
    "|\"unknown\"")


def toggle_invalid():
    INVALID["on"] = not INVALID["on"]
    return 200, {"invalid": INVALID["on"]}


def config():
    return {
        "source": "file",
        "error": INVALID_ERROR if INVALID["on"] else None,
        "routes": ROUTES,
        "formats": FORMATS,
        "destinations": DESTINATIONS,
        "editing": {"editable": True, "version": "1", "reason": None},
    }


def destinations(now):
    def ago(minutes):
        return stamp(now - datetime.timedelta(minutes=minutes))

    def health(destination, last, sent, failed, pending, held_until):
        return {**destination, "last": last, "sent": sent, "failed": failed, "skipped": 0,
                "pending": pending, "retrying": 0, "retryOutcome": None,
                "heldUntil": held_until}

    return 200, {"destinations": [
        health(DESTINATIONS[0], {"at": ago(4), "status": "sent", "outcome": "HTTP 202"},
               14, 0, 0, None),
        health(DESTINATIONS[1], {"at": ago(1), "status": "sent", "outcome": "HTTP 202"},
               41, 0, 3, ago(-3)),
        health(DESTINATIONS[2], {"at": ago(95), "status": "failed", "outcome": "HTTP 404"},
               0, 2, 0, None),
    ]}


def matches(rule, occurrence):
    """The server's routeMatches: every filter that is set must hold."""
    if not rule["enabled"]:
        return False
    for field, key in (("severity", "severity"), ("instance", "instance"),
                       ("channel", "channel")):
        if rule[field] is not None and occurrence[key] not in rule[field]:
            return False
    labels = occurrence["labels"]
    return all(holds(c, labels.get(c["label"]) or None) for c in rule["match"])


def holds(cond, value):
    operator, values = cond["operator"], cond["values"]
    if operator == "in":
        return value in values
    if operator == "notIn":
        return value not in values
    if operator == "regex":
        return value is not None and re.fullmatch(values[0], value) is not None
    if operator == "present":
        return value is not None
    return value is None


def stamp(time):
    return time.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def check(occurrences, now, parse_iso):
    """What the routes would have posted for each occurrence's first firing in the last
    7 days: per destination, the first route that matches it."""
    since = now - WEEK
    fired = sorted(
        (o for o in occurrences if since <= parse_iso(o["firstReceivedAt"]) <= now),
        key=lambda o: o["firstReceivedAt"], reverse=True)
    activity = [{"sends": 0, "shadowed": 0, "latest": []} for _ in ROUTES]
    sends = {d["id"]: 0 for d in DESTINATIONS}
    for occurrence in fired:
        taken = set()
        for index, rule in enumerate(ROUTES):
            if not matches(rule, occurrence):
                continue
            if rule["destination"] in taken:
                activity[index]["shadowed"] += 1
                continue
            taken.add(rule["destination"])
            sends[rule["destination"]] += 1
            activity[index]["sends"] += 1
            if len(activity[index]["latest"]) < LATEST:
                activity[index]["latest"].append({
                    "occurrenceId": occurrence["id"], "title": occurrence["title"],
                    "severity": occurrence["severity"], "instance": occurrence["instance"],
                    "channel": occurrence["channel"], "at": occurrence["firstReceivedAt"],
                })
    return 200, {
        "since": stamp(since), "until": stamp(now), "firings": len(fired), "truncated": False,
        "routes": activity,
        "destinations": [{"id": key, "sends": value} for key, value in sends.items()],
    }
