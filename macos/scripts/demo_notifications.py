"""Notification routing for demo-server.py (ADR 0031): a made-up routing, three made-up
Teams destinations in different health, and the routing check replayed over the demo's
own alerts, as the server's GET /api/notifications/config, GET /api/notifications/
destinations and POST /api/notifications/check answer. Saving (PUT /api/notifications/
config), the history, label suggestions, a card's preview and a test card work too, in
memory. No destination has a URL: the server never sends one either.

The demo has no YAML parser: the YAML it shows is remembered, so a restore or an unchanged
file round-trips, and the YAML tab also takes JSON.

  curl -X POST http://127.0.0.1:8790/demo/notifications-invalid   # toggle an invalid file
"""

import datetime
import json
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

# The routing in use, its version, and every version with its file.
STATE = {"routes": ROUTES, "version": 2}
SEEN = {}  # file text -> routes, for the YAML this demo wrote
VERSIONS = []

INVALID = {"on": False}
INVALID_ERROR = (
    "routes[2].severity: Invalid option: expected one of \"critical\"|\"warning\"|\"info\""
    "|\"unknown\"")


def toggle_invalid():
    INVALID["on"] = not INVALID["on"]
    return 200, {"invalid": INVALID["on"]}


def scalar(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    text = str(value)
    plain = re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_ .*/-]*", text) and text not in ("null", "true", "false")
    return text if plain else json.dumps(text)


def emit(value, indent=0):
    """A small YAML writer for the demo's routing: maps, lists and scalars."""
    pad = " " * indent
    lines = []
    if isinstance(value, dict):
        for key, item in value.items():
            if isinstance(item, (dict, list)) and item:
                lines.append(f"{pad}{key}:")
                lines += emit(item, indent + 2)
            else:
                lines.append(f"{pad}{key}: {scalar(item) if item != [] else '[]'}")
    else:
        for item in value:
            nested = emit(item, indent + 2) if isinstance(item, (dict, list)) else [scalar(item)]
            first = nested[0].strip() if isinstance(item, (dict, list)) else nested[0]
            lines.append(f"{pad}- {first}")
            lines += nested[1:]
    return lines


def file_route(rule):
    """A route as the server writes it: defaults and empty fields left out."""
    out = {key: rule[key] for key in ("name", "destination") if rule[key] is not None}
    if not rule["enabled"]:
        out["enabled"] = False
    if rule["format"] != "default":
        out["format"] = rule["format"]
    for key in ("severity", "instance", "channel"):
        if rule[key] is not None:
            out[key] = rule[key][0] if len(rule[key]) == 1 else rule[key]
    if rule["match"]:
        out["match"] = {c["label"]: file_matcher(c) for c in rule["match"]}
    if not rule["resolved"]:
        out["resolved"] = False
    if rule["resent"]:
        out["resent"] = True
    return out


def file_matcher(cond):
    operator, values = cond["operator"], cond["values"]
    if operator == "in":
        return values[0] if len(values) == 1 else values
    if operator == "notIn":
        return {"not": values[0] if len(values) == 1 else values}
    if operator == "regex":
        return {"regex": values[0]}
    return {"present": operator == "present"}


def yaml_of(routes):
    formats = {f["id"]: {k: v for k, v in f.items() if k != "id" and v is not None}
               for f in FORMATS}
    text = "\n".join(emit({"formats": formats, "routes": [file_route(r) for r in routes]}))
    text += "\n"
    SEEN[text] = routes
    return text


def config():
    return {
        "source": "file",
        "yaml": yaml_of(STATE["routes"]),
        "error": INVALID_ERROR if INVALID["on"] else None,
        "routes": STATE["routes"],
        "formats": FORMATS,
        "destinations": DESTINATIONS,
        "editing": {"editable": True, "version": str(STATE["version"]), "reason": None},
    }


def normal(rule):
    """A route from the app, whose missing fields mean their defaults, as the server reads
    them."""
    return route(rule["destination"], rule.get("name"), rule.get("enabled", True),
                 rule.get("format") or "default", rule.get("severity"), rule.get("instance"),
                 rule.get("channel"), [{**c, "values": c.get("values") or []}
                                       for c in rule.get("match") or []],
                 rule.get("resolved", True), rule.get("resent", False))


def routes_in(body):
    """The draft's routes, or why the demo can't read it."""
    if body.get("routing") is not None:
        return [normal(r) for r in body["routing"]["routes"]], None
    text = body.get("yaml") or ""
    if text in SEEN:
        return SEEN[text], None
    try:
        return [normal(r) for r in json.loads(text)["routes"]], None
    except (ValueError, KeyError, TypeError):
        return None, "The demo server reads only YAML it wrote itself, or JSON."


def save(body, now):
    if body.get("baseVersion") != str(STATE["version"]):
        return 409, {"error": "Someone saved the routing since you opened it. "
                              "Reload it and make your change again."}
    routes, problem = routes_in(body)
    if problem:
        return 422, {"error": problem}
    unknown = [r["destination"] for r in routes
               if r["destination"] not in {d["id"] for d in DESTINATIONS}]
    if unknown:
        return 422, {"error": f"routes: unknown destination {unknown[0]}"}
    STATE["routes"] = routes
    STATE["version"] += 1
    VERSIONS.insert(0, {"id": len(VERSIONS) + 1, "savedAt": stamp(now), "origin": "app",
                        "savedBy": "Alex Example", "yaml": yaml_of(routes)})
    return 200, {"version": str(STATE["version"])}


def seed_history(now):
    """Two versions before the demo starts: the file as first seen, then a save."""
    older = [r for r in ROUTES if r["name"] != "Every other critical"]
    VERSIONS.extend([
        {"id": 2, "savedAt": stamp(now - datetime.timedelta(hours=20)), "origin": "app",
         "savedBy": "Grace Example", "yaml": yaml_of(ROUTES)},
        {"id": 1, "savedAt": stamp(now - datetime.timedelta(days=3)), "origin": "outside",
         "savedBy": None, "yaml": yaml_of(older)},
    ])


def versions():
    return 200, {"versions": [{k: v for k, v in version.items() if k != "yaml"}
                              for version in VERSIONS]}


def version(number):
    found = next((v for v in VERSIONS if v["id"] == number), None)
    return (200, found) if found else (404, {"error": "No such version"})


def labels(occurrences):
    counts = {}
    for occurrence in occurrences:
        for name, value in occurrence["labels"].items():
            counts.setdefault(name, {}).setdefault(value, 0)
            counts[name][value] += 1
    return 200, {"labels": [
        {"name": name, "values": [{"value": v, "count": c} for v, c in
                                  sorted(values.items(), key=lambda item: -item[1])[:20]]}
        for name, values in sorted(counts.items())]}


def fill(template, occurrence):
    """{{labels.x}}, {{annotations.x}} and {{alert.x}}, with `a | b` fallbacks."""
    def one(match):
        for choice in match.group(1).split("|"):
            kind, _, key = choice.strip().partition(".")
            value = {"labels": occurrence["labels"], "annotations": occurrence["annotations"],
                     "alert": occurrence}.get(kind, {}).get(key)
            if value:
                return str(value)
        return ""
    return re.sub(r"\{\{([^}]*)\}\}", one, template).strip()


def preview(found, body):
    if found is None:
        return 404, {"error": "No such occurrence"}
    occurrence = found["occurrence"]
    formats = {f["id"]: f for f in (body.get("formats") or FORMATS)}
    if body["format"] != "default" and body["format"] not in formats:
        return 422, {"error": f"No format {body['format']}"}
    shape = formats.get(body["format"], {})
    title = fill(shape.get("title") or "", occurrence) or occurrence["title"]
    labels_ = occurrence["labels"]
    return 200, {
        "state": "resolved" if body.get("resolved") else "firing",
        "severity": occurrence["severity"], "title": title,
        "subject": " · ".join(v for v in (labels_.get("namespace"), labels_.get("pod")) if v),
        "summary": occurrence["summary"],
        "text": fill(shape["text"], occurrence) if shape.get("text") else None,
        "startsAt": occurrence["startsAt"], "endsAt": None, "eventAt": occurrence["startsAt"],
        "firedInDay": 1, "where": f"{occurrence['instance']} / {occurrence['channel']}",
        "facts": [{"name": f["name"], "value": fill(f["value"], occurrence)}
                  for f in (shape.get("facts") or [])],
        "links": [{"title": link["kind"].capitalize(), "url": link["url"]}
                  for link in occurrence["links"]],
        "labels": [] if shape.get("labels") is False else
        [{"name": k, "value": v} for k, v in sorted(labels_.items())],
    }


def test_card(destination):
    if destination not in {d["id"] for d in DESTINATIONS}:
        return 404, {"error": "No such destination"}
    if destination == "ci-builds":
        return 502, {"error": "The card didn't go out: HTTP 404"}
    return 200, {"outcome": "HTTP 202"}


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


def check(occurrences, now, parse_iso, body=None):
    """What the routes would have posted for each occurrence's first firing in the last
    7 days: per destination, the first route that matches it. The draft's routes when the
    body has one."""
    body = body or {}
    routes = STATE["routes"]
    draft = body.get("routing") is not None or body.get("yaml") is not None
    if draft:
        routes, problem = routes_in(body)
        if problem:
            return 422, {"error": problem}
    since = now - WEEK
    fired = sorted(
        (o for o in occurrences if since <= parse_iso(o["firstReceivedAt"]) <= now),
        key=lambda o: o["firstReceivedAt"], reverse=True)
    activity = [{"sends": 0, "shadowed": 0, "latest": []} for _ in routes]
    sends = {d["id"]: 0 for d in DESTINATIONS}
    for occurrence in fired:
        taken = set()
        for index, rule in enumerate(routes):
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
        "yaml": yaml_of(routes) if draft else None,
        "routes": activity,
        "destinations": [{"id": key, "sends": value} for key, value in sends.items()],
    }
