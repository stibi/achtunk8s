# Achtung

**A self-hosted alert inbox for Prometheus Alertmanager, with a native macOS app.** It
replaces alerts in Microsoft Teams or Slack channels with a tool built for alerts: one
entry per alert with its history, unread state, search, macOS notifications, and
Alertmanager silences one click away. The server runs as a single container on
Kubernetes, next to your Alertmanagers.

![The macOS app in demo mode: Home with each Alertmanager's health, silencing two alerts from a tile, searching across channels by label, an alert's details and Copy for Agent, the Unread only switch and Mark All as Read, then a new critical alert arriving in Live with its macOS notification](docs/media/achtung-demo.gif)

A 43-second tour of the macOS app in demo mode, with made-up alerts (`make demo`).
[Full-quality video (MP4)](docs/media/achtung-demo.mp4).

> **Status:** early development, used daily by its author. Alertmanager is the only
> source so far. The server and the macOS app work end to end: ingest, Home, search,
> silences, notifications, and live updates over Server-Sent Events.

## Why: chat channels are bad at alerts

Sending Alertmanager to a Microsoft Teams (or Slack) channel is the default setup, and
it fails at the job:

- **You can't tell what's new.** Every repeat is another card. Firing and resolved look
  almost the same, and the cards are hard to scan.
- **Delivery breaks when it matters.** Teams throttles incoming webhooks, so alerts
  arrive late or not at all, often during the busiest incidents.
- **Setup is fragile.** Connectors and workflows are fiddly to configure and break
  quietly.
- **Wrong model.** A chat message is fire and forget. An alert has an identity, labels
  and a lifecycle (firing, resolved, firing again), and you need to act on it.

Achtung keeps Alertmanager as the brain (routing, grouping, inhibition) and becomes the
inbox: it tracks each alert's state, shows what changed since you last looked, and lets
you silence it where it came from.

People who aren't in the app can still get news in a Teams channel: Achtung posts a few
good cards (one when an alert fires and one when it resolves, never one per repeat),
which stay well under Teams' throttling. The channel becomes a notice board, not the
inbox ([below](#teams-notifications)).

## Features

- **One entry per alert, with its history.** Repeats update it instead of piling up.
  Every firing is kept, so you see how often an alert came back.
- **New since you last looked.** Unread badges per channel, an "Unread only" view and
  Mark All as Read (⇧⌘K).
- **Remind Me.** An alert that can wait comes back as unread for you when you say: this
  evening, tomorrow morning, next week, or a date and time you pick.
- **The pod's CPU and memory beside the alert.** An alert about a pod shows graphs of its
  CPU and memory per container, with requests, limits and OOM kills, over the last 3 hours
  (or around a resolved alert), read from your Prometheus, Mimir, Thanos or VictoriaMetrics.
- **How full the disk is, and since when.** An alert about a node's filesystem or a PVC
  shows its used space against its size over the last day, and, when it fills steadily, an
  estimate of when it is full.
- **Who did it.** Everyone signs in, and an alert's history names who silenced it, ended
  its silence or set a reminder.
- **Resends resurface.** An alert still firing after an hour comes back as *resent*,
  marked apart from new ones.
- **Home:** every Alertmanager at a glance: open alerts by severity, silenced, inhibited,
  its Watchdog, the Grafana IRM heartbeat, and alerts that never reached the inbox.
- **Live:** every channel in one stream, one card per alert with its repeats folded in,
  what is firing on top, beside a 24-hour timeline. Resolved alerts step back and leave
  after 15 minutes, once you know about them.
- **Silences** for one alert, or many from a Home tile, created on the Alertmanager the
  alert came from. Change or end them later.
- **Search** across all channels by text, exact labels (`namespace=prod`), severity and
  instance.
- **Command palette** (⌘P): jump to a channel by typing a few letters of its name, or run
  a command, without leaving the keyboard.
- **Teams notifications** (proof of concept): one clear card per alert when it fires and
  when it resolves, routed by label, severity or channel, in a format you write in a
  minute. Edit the routes in the app's Notification Routing window, as sentences: see what
  each would have posted this week and its card before you save, review the diff, and
  restore any earlier version. Right-click an alert for **Send Alerts Like This to…**.
- **macOS notifications** for critical alerts, with Mark as Read and Silence on the
  banner. They keep coming from the menu bar with the window closed, and what fired
  while the app was closed notifies on the next launch.
- **Readable alerts:** summary and description as prose, links as buttons, every label
  a hover away from copying. **Copy for Agent** (⇧⌘C) puts the whole alert on the
  clipboard as Markdown for an AI agent.
- **Hand an alert over to a plugin:** a program of yours, a *handler*, can offer actions
  on alerts, e.g. "Investigate with Agent". The button hands the alert over; the alert
  then shows the handler's progress and, when it is done, what it found, for everyone.
  When you have something to add, the menu next to the button hands it over with a note
  of your own for the handler.
  Handlers are written against a small HTTP protocol
  ([`docs/handover-protocol.md`](docs/handover-protocol.md)), with an SDK for TypeScript
  ([`sdk/typescript`](sdk/typescript/README.md)). Two handlers are in this repository:
  [`handlers/llm-analysis`](handlers/llm-analysis/README.md) asks a language model, hosted
  or local, what an alert means, and [`handlers/herdr-agent`](handlers/herdr-agent/README.md)
  has a coding agent investigate it, and is released as an archive that installs as a
  systemd service. Neither has run against real alerts yet.
- **Keeps itself up to date:** the app checks for a new build once a day and installs
  it when you say so.
- **Keyboard shortcuts** for search, refresh, Mark All as Read, Copy for Agent, Remind
  Me and moving through Live; ⌥? lists them all.
- **Zero setup per channel:** point an Alertmanager receiver at a new URL and the
  channel exists.
- **Self-hosted, small and open source:** one container, one Postgres, sign-in with
  invite codes and no external service. MIT licensed.

## How it works

```
Alertmanager ──webhook──▶ server ──▶ PostgreSQL
     ▲                      │
     └── silences, alerts ──┤  REST API (OpenAPI)
Grafana IRM ◀── heartbeats ─┤
Prometheus  ◀── pod graphs ─┤  (or Mimir, Thanos, VictoriaMetrics)
                            ▼
          macOS app (change stream over SSE; polls as a fallback)
```

- **Server:** TypeScript on Node.js, Fastify, PostgreSQL
  ([ADR 0001](docs/adr/0001-tech-stack.md)). One container image with no build step,
  runs with a read-only root filesystem and applies its migrations on startup.
- **Ingest:** each Alertmanager receiver posts to
  `POST /ingest/alertmanager/{instance}/{channel}`. The *instance* is the sending system
  (one cluster's Alertmanager), the *channel* a stream of alerts under it (an app or a
  team). Both are created by their first notification
  ([ADR 0005](docs/adr/0005-ingest-channels-and-migrations.md),
  [ADR 0006](docs/adr/0006-channel-instances.md)). Each source is an adapter that maps
  its payload to one internal model, so more sources can follow.
- **Client API:** described in [`api/openapi.yaml`](api/openapi.yaml), generated from
  the server's schemas. The macOS app's API client is generated from the same file.
- **macOS app:** Swift 6, SwiftUI, latest macOS. Read state lives on your Mac, so the
  server keeps no per-user state.

[`docs/architecture.md`](docs/architecture.md) has the layers and the data flow in
detail, and [`docs/adr/`](docs/adr/) has the reasons behind each decision.

### Concepts

| Concept | Meaning |
|---|---|
| **Instance** | A system that sends alerts, e.g. one Kubernetes cluster's Alertmanager. |
| **Channel** | A stream of alerts within an instance, one webhook URL each. |
| **Alert** | Identified by its source, channel and key (for Alertmanager the `fingerprint`, a hash of its labels). |
| **Occurrence** | One firing of an alert, from start to resolve. A new firing is a new occurrence. |
| **Event** | What happened to an occurrence: fired, resolved, reopened, resent, or a reminder set, cancelled or come due. |
| **Read state** | What this Mac has seen. Stored locally, never on the server. |

## Alert identity and history

![An alert's detail in the macOS app: summary and description, runbook and dashboard links as buttons, labels one per row, and beside them the occurrence's events and the alert's earlier occurrences](docs/media/alert-detail.png)

Alertmanager repeats a firing alert every `repeat_interval` and retries failed
deliveries, so ingest is idempotent: a notification for an occurrence that already
fires updates it in place and counts as nothing new. An alert is recognized by
`(source, channel, fingerprint)`, and each firing (a new `startsAt`) becomes a new
occurrence of it. The detail lists the alert's other occurrences, newest first, so a
flapping alert shows as one. One transaction per notification, with rows locked in a
fixed order, keeps an Alertmanager HA pair delivering the same notification from
counting it twice. [ADR 0007](docs/adr/0007-alert-identity-and-history.md).

If Alertmanager drops an alert without sending the resolve (a silence, a restart), the
server notices: an occurrence still firing in the inbox but gone from its Alertmanager
for 5 minutes is resolved and marked *Gone from Alertmanager*
([ADR 0014](docs/adr/0014-resolve-vanished-occurrences.md)).

## Resends resurface alerts

![A channel in the macOS app with a resent alert: a circular arrow instead of the unread dot, and a "Resent" pill with the time in its header](docs/media/resent.png)

A chat channel shows every repeat; a plain inbox would show none, and a long-firing
alert would sink out of sight. The middle ground: once an hour without other events, a
repeat records a `resent` event. The alert becomes unread again, with a circular arrow
instead of the dot, and can notify again.
[ADR 0009](docs/adr/0009-resends-resurface-alerts.md).

## Remind me later

![An alert in the macOS app with the Remind Me popover open under its button: Tomorrow Morning and Next Week with the time each means, and a date and time to pick; the alert's history lists its resends and the reminders that were set and came due](docs/media/remind-me.png)

Some alerts can wait, but shouldn't be forgotten. **Remind Me** (⇧⌘R in an alert's
details, or a row's context menu) takes a time: later today, this evening, tomorrow
morning, next week, or a date and time you pick. The alert is marked read and leaves the
unread list. At that time the server makes it unread again for you, first in your lists,
with a *Reminder* mark and a notification, whether it still fires or has resolved, and
also when your Mac was asleep in between. Setting, cancelling and coming due are in the
alert's history.

![An alert after its reminder came due: unread again, a "Reminder" pill with the time in its header, and "Reminder set" and "Reminder" in its history](docs/media/reminded.png)

A reminder is yours: it resurfaces the alert and notifies on your devices only. Others see
in the alert's history that you set one, and when it came due
([ADR 0025](docs/adr/0025-remind-me.md), [ADR 0028](docs/adr/0028-users-and-sign-in.md)).

## Who did it, and signing in

![An alert's history in the macOS app: fired, resent, then "Silenced" until a time, "By Alex Example"](docs/media/who-did-it.png)

Everyone signs in, so the inbox knows who did what. An alert's history says who silenced
it, ended its silence, or set a reminder; the Alertmanager silence names the person too.
What a notification did (fired, resolved, resent) stays the source's.

![The sign-in screen: the server's address, an invite code and your name](docs/media/sign-in.png)

The identity lives on the server, not on the Mac, so other clients can sign in the same
way later. A device joins with a one-time invite code: the first comes from the server's
command line, and after that anyone signed in makes one in Settings › Account, for a
colleague or for another device of their own. The server gives the device a token and
keeps only its hash. Your macOS account's name only prefills your display name.

![Settings › Account: your name, this Mac, your other devices with Revoke, invite codes, and Sign Out](docs/media/account.png)

Settings › Account lists your devices, signs one out (a lost Mac, say), and makes invite
codes. Single sign-on through OIDC comes later, as a second way to the same accounts
([ADR 0028](docs/adr/0028-users-and-sign-in.md)).

## Unread, Live and the timeline

![Live in the macOS app: one-line alert cards from every channel, the firing ones newest change first, one of them, an alert that fired five times since yesterday, open with its earlier occurrences and all its details, beside a 24-hour timeline with a marker where each alert fired and resolved, coloured by severity](docs/media/live.png)

The sidebar groups channels under their instance, with unread and unread-critical
badges. Channels and Live show only unread alerts by default, until you switch
"Unread only" off for that list. Mark All as Read (⇧⌘K) clears a list without moving any
baseline, so a later change stays unread. Live puts every channel in one stream next to a
timeline of the last 24 hours. It has one card per alert (same labels, same channel):
when an alert fires again, its card moves back to the top instead of a new card being added,
and a flapping alert shows how often, e.g. "5× since 08:12". The card shows the latest
occurrence; opened, it lists the earlier ones with when each fired and resolved and how
long it lasted. The count covers what Live has loaded (usually the last 24 hours); when
that may not be all of them, it leaves out the "since". The timeline keeps a marker for
every fire and resolve; clicking an earlier one opens its alert's card with that
occurrence highlighted. Cards are one line each until you open one; opening it marks it
read, every occurrence in it, and closes the one before, so clicking (or ↓ and Return)
down the stream clears it. A card is unread while any of its occurrences is; with
"Unread only" on, it still lists all of them, the unread ones marked. Silencing the open card closes it too. Esc, or choosing Live again in the
sidebar, closes the open card and goes back to the newest.

![Live with two critical alerts firing on top, in full colour, and below a "Resolved" line two grey cards with a checkmark: one that fired four times in an hour and one that resolved just now](docs/media/live-resolved.png)

What is firing comes first. Resolved alerts go below it, greyed, with how long ago they
resolved and how long they lasted, and leave Live 15 minutes after resolving. Two kinds
stay until you have seen them, and 15 minutes more: an alert that fired and resolved while
you weren't looking, and one that keeps coming back (three times or more in 24 hours).
Leaving Live marks nothing read: the alert stays unread in its channel, and in the badges.
It comes back when it fires again, when you click it on the timeline, or with "Unread
only" off, which shows everything. Settings › General has the choice: keep resolved alerts,
hide them after 15 minutes, or hide the ones you saw fire at once.

When Live is all caught up, the app's rat takes a coffee break:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="macos/Icon/coffee-break/coffee-break-dark-small.gif">
  <img src="macos/Icon/coffee-break/coffee-break-light-small.gif" alt="Pixel-art animation shown when Live is all caught up: a rat at a table sipping coffee, an unused fire extinguisher in the corner">
</picture>

## Home: every Alertmanager's health

![Home in the macOS app: a tile per Alertmanager with its open alerts by severity, silenced and inhibited counts, Watchdog and IRM hearts and a delivery warning, then silences ending soon, the noisiest alerts and the longest firing ones](docs/media/home.png)

Home answers "is my alerting healthy?" rather than "what fired?". Each configured
Alertmanager is a tile, with numbers read from the Alertmanager's own API (at most every
30 seconds, cached on the server):

- open alerts by severity, and what is silenced or inhibited;
- a heart for its `Watchdog` alert;
- a second heart for **Grafana IRM**: whether IRM actually receives the heartbeat this
  Alertmanager sends it, from IRM's `OnCallHeartBeatMissing` alert groups
  ([ADR 0012](docs/adr/0012-irm-heartbeat.md));
- **delivery problems**: alerts Alertmanager should have sent but the inbox doesn't have,
  and alerts the inbox still shows as firing that Alertmanager has dropped.

Below the tiles: silences ending soon, the noisiest alerts of the last day and the
longest firing ones. Alerts that fire forever by design (`Watchdog`, `InfoInhibitor`,
`grafana-irm-heartbeat` by default) are left out of Home through a shared list of ignored
alert names, editable in Settings ([ADR 0010](docs/adr/0010-home-view.md),
[ADR 0011](docs/adr/0011-ignored-alert-names.md)).

## Silences through the server

![Silencing an alert in the macOS app: the silence button's menu with 1h, 4h, 1d and 1w, then the alert's header showing "Silenced until" and the menu to change or end it](docs/media/silence.gif)

Alertmanager stays the source of truth: the inbox stores no silences. Silencing an alert
creates a silence on the Alertmanager it came from, with an exact matcher for each of
its labels, for 1 hour to 1 week. Every alert shows whether it is silenced and until
when, including by silences made in Alertmanager itself. The alert's own silence can be
changed or ended from the app; broader ones stay Alertmanager's. A silence mutes the
alert for every receiver of that Alertmanager, not only in the inbox
([ADR 0008](docs/adr/0008-silences-through-the-server.md),
[ADR 0015](docs/adr/0015-change-and-end-silences.md)).

![An Alertmanager's detail opened from its Home tile: alerts grouped by severity with checkboxes, and "Silence 2 Selected…" asking for confirmation](docs/media/home-silence.gif)

From a Home tile you can silence several alerts at once, each with its own exact
silence, including alerts Alertmanager has but the inbox never received
([ADR 0016](docs/adr/0016-silence-alertmanager-alerts-in-bulk.md)).

## Search

![Searching in the macOS app: typing a query, a label filter turning into a token, and results from several channels with each row's channel](docs/media/search.gif)

⌘F searches every channel and instance on the server: free text in an alert's name,
summary or labels, exact label filters (`namespace=prod`), `severity:critical` and
`instance:<name>`. Filters become tokens as you type. Results stay live like any list,
and a label's context menu in an alert's details searches for it
([ADR 0017](docs/adr/0017-search-occurrences.md)).

## Keyboard shortcuts

![The keyboard shortcuts help over the macOS app's window: shortcuts grouped under Navigation, Command Palette, Search, Alerts and App](docs/media/shortcuts.png)

⌥? (Option and the key that types `?` on your keyboard layout) shows every keyboard
shortcut over the window, as does Help › Keyboard Shortcuts. Esc, the close button, a
click beside the panel or ⌥? again closes it. While it is open, nothing behind it reacts,
and the focus is where you left it when it closes.

## Command palette

![The command palette over the macOS app: "plat" typed, the platform channels of two instances listed with the matched letters in bold and their unread counts](docs/media/command-palette.png)

⌘P opens a palette over the window. Type a few letters of a channel's name and press
Return to switch to it: the match is fuzzy (`plat` or `pf` finds `platform`), ignores
case and diacritics, and shows each channel's instance and unread count, so a second word
picks the instance (`plat us`). The same list has Home, Live and each Alertmanager's
detail, and commands with their shortcuts: Refresh, Mark All as Read, Copy for Agent,
Silence and Remind Me for the open alert, Search Alerts, Keyboard Shortcuts, Check for
Updates and Settings. ↑ and ↓ (or ⌃P and ⌃N) move,
Return runs, Esc closes.

## Notifications that survive restarts

![A macOS notification for a new critical alert, its Options menu with Mark as Read and Silence 1h, 4h, 1d and 1w, then the alert opening in the app](docs/media/notification.gif)

New, reopened and resent critical alerts (warning too, if you choose), and any alert whose
reminder came due, post a macOS
notification with Mark as Read and Silence on it. More than three at once become one
summary. Closing the window leaves the app in the menu bar with a count of unread
critical alerts, and it stays connected to the server
([ADR 0013](docs/adr/0013-macos-notifications-and-background-polling.md)).

A new alert notifies within a second or two: the app keeps the server's change stream
open, `GET /api/events`, a Server-Sent Events stream that says *what kind* of thing
changed (alerts, silences, settings), and re-reads that part at once. The stream carries
no data, so a client that misses an event loses nothing. While the stream is down, the
app polls every 30 seconds as before, and every 2 minutes while it's up, for what the
stream doesn't announce, such as silences set in Alertmanager itself
([ADR 0019](docs/adr/0019-change-stream.md)). Behind a reverse proxy, give
`/api/events` no request timeout: a proxy that cuts it still works, but the app
reconnects and re-reads everything each time.

![The menu bar item: a bell with the unread critical count, the newest critical alerts, Mark Critical Alerts as Read and Pause Notifications](docs/media/menu-bar.png)

The notification state is saved per server, so what fired while the app was closed
(an update, a crash, a reboot) notifies on the next launch, once. After more than a day
away, the app starts fresh instead of flooding you. The alert already open on screen
gets no banner ([ADR 0018](docs/adr/0018-notifications-survive-restarts.md)).
Notifications need the Mac awake and the app running: they are not a pager, and paging
stays with Alertmanager's own receivers.

## Updates

![The macOS app with an "Update Available" pill in its toolbar and the popover under it: the new build, the installed one, when it was published, its size, a link to what changed, and Skip, Later and Install and Relaunch](docs/media/update.png)

Every change to the app on `main` that passes its checks is built and published, and
installed copies find it within a day, or at once with **Check for Updates…** in the
Achtung menu. A pill in the toolbar says a new build is there; Install and Relaunch is
the only question, and nothing installs by itself. Each build and the feed that lists
them are signed with a key that only the release workflow holds, and the app refuses
anything else as *Update Rejected*. The updater is [Sparkle](https://sparkle-project.org)
([ADR 0021](docs/adr/0021-in-app-updates.md)).

## The alerted pod's CPU and memory

![An alert's details with the CPU and memory graphs of its pod side by side: CPU over the last 3 hours climbing to the limit, memory steady under it, the requests and limits as dashed lines, the time the alert fired marked on both](docs/media/pod-graphs.png)

When an alert names a pod (its `namespace` and `pod` labels, as the kubernetes-mixin
alerts do), its details show the pod's CPU and memory per container under the summary,
side by side when the pane is wide enough and one under the other when it isn't: the last
3 hours while it fires, and for a resolved one from 2½ hours before it started to half an
hour after it ended. The requests and limits are dashed lines (from kube-state-metrics),
the time the alert fired is marked, and where a pod's samples stop, after an OOM kill or an
eviction, the graphs say so. Hovering one shows the values at that time in both. While the
alert fires, both refresh every minute.

![A crash-looping pod's memory climbing to its 256 MiB limit three times, crossed where it was OOM-killed each time, under its CPU graph](docs/media/pod-memory-oom.png)

Memory is the working set, what the kubelet evicts on and what reaches the limit when the
kernel kills the container. A cross marks each OOM kill where the container's samples
stopped, when kube-state-metrics says the container restarted after one (a pod that is
replaced rather than restarted shows only where its samples end).

The server asks the instance's metrics backend (`METRICS`), never the app: it builds the
query from the alert's labels, so the API is no PromQL proxy, and it reuses an answer for
30 seconds, so many open apps cost one query. An instance without a backend shows no graph.
For a Mimir or Thanos that holds many clusters, `matchers` adds e.g. `{"cluster": "prod"}`
to every query, and `headers` sends e.g. `X-Scope-OrgID`. The server needs network access
to that API. [ADR 0026](docs/adr/0026-metrics-of-the-alerted-resource.md) (proposed).

## The alerted disk's space

![An alert about a node's filesystem filling up, with a graph of its used space over the last day climbing steadily toward its size, "85% used · 27.8 GiB free · Full in about 13 hours at this rate" under the title](docs/media/disk-space.png)

An alert about a disk shows how full it is over the last day (a resolved one from 20 hours
before it to 4 after): the used space as the filled area, the disk's size as a line, the
share used and what is free under the title, and in the hover. Disks fill over hours and
days, so a day shows the cleanup jobs and log rotations the alert sits in. Which disk is
read from the alert's labels, not its name, so your own rules get the graph too when they
keep the labels of the series they're about:

- **A node's filesystem** (node_exporter's `node_filesystem_size_bytes` and
  `_avail_bytes`): the alert needs `instance` (or `node`), `device` and `mountpoint`, as
  the node-mixin's `NodeFilesystemSpaceFillingUp` and `NodeFilesystemAlmostOutOfSpace`
  have. An alert aggregated to fewer labels names no one filesystem and gets no graph.
- **A PVC** (the kubelet's `kubelet_volume_stats_capacity_bytes` and `_available_bytes`):
  `namespace` and `persistentvolumeclaim`, as the kubernetes-mixin's
  `KubePersistentVolumeFillingUp` has. The kubelet reports a volume only while a pod
  mounts it.

Free means available to a normal process, which is what those alerts measure. While the
alert fires and the used space has risen steadily for the last 6 hours, the card says when
it would be full at that rate ("Full in about 13 hours at this rate"); after a cleanup, in a
sawtooth, or beyond a week it says nothing rather than guess. Alerts about inodes
(`…FilesFillingUp`, `…AlmostOutOfFiles`, `…InodesFillingUp`, or any name with "inode")
get no graph: a graph of bytes would mislead there.

## Teams notifications

> Proof of concept ([ADR 0030](docs/adr/0030-teams-notifications.md), proposed). No image
> of a card yet: paste one from `notify:preview` below into the Adaptive Cards Designer.

The server can post alerts to Microsoft Teams channels through **Workflows webhooks**.
The old Office 365 connector webhooks were retired in May 2026. How it differs from
Alertmanager's `msteamsv2_configs`:

- **One card per occurrence, not per group and repeat.** A repeat that isn't news posts
  nothing, and a resolve is posted only where its firing went.
- **A designed card.** Its colour follows the severity, and firing or resolved is
  unmistakable. The alert's name comes first, then the affected thing
  (`prod · payments · api-7c9d…`), its summary and description, and when it started in
  each reader's own time zone. A resolve says how long it fired, and "Fired 3× in 24 h"
  shows a flapping alert. Runbook, Dashboard and Source are buttons, and the labels are
  folded away behind a button.
- **Formats you write, not Go templates.** The server builds the card, so no format can
  break it, and values from alerts can't inject markdown or links.

Configure it with two variables. `NOTIFICATION_DESTINATIONS` holds the webhook URLs, which
let anyone post to the channel, so set it from a secret:

```json
{ "platform-team": { "kind": "teams-webhook", "url": "https://….environment.api.powerplatform.com/powerautomate/automations/direct/workflows/…" } }
```

`NOTIFICATIONS` holds the routes and formats. It isn't secret, so a ConfigMap is fine. Or
set `NOTIFICATIONS_FILE` to a file with the same document as YAML (JSON works too), such as
a mounted ConfigMap key: the server rereads it every 10 seconds and applies a change without
a restart. Mount the ConfigMap as a directory; a `subPath` mount never sees a change. Set
one or the other, not both.

```json
{
  "formats": {
    "payments": {
      "title": "{{annotations.summary | alert.title}}",
      "subject": ["{{labels.namespace}}", "{{labels.deployment | labels.pod}}"],
      "facts": [{ "name": "Team", "value": "{{labels.team}}" }],
      "links": ["runbook", "dashboard"]
    }
  },
  "routes": [
    { "destination": "platform-team", "severity": "critical",
      "match": { "alertname": { "not": ["Watchdog", "InfoInhibitor"] } } },
    { "destination": "payments-team", "format": "payments", "instance": "prod",
      "match": { "namespace": ["payments", "checkout"], "pod": { "regex": "api-.*" } },
      "resolved": true, "resent": false }
  ]
}
```

**Routes**
- **Matching.** Every route that matches an alert sends it, once per destination.
  - The first matching route for a destination picks its format and options.
  - `match` takes, per label, a value, a list of values, `{"not": …}`, `{"regex": …}` (the
    whole value) or `{"present": true|false}`.
  - `severity`, `instance` and `channel` match where the alert arrived in Achtung.
- **Options.**
  - `name`: what the route is for, shown in its place; a comment in the file doesn't
    survive the app saving it later.
  - `enabled: false`: keeps the route but never matches.
  - `resolved` (default true): also post the resolve.
  - `resent` (default false): also post Alertmanager's resend of an alert still firing
    after an hour.

**Formats**
- Every field is optional; a route without a format uses `default`.
- **Fields:** `title`, `subject` (parts joined with " · "), `summary`, `text`, `facts`,
  `links` (`runbook`, `dashboard`, `source`) and `labels` (the fold, true or false).
- **Default facts:** Reason and Container, from the labels of that name when they are set.
- **Label dumps** in a rule's text (`VALUE = …`, `LABELS = map[…]`) are left out: the card
  folds the labels away instead.
- **Placeholders:** `{{labels.x}}`, `{{annotations.x}}` and
  `{{alert.title|summary|severity|instance|channel}}`. `a | b` takes the first that is
  set.

**Validation.** An unknown destination, format or placeholder, or a bad regex, stops the
server at start with the reason. In `NOTIFICATIONS_FILE` it never stops the server: at start
the server runs without routes, after a change it keeps the last good ones, and either way
it logs "notification routes invalid" with the reason.

**In the app.** **Window › Notification Routing** (also in the bell menu) shows the routing
the server uses now, and edits it when the server runs with `NOTIFICATIONS_CONFIGMAP`
([ADR 0031](docs/adr/0031-notification-routing-in-the-app.md)):
- **Destinations** with a dot for their health: healthy, held back by Teams' `Retry-After`
  or the pacing, retrying a card after a failed attempt, failing, or quiet. The latest card and the last 24 hours' counts. Never
  the URL.
- **Routes** in order, each as a sentence ("Send alerts that arrived at eu-prod /
  payments, severity is critical, to payments-oncall as a short card"), with what it would
  have posted over the last 7 days: the count and the latest alerts, which open in the main
  window. A route an earlier one always beats says so.
- **Formats**, field by field, and which routes use them.
- **An invalid file** shows as a red banner with the reason, while the server keeps the
  last good routes.
- **Edit** (toolbar) works on a copy: each route stays a sentence, with fields and menus
  for its parts and label names and values suggested from recent alerts. Drag routes to
  reorder them, switch them off, add, duplicate or delete them. Under the route, what it
  would have posted this week as edited, and the card its latest alert would get.
  **Review & Save…** shows how each destination's weekly count changes and the file's
  diff before anything is saved; if someone saved in between, it says so instead of
  overwriting. **Edit as YAML…** edits the file itself, with the same review.
- **History** lists every version, who saved it and when; one opens as a diff against the
  routing in use, and **Restore…** saves it again after the same review.
- **Send Test Card…** on a destination posts a card marked as a test, with your name.
- **Send Alerts Like This to…**, in an alert's context menu in the main window (or ⌘P for
  the open alert), starts editing with a new route for alerts from its instance, channel
  and alertname, sending to the first destination: pick the destination, then review and
  save.

![An alert's context menu in the main window: Copy for Agent, Remind Me, Silence, and Send Alerts Like This to…](docs/media/send-alerts-like-this.png)

![Editing a route in the Notification Routing window: route 2 "Database replication" as a sentence with fields for the channel, the severities and a label condition, what it would have posted in the last 7 days, and the card its latest alert would get](docs/media/notification-routing-editor.png)

![Review & Save: payments-oncall's weekly cards going from 9 to 6, and the routing file's diff with the unchanged lines folded](docs/media/notification-routing-review.png)

![The Notification Routing window: destinations with a green, a yellow and a red health dot, the routes in order with their weekly counts, and the first route open as a sentence with the alerts it would have posted](docs/media/notification-routing.png)

**Delivery**
- **No lost cards.** Cards are queued in the database with the alert's event, so ingest
  never waits for Teams and a restart loses nothing.
- **Retries.** A 429 is retried after its `Retry-After`; a 5xx, a timeout or a network
  error is retried with backoff. A card not sent within 30 minutes gives up.
- **Pacing.** Each destination gets at most 20 cards per 5 minutes, below the 25 a flow
  posts as the Flow bot.
- **At least once.** After a crash mid-post, a card can rarely arrive twice.
- **Logs.** Failures are logged with the destination's name, never its URL ("notification
  attempt failed", "notification failed").

To see a card without posting it, paste the output of one of these into the
[Adaptive Cards Designer](https://adaptivecards.microsoft.com/designer) (host app
Microsoft Teams):

```bash
pnpm --dir server run notify:preview                          # the default card, firing
pnpm --dir server run notify:preview --resolved
pnpm --dir server run notify:preview --config notifications.yaml --format payments payload.json
```

**Try it on a real channel:**
1. In Teams, open the channel's **⋯** menu, then **Workflows**, and choose **Send webhook
   alerts to a channel**.
   - Name it, pick the team and channel, and create it.
   - Copy the URL it shows (`https://….environment.api.powerplatform.com/…`).
   - Who may trigger it: anyone with the URL, since Achtung sends no Entra token.
2. Put the URL in `NOTIFICATION_DESTINATIONS` under a name, from a secret.
3. Add a route for an alert that fires often, such as your Watchdog:

   ```json
   {"routes": [{"destination": "<name>", "match": {"alertname": "Watchdog"}}]}
   ```

4. Restart the server.
   - Within seconds of the next firing, a red or yellow card appears in the channel,
     posted by the Flow bot or by the flow's owner.
   - When the alert resolves, a green card appears.
   - A repeat posts nothing.
   - The log says "notification sent" with `HTTP 202`.
   - A 202 only means the flow accepted the card. If nothing shows up, the flow's run
     history in Power Automate says why.

## Roadmap

- **More graphs of the alerted resource** (planned): a node's, a deployment's pods, a
  disk's inodes, and a time span to choose. The pod's CPU and memory and a disk's space
  above are the first.
- **Dead man's switch** (in progress). A witness outside the cluster the inbox runs in,
  which alerts when expected heartbeats *stop*: silence otherwise looks like health. The
  witness is built ([`witness/`](witness/README.md), a Cloudflare Worker with a Durable
  Object per check): signed heartbeats, alerts and resolves to Grafana IRM, rules on a
  heartbeat's payload, and its own heartbeat so the watcher is watched. Still to come:
  the senders (a heartbeat per cluster, and the inbox's deep heartbeat with each Watchdog
  seen and the time of the last ingest) and the switches on Home.
- **Investigate with an agent** (in progress). The handover and both handlers are built
  (above). Still to come: the agent handler's first runs on real alerts with read-only
  credentials, the model handler's with a real and with a local model, and freezing the
  plugin protocol as `v1` ([plan](docs/plans/agent-handover-plugins.md)).
- **Acknowledgement** (planned): mark an alert as being worked on, by whom.
- **Sign-in through OIDC** (next): your identity provider as a second way to sign in,
  to the same accounts.
- **Collaboration** (future direction): read state across your devices, assigning an
  alert, notes on an alert, comments on alerts and events in Live, perhaps very light
  messaging. Each builds on the accounts above.
- **More sources** beyond Alertmanager, such as Grafana, Uptime Kuma or cron and backup
  jobs.

## Quick start

There is no published container image yet: build the server from source. The macOS app
is a download.

**Server.** Requirements: a PostgreSQL database and a place to run a container (in
practice Kubernetes, behind an ingress).

```bash
docker build -t achtung .        # the server image, from the root Dockerfile
docker run -p 8080:8080 \
  -e DATABASE_URL=postgres://achtung@db.example.com/achtung -e PGPASSWORD=… \
  -e ALERTMANAGERS='{"prod": {"url": "http://alertmanager.example.com:9093"}}' \
  achtung
```

| Variable | |
|---|---|
| `DATABASE_URL` | Required. Standard libpq variables such as `PGPASSWORD` fill in the rest. |
| `ALERTMANAGERS` | Optional JSON: instance name → `{ "url", "username", "password", "irmIntegrationId" }`. Enables silences and Home for that instance. Holds credentials, so set it from a secret. |
| `IRM_API_URL`, `IRM_API_TOKEN` | Optional, together: the Grafana IRM heartbeat on Home tiles. |
| `NOTIFICATION_DESTINATIONS` | Optional JSON: destination name → `{ "kind": "teams-webhook", "url" }`, a Teams Workflows webhook. The URL is a credential, so set it from a secret. |
| `NOTIFICATIONS` | Optional JSON: `{ "formats", "routes" }`, which alerts are posted where and how they read ([Teams notifications](#teams-notifications)). |
| `NOTIFICATIONS_FILE` | Optional, instead of `NOTIFICATIONS`: a file with the same as YAML, e.g. a mounted ConfigMap, reread every 10 seconds. |
| `NOTIFICATIONS_CONFIGMAP` | Optional, with `NOTIFICATIONS_FILE` in Kubernetes: the ConfigMap in the server's namespace that the file is mounted from, so a routing saved through the API goes into it. The service account needs `get` and `patch` on it. Without it the routing is read only. |
| `METRICS` | Optional JSON: instance name → `{ "url", "username", "password", "bearerToken", "headers", "matchers" }`, a Prometheus-compatible query API. Enables the CPU and memory graphs in an alert about a pod, and the space graph in one about a filesystem or a PVC. Holds credentials, so set it from a secret. |
| `AUTH_REQUIRED` | Default `true`: the app's API needs a signed-in device. `false` only while moving an existing server to sign-in: devices that aren't signed in are served too. |
| `HANDLER_TOKENS` | Optional JSON: handler id → token. The plugins that may take alerts handed over to them ([protocol](docs/handover-protocol.md)). Without it no plugin can connect (with `AUTH_REQUIRED=false`, any program that reaches the server can). Set it from a secret. |
| `HOST`, `PORT`, `LOG_LEVEL` | Defaults `0.0.0.0`, `8080`. |

`/healthz` and `/readyz` are the liveness and readiness probes.

**The first sign-in.** Make an invite code in the server's container and enter it in the
app (Settings › Account, or the sign-in screen):

```bash
kubectl exec deploy/achtung -- node src/admin.ts invite   # a one-time code, valid 24 hours
kubectl exec deploy/achtung -- node src/admin.ts list     # people, their devices, pending invites
kubectl exec deploy/achtung -- node src/admin.ts revoke 3 # sign device 3 out
```

After that, anyone signed in invites the next person from the app.

**Upgrading a server from before sign-in.** Apps that don't sign in yet would be locked
out by the default, so in this order:

1. Make sure every Mac runs an app with sign-in (it updates itself; Settings › Account
   exists).
2. Deploy the new server with `AUTH_REQUIRED=false`. Everything works as before.
3. Make an invite (above) and sign in on each Mac in Settings › Account; signed-in people
   invite the rest. `node src/admin.ts list` shows who has.
4. Remove `AUTH_REQUIRED`, so sign-in is required, and deploy again.

**Alertmanager.** Add a webhook receiver per channel. The URL names the instance and the
channel (lowercase letters, digits and dashes):

```yaml
receivers:
  - name: payments
    webhook_configs:
      - url: http://achtung.example.com/ingest/alertmanager/prod/payments
        send_resolved: true
```

You can add it next to an existing Teams or Slack receiver and compare.

**macOS app.** Needs macOS 27.

1. Download [Achtung-latest.zip](https://updates.achtunk8s.io/tip/Achtung-latest.zip),
   the latest build of `main`, and unzip it.
2. Drag `Achtung.app` into Applications in Finder.
3. Open it. The app isn't signed with an Apple Developer ID, so macOS refuses the first
   time (*"Achtung" Not Opened*). Either go to System Settings → Privacy & Security,
   choose **Open Anyway** and enter an administrator password, or clear the download mark
   in Terminal:

   ```bash
   xattr -dr com.apple.quarantine /Applications/Achtung.app
   ```

4. Set the server's address in Settings.

From then on the app updates itself (above). If it says *Can't Update from Here*, macOS
is still running it from a temporary copy: quit it and run the `xattr` command.

To build it yourself instead: on a Mac with Xcode, `brew install xcodegen`, then
`macos/scripts/install.sh` builds a Release app into `~/Applications`. It updates itself
like a downloaded one, except from a branch with more commits than `main`, whose build
number is ahead until `main` passes it. To try the app without a server, `make demo`
runs it against a fake server with made-up alerts.

### Security model

The app's API needs a signed-in device: each device has its own token, which the server
keeps only as a hash and which can be revoked
([ADR 0028](docs/adr/0028-users-and-sign-in.md)). Everyone signed in can do everything;
there are no roles. **The ingest endpoints have no authentication**: anyone who can reach
them can post alerts. Tokens travel in a header, so use TLS where the network between the
app and the server isn't yours. **Don't expose the server to the internet unprotected.**
Keep the ingress on your network or VPN, or behind an authenticating proxy.

## Non-goals

- Replacing Alertmanager's routing, grouping, inhibition or silencing. Alertmanager is
  the brain, the inbox is the inbox.
- On-call scheduling, escalation and paging (PagerDuty and Grafana IRM territory).
- iOS, web or Windows clients for now. The API doesn't prevent them.
- Multi-tenant SaaS.

## Development

Tool versions are pinned in `.tool-versions`. Use pnpm. Tests need Docker: they run
against a real Postgres with Testcontainers.

```bash
pnpm install                        # dependencies and git hooks
pnpm --dir server run check         # typecheck, lint, architecture, migrations, tests
pnpm --dir server run fix           # auto-fix formatting and lint
DATABASE_URL=postgres://… pnpm --dir server run dev   # run the server locally on :8080
make help                           # the macOS app's shortcuts: run, demo, install, check, test, xcode
macos/scripts/check.sh              # the macOS app's format, lint, tests, build and dead code
```

The project is developed mostly by coding agents. Their rules are in
[`AGENTS.md`](AGENTS.md) (`CLAUDE.md` is a symlink to it). Code quality is enforced by
tooling rather than convention ([ADR 0003](docs/adr/0003-quality-enforcement.md),
[ADR 0004](docs/adr/0004-macos-client-tooling.md));
[`docs/architecture.md`](docs/architecture.md) describes the structure and
[`docs/golden-principles.md`](docs/golden-principles.md) the judgement calls.

## License

Open source under the [MIT License](LICENSE).
