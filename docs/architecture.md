# Architecture

How the code is organized and why. Product context is in [`../README.md`](../README.md).
Most rules here are enforced by tooling. The tool that enforces each rule is named next
to it.

## Data flow

```
Alertmanager ──POST /ingest/alertmanager/{instance}/{channel}──▶ http ──▶ sources/alertmanager.parse()
                                                        │            │ IncomingAlert[]
                                                        ▼            ▼
                                                     services (dedupe, lifecycle, events)
                                                        │
                                                        ▼
                                                       db (Postgres)
                                                        │
macOS client ◀──── REST API + Server-Sent Events ───── http   (Authorization: Bearer <device token>)
handlers (plugins) ──register, claim, progress, result (/api/handler/v0)──▶ http

services ──▶ clients ──GET silences, GET alerts (each ≤ 1 per 30 s per instance, fresh for a change)──▶ Alertmanager API
                     ──POST/DELETE silence (the silence button)───────────────────▶
                     ──GET alert_groups (≤ 1 per minute per integration)──────────▶ Grafana IRM API
                     ──GET query_range (a graph ≤ 1 per 30 s, when the app asks)──▶ Prometheus-compatible API
                     ──POST an Adaptive Card (the deliveries sweep, ≤ 20 per 5 min per destination)──▶ Teams Workflows webhook
```

Planned parts not built yet: acknowledgement. When you add one, follow the layer
rules below and update this file.

Outside all of this, and outside the cluster the server runs in, is the dead man's switch
witness (`witness/`, [below](#witness-witness)):

```
senders ──POST /beat/{check} (HMAC-signed, optional payload)──▶ witness Worker ──▶ one Durable Object per check
                                                                                    │ deadline = its alarm
cron, every minute: canary, arm ──▶ Durable Objects                                 ▼
                    then the witness's own heartbeat ──────────▶ Grafana IRM ◀── alert / resolve (webhook)
```

No sender exists yet, and the server doesn't know the witness.

## Server layers (`server/src/`)

Dependencies point downward only. A layer may import the layers below it, never the
layers above it.

| Layer | Path | May import | Responsibility |
|---|---|---|---|
| Composition root | `main.ts`, `admin.ts` | everything | `main.ts`: read config, build dependencies, start the HTTP server, shut down on SIGTERM. `admin.ts`: the command line for sign-in (invite, list, revoke). Nothing imports them. |
| HTTP | `http/` | services, sources (index only), domain, config types | Fastify app, routes, request/response schemas. Thin: parse the request, call a service, map the result to a response. Never touches `db/`; `main.ts` passes services in. |
| Services | `services/` | db, clients, sources (index only), domain | Use cases such as ingest, silence, list. Owns transactions. |
| Clients | `clients/` | domain, zod | Calls to other systems' APIs, e.g. Alertmanager's silences and alerts, Grafana IRM's alert groups, a Prometheus-compatible range query, the Kubernetes ConfigMap that holds the notification routing. Maps their answers to domain types. |
| Storage | `db/` | domain | Drizzle schema, migrations, repositories. Maps rows to domain types and back. |
| Sources | `sources/` | domain, zod | One folder per source. Turns a raw webhook body into `IncomingAlert[]`. No I/O. |
| Domain | `domain/` | nothing | Types and pure functions: alert model, severity, lifecycle rules. No libraries, no I/O. |
| Config | `config.ts`, `config/` | zod, yaml | `config.ts` is the only place that reads `process.env`. `config/notifications.ts` parses routes and formats, from `NOTIFICATIONS` or the file `NOTIFICATIONS_FILE` (ADR 0031). |

Enforced by `dependency-cruiser` (`server/.dependency-cruiser.cjs`):
- The domain is pure.
- `db/` imports only the domain. Services never import HTTP, and HTTP never imports `db/`
  or `clients/`.
- `clients/` may use only the domain and zod.
- Sources may use only the domain and zod.
- Adapters never import each other.
- Code outside an adapter imports it only through its `index.ts`.
- `config.ts` and `config/` are leaves, and nothing imports `main.ts` or `admin.ts`.
- No cycles and no orphan modules.
- `src/` does not import dev dependencies.

## Source adapters

A source is a folder `src/sources/<id>/` containing:

- `payload.ts`: Zod schema of the webhook body, with a link to the upstream docs.
- `map.ts`: pure mapping from the payload to `IncomingAlert`.
- `index.ts`: exports one `SourceAdapter` (`src/sources/source-adapter.ts`). Besides the
  alerts, its result names the sender's configuration that sent the notification
  (`receiver`, Alertmanager's receiver), or null when the source has no such name.
- Tests in `test/sources/<id>.test.ts`, run against anonymized real payloads in
  `test/fixtures/<id>/`.

The Alertmanager adapter is the reference implementation, so copy its shape. Adding a
source must not require changes to the domain or to other adapters. If it seems to,
the domain model is missing a concept. Discuss it and record an ADR.

## Alert identity and lifecycle

The identity below is a contract that features build on
([ADR 0007](adr/0007-alert-identity-and-history.md)). Changing it needs a new ADR.

- An alert is identified by `(source, channel, sourceKey)`, and the channel includes its
  instance. For Alertmanager, `sourceKey` is the `fingerprint`, a hash of the full label
  set. Every adapter must provide a `sourceKey` that stays the same across firings.
- One **occurrence** is `(identity, startsAt)`. If an alert resolves and later fires
  again, Alertmanager gives it a new `startsAt`, so it becomes a new occurrence.
- Ingest is idempotent. A repeat notification for an occurrence that is already firing
  updates it in place and does not count as new. If the occurrence's last event was an
  hour ago or more, the repeat records a `resent` event, which resurfaces the alert
  ([ADR 0009](adr/0009-resends-resurface-alerts.md)).
- What a notification means for an occurrence is decided by `eventFor` in
  `src/domain/occurrence.ts`:

  | Stored | Incoming | Event |
  |---|---|---|
  | none | firing | `fired` |
  | none | resolved | `resolved` (the firing was missed) |
  | firing | resolved | `resolved` |
  | resolved | firing | `reopened` (Alertmanager's `resolve_timeout` ended it too early) |
  | firing | firing, last event ≥ 1h ago | `resent` (a reminder; not counted as new) |
  | same status | same status | none: fields are updated, nothing is new |

- One event has no notification behind it: an occurrence still firing in Achtung that
  its Alertmanager no longer has, for 5 minutes of reads, is resolved by
  `services/reconcile.ts` with a `resolved` event whose `cause` is `vanished`
  ([ADR 0014](adr/0014-resolve-vanished-occurrences.md)). A later firing notification
  reopens it like any resolved occurrence.
- Another has no notification behind it either: a reminder someone set on the occurrence
  coming due records a `reminded` event, which resurfaces it like a resend, whatever its
  state ([ADR 0025](adr/0025-remind-me.md)), for the reminder's owner only
  ([ADR 0028](adr/0028-users-and-sign-in.md), below). Setting and cancelling a reminder
  are events too (`reminder_set`, `reminder_cancelled`), and so are silencing and ending
  an alert's own silence through Achtung (`silenced`, `silence_ended`); none of them moves
  `lastEventAt`. Each records who did it (`events.actor_id`); notifications and Achtung's
  own events have no actor.

## Ingest and storage

- `POST /ingest/{source}/{instance}/{channel}`, one route per source adapter (also in
  `api/openapi.yaml`, under the `ingest` tag). The instance is the sending system, e.g.
  one cluster's Alertmanager. A channel belongs to an instance, and both are created on
  their first notification ([ADR 0005](adr/0005-ingest-channels-and-migrations.md),
  [ADR 0006](adr/0006-channel-instances.md)). Names must match
  `^[a-z0-9][a-z0-9-]{0,62}$`, anything else is a 404.
- The older `POST /ingest/{source}/{channel}` is deprecated. It delivers to the one
  named instance's channel of that name, else to the `default` instance's. Switch a
  sender to the new URL before another instance reuses its channel names (ADR 0006). An invalid
  payload is a 400 and is logged with its body. Success is a 200 with
  `{ alerts, new, resolved }`.
- One transaction per notification. Occurrences are inserted with `ON CONFLICT DO
  NOTHING`, and existing ones are locked (`FOR UPDATE`) before they change. Alerts are
  processed in a fixed order, so concurrent deliveries of the same notification (an
  Alertmanager HA pair) wait for each other instead of deadlocking or double-counting.
- Tables (`src/db/schema.ts`): `channels` (with the `receiver` that last delivered to
  it, written only when it changes, so ingest doesn't lock the row), `occurrences` (one
  row per occurrence, with the latest fields reported for it), `events` (append-only
  history, with who did it), `ignored_alert_names` (a setting, ADR 0011), `reminders` (the
  reminders pending on an occurrence, one per person and at most one everyone's, ADR 0025,
  ADR 0028), `deliveries` (chat notifications to post and what became of them, ADR 0030,
  below), for sign-in `actors` (people), `credentials` (each device's token hash,
  name, last use and revocation), `invites` (one-time codes, hashed), and for handovers (below)
  `alert_handlers`,
  `handovers` and `handover_progress`. Raw payloads
  are not stored. `events.id` is not a safe stream cursor: ids are assigned at insert,
  so a lower id can commit after a higher one. The change stream needs none: it replays
  nothing, and a client re-reads everything when it connects (ADR 0019).
- Migrations are SQL files in `server/drizzle/`, generated from the schema by
  `pnpm run db:generate` and committed. `pnpm run check` fails when the schema has
  changes without a migration. The server applies pending migrations at startup, under
  a Postgres advisory lock so replicas can start together.

## Notifications to chats (ADR 0030, proposed)

- **Routes.** `domain/notification-route.ts` holds the routes from `NOTIFICATIONS`.
  `deliveriesFor` picks, for each event, the destinations and their formats:
  - every matching route, once per destination; the first route for a destination decides
    its format and options;
  - `fired` and `reopened` always, `resolved` and `resent` as the route says, `reminded`
    never.
- **Queueing.** `services/ingest.ts` queues the rows in `deliveries` in the same transaction
  as the event (`db/deliveries.ts`). A repeat records no event, so it queues nothing, and
  ingest stays idempotent.
- **The sweep.** `services/deliveries.ts`'s sweep, run by `main.ts` every 5 seconds and at
  start, sends what is due:
  - It claims the oldest due row whose occurrence and destination have no earlier pending
    row, with a 2-minute lease (`for update skip locked`).
  - It posts outside the transaction and records the outcome.
  - A resolve goes out only if the latest firing before it was sent.
  - Backoff starts at 30 s and doubles, at most 10 minutes or `Retry-After`. A row gives
    up 30 minutes after it was queued.
  - Pacing is at most 20 posts per destination per 5 minutes. It and throttles are kept in
    memory, per process.
  - Delivery is at least once.
- **The card.** `domain/notification-message.ts` turns a format and the occurrence, as of
  the event, into a message: plain strings, capped. `clients/teams-card.ts` draws it as an
  Adaptive Card 1.3:
  - values from alerts only in TextRuns, never markdown;
  - times through Teams' `{{DATE}}`/`{{TIME}}`;
  - over 24 KB, it drops the labels, then the text, then the facts.
- **The post.** `clients/teams-webhook.ts` posts it in a `message` envelope, refusing
  redirects. An outcome names an HTTP status or an error code, never the URL, which is a
  credential.
- **Preview.** `scripts/preview-card.ts` (`pnpm run notify:preview`) prints a card
  without posting it. The golden cards are in `test/fixtures/teams/`.
- **Read in the app** (ADR 0031, step 2). `services/notifications.ts` answers three client
  routes (`http/notifications.ts`, schemas in `http/notification-schemas.ts`); none returns
  a destination's URL:
  - `GET /api/notifications/config`: the routes, formats and destination ids in use, where
    they come from (`file`, `env`, `none`) and, when the file is invalid, why (the server
    keeps the last good routes).
  - `GET /api/notifications/destinations`: per destination its latest finished card, its
    sent, failed and skipped counts over 24 hours, the queued ones and how many of those
    are being retried after a failed attempt, with that attempt's outcome
    (`db/notification-activity.ts`), and `heldUntil`, when a `Retry-After` or the pacing holds it (from the sweep's memory,
    so per process).
  - `POST /api/notifications/check` `{}`: what the routes in use would have posted for the
    `fired` and `reopened` events of the last 7 days (at most 20,000, newest first,
    `truncated` past that). `domain/notification-activity.ts` replays them with
    `decidingRoutes`, the rule `deliveriesFor` uses: per route the sends, the matches an
    earlier route for the same destination took (`shadowed`) and the latest 5; per
    destination the sends.

## Client API

- Sign-in ([ADR 0028](adr/0028-users-and-sign-in.md), `src/http/auth.ts`,
  `services/identity.ts`, `db/identity.ts`). Every `/api/` route but `POST /api/enrol`
  needs `Authorization: Bearer achtung_…`: one Fastify hook (`requireSignIn`) looks the
  token up by its SHA-256 in `credentials`, sets `request.viewer` (the person and the
  device), and answers 401 with `WWW-Authenticate: Bearer` when the token is unknown or
  revoked, and, with `AUTH_REQUIRED` (the default), when there is none. With
  `AUTH_REQUIRED=false` (the rollout only), a request without a token is served with a
  null viewer: what it does records no actor, and its reminders are everyone's. Ingest and
  the probes are outside the hook. `last_used_at` is written at most once a minute.
  - `POST /api/enrol` `{ code, name, deviceName }` → `{ token, me }`: a one-time invite
    code (16 characters of Crockford base32, 80 bits, 24 hours, case, spaces and dashes
    ignored) for a new person, named `name`, or for another device of the person who made
    it, whose name stays. A code is void once used, expired, or once the device that made
    it is revoked; one answer for all (400). 30 attempts a minute in all, then 429 (in
    memory, per replica). The token is `achtung_` and 32 random bytes; only its hash is
    stored. Neither is logged.
  - `GET /api/me` → `{ signIn: "optional" | "required", me }`, `me` null for an anonymous
    request while sign-in is optional; a server from before sign-in answers 404, which is
    how a client tells the three apart. `GET /api/me/devices`, `DELETE
    /api/me/devices/{id}` (revokes one of the person's devices, this one too: signing out;
    returns the rest), `POST /api/invites` `{ kind: "person" | "device" }` → `{ code,
    expiresAt }`.
  - `node src/admin.ts invite | list | revoke <device>` (`src/admin.ts`) runs in the
    server's container with its `DATABASE_URL`: the first invite, everybody's devices and
    pending invites, and revoking any device. No secret: whoever can exec there can read
    the database anyway.
  - Audit lines (`info`): device enrolled, invite created, device revoked, ignored alert
    names changed, each with the actor; refused enrolments at `warn`.
- Routes under `/api/` (`src/http/api.ts`), read-only except the silence button, the
  reminders and the ignored alert names. Reads are as the viewer sees them (below);
  changes record the viewer as the event's actor:
  - `GET /api/channels`: channels by instance and name, with how many occurrences are
    firing and the latest event time. The client shows them as a tree: instances, then
    their channels. `Channel` and `Occurrence` both carry `instance`.
  - `GET /api/instances/{instance}/channels/{slug}/occurrences?status=&cursor=&limit=`:
    newest change first, ordered by `(lastEventAt, id)`. A repeat notification does not
    move an occurrence; a fire, resolve, reopen or resend does. `lastEventKind` says
    which. `nextCursor` is opaque; pass it
    back as `cursor`. The older `GET /api/channels/{slug}/occurrences` is deprecated; it
    resolves the name like the old ingest URL does.
  - `GET /api/occurrences?status=&cursor=&limit=`: the same list across every channel,
    in the same order and with the same paging; each occurrence's `channel` says where
    it belongs. This feeds the client's Live view.
  - Both lists also take search parameters ([ADR 0017](adr/0017-search-occurrences.md)):
    `q` (text in the title, summary or labels, ignoring case, literal), `label=name=value`
    (repeatable, exact, all must match), `severity` (repeatable, any) and `instance`.
    `db/search.ts` turns them into one condition; paging and order stay the same.
  - `GET /api/occurrences/{id}`: the occurrence, its events (oldest first) and the
    alert's other occurrences (newest first, up to 20).
  - `POST /api/occurrences/{id}/silence` with `{ "durationSeconds": 60..2592000 }`:
    silences exactly this alert (an equality matcher per label) on its instance's
    Alertmanager, from now, and returns the occurrence
    ([ADR 0008](adr/0008-silences-through-the-server.md)). An exact silence the alert
    already has is changed to end then instead ([ADR 0015](adr/0015-change-and-end-silences.md)).
    409 when the instance has no Alertmanager configured, 502 when Alertmanager is
    unreachable or refuses it.
  - `DELETE /api/occurrences/{id}/silence`: ends the alert's own (exact) silences now and
    returns the occurrence; a broader silence is left alone and still shows in
    `silencedUntil`, and 409 when only such a one mutes it (ADR 0015).
  - `PUT /api/occurrences/{id}/reminder` with `{ "remindAt": "…" }` (in the future, at
    most a year ahead, else 400) sets the occurrence's reminder, replacing one it has, and
    `DELETE` cancels it; both return the occurrence, whose `remindAt` is its pending
    reminder's time or null ([ADR 0025](adr/0025-remind-me.md)). `services/reminders.ts`'s
    `remindDue`, run by `main.ts` every 30 seconds and at startup, claims each due
    reminder (`for update skip locked`), deletes it and records `reminded` in one
    transaction per reminder, so it comes due once, also with several servers, and one due
    while the server was down comes due on the first sweep after. A reminder is its
    setter's (ADR 0028): `remindAt` is the viewer's own reminder, or an everyone's one (from
    before sign-in, or set anonymously), the earlier. Setting one as a person replaces
    theirs and an everyone's one; cancelling deletes both. A person's reminder coming due
    records `reminded` with them as the actor and doesn't move the shared `lastEventAt`;
    an everyone's one does, as before.
  - Per viewer (`db/viewer.ts`): an occurrence's `lastEventAt` is the later of the shared
    one and the viewer's latest `reminded` event on it, and `lastEventKind` is `reminded`
    when that is the later; `GET /api/channels`' `lastEventAt` follows. Every read of an
    occurrence goes through `selectOccurrences`, which applies it. A page reads the shared
    index range for `limit + k` rows, k the viewer's lifted occurrences (whose reminder
    came due after their last shared news; the partial index `events_actor` finds them),
    plus those k themselves, and merges them in the viewer's order (`mergePage`); the
    cursor carries the viewer's values, so each occurrence is listed once. The reconciler
    reads as nobody.
  - `GET /api/occurrences/{id}/metrics/{panel}` ([ADR 0026](adr/0026-metrics-of-the-alerted-resource.md),
    proposed): a graph of what the alert is about, from its instance's metrics backend
    (`METRICS`). `panel` is one of a fixed set, `pod-cpu`, `pod-memory`, `filesystem-space` and
    `pvc-space`; the occurrence's detail lists the ones it has as `metricPanels` (strings, so
    an older client skips new ones). `domain/metrics.ts` holds the panels: which labels each
    needs (`podOf`: `namespace` and `pod`; `domain/disk.ts`' `filesystemOf`: `instance` or
    `node`, `device` and `mountpoint`, and `claimOf`: `namespace` and
    `persistentvolumeclaim`, neither for an alert about inodes), its queries, built from the
    labels with escaped equality matchers plus the instance's configured `matchers`, and the
    window (`metricWindowOf`: a firing alert's last 3 hours; a resolved one from 2½ hours
    before to 30 minutes after, 3 hours to a day; a disk's 8 times as long, at most a week;
    at most 240 points). `clients/prometheus.ts` runs each query
    (`/api/v1/query_range`, 10 s timeout, at most 200 series); `services/metrics.ts`
    reuses an answer for 30 seconds per query and window through `cachedRead`, at most 200
    of them. `pod-cpu` is each container's CPU rate with its requests and limits, the 10
    busiest containers; `pod-memory` (built by the same `podPanel`) their memory working
    set, requests and limits, and `oom-kill` series: the steps in which kube-state-metrics
    saw a container restart while its last termination was `OOMKilled`. `filesystem-space`
    and `pvc-space` (a `diskPanel`) are a disk's used space (size less available) and its
    size (`capacity`), from node_exporter and the kubelet, and `fullAt`, the server's
    estimate of when it is full (`fullAtOf`: a line through the last 6 hours, only while
    firing and when it rises steadily, within a week). 404 for an occurrence without that
    panel, 502 when the backend fails, with a reason that names no host.
  - `POST /api/alertmanagers/{instance}/silences` with `{ "fingerprints": [...],
    "durationSeconds": ... }`: silences each of the Alertmanager's alerts, found by
    fingerprint in a fresh read, with its own exact silence, also alerts that aren't in
    Achtung; one result per fingerprint
    ([ADR 0016](adr/0016-silence-alertmanager-alerts-in-bulk.md)).
  - `GET /api/home` ([ADR 0010](adr/0010-home-view.md)): one entry per configured
    Alertmanager, by instance name, plus the silences active on all of them (soonest to
    end first, from the silences cache below), the 10 noisiest alerts (most `fired`,
    `reopened` and `resent` events in the last 24 hours, at least 2, each as its newest
    occurrence) and the 10 longest firing occurrences. An entry's counts come from the
    Alertmanager itself (`GET /api/v2/alerts`), read at most every 30 seconds per
    instance (except that silencing alerts from a tile reads them fresh and invalidates
    the cache afterwards, ADR 0016) by `services/home.ts` through the same cached reader as the silences
    (`services/alertmanager-reads.ts`: one read at a time, the last good one kept when a
    read fails, with `reachable: false` and the error, without the response body). Its
    `delivery` compares that read with what fires in Achtung, firing by firing
    (fingerprint and `startsAt`): alerts notifying for over 10 minutes, routed to a
    receiver a channel of that instance recorded, but not firing in Achtung and not
    changed there since the read (`missingInAchtung`), and occurrences firing in Achtung,
    last notified over 10 minutes before the read, that Alertmanager no longer has
    (`staleInAchtung`). Home only reports; `services/reconcile.ts`, run every minute by
    `main.ts`, resolves what stays stale for 5 minutes ([ADR 0014](adr/0014-resolve-vanished-occurrences.md)),
    with a `resolved` event whose `cause` is `vanished`. The counting and the comparison are pure functions in
    `domain/overview.ts`. The counts and both delivery lists leave out the ignored alert
    names (below); `watchdog` doesn't, it still says whether `Watchdog` is there.
    An entry's `irm` ([ADR 0012](adr/0012-irm-heartbeat.md)) says whether Grafana IRM
    receives the instance's heartbeat: `receiving`, `missing` (since IRM opened its
    `OnCallHeartBeatMissing` alert group) or `unknown` (never read), with the last missed
    heartbeat, `checkedAt` and `error`. `services/irm-heartbeats.ts` reads the latest
    groups of the instance's `irmIntegrationId` through `clients/irm.ts`, at most once a
    minute per integration with the same `cachedRead` (one read at a time, the last good
    one kept on failure), in parallel with the rest of Home; `domain/irm-heartbeat.ts`
    maps them to the status. `irm` is null when IRM isn't configured or the instance has
    no integration.
  - `GET /api/alertmanagers/{instance}/alerts` (ADR 0010): the alerts behind an
    instance's Home tile, from the same cached read as its counts, so they always agree:
    `active` alerts (notifying or unprocessed) are its `open`, `silenced` and `inhibited`
    its other two counts; the ignored alert names are left out. By severity, then the
    newest start first. Each has its `occurrenceId`, the occurrence on that instance with
    the same fingerprint and `startsAt` (a re-fire doesn't match), or null, and a silenced
    one its `silencedUntil`, from the silences cache by the ids Alertmanager names. It
    reports `reachable`, `error` and `checkedAt` like a Home entry; one never read has no
    alerts. 404 for an instance without an Alertmanager. The standing, matching and order
    are `alertListOf` in `domain/overview.ts`, which shares its classification with
    `countAlerts`.
  - `GET` and `PUT /api/settings/ignored-alerts` ([ADR 0011](adr/0011-ignored-alert-names.md)):
    `{ names }`, the alert names the Home views above leave out, matched exactly and
    case-sensitively against `alertname`. One list shared by every client, stored in
    `ignored_alert_names` and seeded by its migration with `Watchdog`, `InfoInhibitor` and
    `grafana-irm-heartbeat`. `PUT` replaces the whole list in one transaction (the table
    locked, so two at once don't merge) and returns it; names are trimmed and stored once,
    and an empty name, one over 200 characters or over 200 names is a 400. The service
    reads the list for every Home request, not with the cached Alertmanager read, so a
    change applies to the next request; the domain functions take it as a parameter. It
    only concerns the Alertmanager-derived Home views: the inbox (channels, Live, the feed
    and the badges) shows these alerts as usual.
- Every occurrence carries `silencedUntil`: the end of the latest active silence on its
  instance's Alertmanager whose matchers match its labels, else null. Alertmanager is the
  source of truth; Achtung stores no silences. `services/silences.ts` reads each
  instance's silences at most every 30 seconds, keeps the last ones when Alertmanager
  can't be read (and logs a warning), and `domain/silence.ts` evaluates the matchers.
  The home view's alerts are read the same way, and a failed read is logged the same way.
- `GET /api/events` (`src/http/events.ts`) is a Server-Sent Events stream of what changed
  (ADR 0019): `ready` on connect, then `changed` with `occurrences`, `silences`,
  `settings` or `handovers`. It carries no data; clients re-read through the routes above. It needs the
  token like any route; an open stream checks its device by id at every keepalive (20 s)
  and ends once it is revoked, so the reconnect gets 401. The services
  publish each change to `services/changes.ts` (`servicesFor` wraps the changing use
  cases; the reconciler publishes what it resolved), in memory, so one replica only.
- Errors are `{ "error": "…" }`: 400 for invalid input (including a cursor the server
  never issued), 404 for an unknown channel or occurrence.
- "New since last visit" is computed by the client from `lastEventAt` and its own read
  state (ADR 0002, kept by ADR 0028). The server keeps no read state; what it keeps per
  person is their reminders, which lift `lastEventAt` for them (above).
- Known limitation: `lastEventAt` is stamped before the ingest transaction commits, so
  two concurrent changes can commit in the opposite order to their timestamps. A client
  marker set between the two commits misses the earlier-stamped change. The client
  overlaps refreshes by a minute; "new since last visit" can still miss it. Accepted for
  now (rare at alert volume). The fix is to stamp under a lock taken at the start of
  each ingest that changes something, or to add a change counter that is incremented
  under that lock. A plain sequence has the same race.
- The Zod schemas in `src/http/api-schemas.ts` validate every response and generate
  `api/openapi.yaml` (`src/http/openapi.ts` tidies it for the Swift generator). The file
  is committed; `check` fails when it is out of date, and `pnpm run api:generate`
  rewrites it. Its diff is the API change to review.

## Handovers to plugins

An alert can be handed over to a plugin, e.g. to have an agent investigate it
([ADR 0022](adr/0022-handover-to-handlers.md)). The protocol, for plugin authors, is in
[`handover-protocol.md`](handover-protocol.md); the plan and what is built so far in
[`plans/agent-handover-plugins.md`](plans/agent-handover-plugins.md).

- A plugin is an **alert handler**: a separate program that calls the server. It
  registers the **actions** it offers; a **handover** is one occurrence given to one
  action. Nothing of a plugin runs in the server, and the server never calls one.
- **The handler API**, `/api/handler/v0/…` (`src/http/handler-api.ts`,
  `handler-handovers.ts`; tag `handler` in `api/openapi.yaml`, which the Swift client
  doesn't generate): `PUT` and `DELETE handlers/{handler}`, `POST
  handlers/{handler}/claim?wait=`, `POST handovers/{id}/progress` and `/result`. It is
  public and versioned in its path; `v0` may change.
- **Client routes** (`src/http/handovers.ts`): `POST /api/occurrences/{id}/handovers`
  with `{ handler, action, note? }` (201, or 200 with the one already requested or running;
  the note, a person's own context for the handler, only for an action registered with
  `acceptsNote`, and handed to the handler with the claim),
  `GET /api/handovers?state=&cursor=&limit=` (newest first), `GET /api/handovers/{id}`,
  `POST /api/handovers/{id}/cancel`. `GET /api/occurrences/{id}` also carries `actions`
  (those whose `appliesTo` matches, with `available`: the handler called within 90
  seconds or holds a running handover) and the occurrence's `handovers`, newest first, at most 20. Both are
  optional in the spec until the macOS client reads them.
- **States** (`domain/handover.ts`, a union by state): `requested` → `running` →
  `succeeded` or `failed`; `cancelled` from either; `timed_out` at the action's
  deadline; `failed` ("handler lost") when the two-minute lease ran out; `expired` when
  nobody claimed it for 10 minutes. `overdue` decides what the clock alone ends.
- **Every change runs alone and settles the clock first** (`services/handover-changes.ts`):
  one transaction under an advisory lock, which first ends the handovers that are
  overdue at that moment, then does its step. So leases, deadlines, "one active
  handover per occurrence and action" and the limits (20 active, 50 handlers, 200
  progress lines) need no further locking, and are exact whoever asks first. Reads
  settle too. `main.ts` runs a sweep every minute, which records endings nobody asked
  about and forgets handlers not seen for 30 days. Each change publishes `handovers` on
  the change stream.
- **A claim is at most once.** `claimNextHandover` reads the occurrence's detail (which
  may ask Alertmanager for silences) outside the lock, then claims only if the handover
  is still requested. The claim stores that detail as the handover's `snapshot`, the
  record of what was handed over, and a claim token that the handler's later calls must
  send (`Achtung-Claim`); no read returns it. Nothing is retried automatically.
- **The claim's long poll** (`src/http/claim-wait.ts`) tries again after each
  `handovers` change until `wait` is over. It holds at most 100 requests (503 beyond),
  checks that the connection is still open before every attempt, and ends every wait
  when the server closes, answering with `connection: close`.
- **Handler tokens** ([ADR 0023](adr/0023-handler-token.md), `src/http/handler-auth.ts`):
  with `HANDLER_TOKENS` set, a hook on the handler routes requires the handler's bearer
  token, compared in constant time; a handler acts only under its own id. The handler
  routes are outside the sign-in hook: a handler's token is not a device token, and a
  device token gets nothing there. Where sign-in is required and no tokens are set, the
  hook refuses every handler. The client's handover routes are behind sign-in like the
  rest, and a handover records who asked for it and who cancelled it (`requested_by`,
  `cancelled_by`, ADR 0028).
- **The SDK** (`sdk/typescript/`, a workspace package of its own with its own `check`):
  `runHandler` (register, claim, renew, answer), `agentReport` (the alert as Markdown,
  the same text as the client's Copy for Agent), a fake server for plugin authors
  (`pnpm --dir sdk/typescript run dev`) and the protocol as conformance scenarios. The
  server's tests run those scenarios against the real server
  (`test/http/handover-conformance.test.ts`), and the SDK's run them against the fake, so
  the two can't drift apart unnoticed. The SDK's types are written by hand from the spec.
- **The macOS client** shows them in the detail pane only (`HandoverSection`, under the
  alert's buttons): a button per action the detail lists, off with the reason when its
  handler isn't connected or is working on this alert already; a `HandoverCard` for the
  newest handover of each action (`OccurrenceDetail.latestHandovers`), with a spinner, the
  handler's progress lines and Cancel while it is requested or running, and the result
  once it ended; the earlier ones folded under "Earlier handovers".
  `Handover.State` in AchtungDomain is an enum with exactly the facts each state has;
  `HandoverMapping.swift` rejects a combination the states don't allow, and a link that
  isn't http or https. `handoverText` renders the body: inline Markdown only, an image as
  its alt text, a link kept only when it is http or https, with its target spelled out
  when its text doesn't say. The detail is read again on `changed: handovers`
  (`InboxModel.handoversChanged`), and with each refresh while a handover on screen or one
  of this Mac's is still active, so it also works without the stream.
  `HandoverWatch` remembers, in memory, the handovers this Mac asked for; when one ends,
  this Mac gets a notification ("… finished: …", Settings › Notifications), and no other
  Mac does. An action that takes a note has a menu next to its button, "Hand Over with a
  Note…", which opens a sheet (`HandoverNoteSheet`); the button itself never asks. The
  card shows a handover's note. Demo mode has two made-up plugins (`demo-server.py`).
- **Handlers in this repository** (`handlers/`, workspace packages written with the SDK,
  checked together: `pnpm --recursive --filter './handlers/*' run check`).
  `handlers/llm-analysis` asks a language model what an alert means, over the
  OpenAI-compatible chat API, hosted or local: fixed instructions, the alert fenced as
  data, named labels and annotations left out, no tools. It has its own `Dockerfile`.
  `handlers/herdr-agent` starts a coding agent in a herdr workspace per handover: it
  writes the alert to a file, gives the agent fixed instructions naming that file and a
  result file, follows the agent through herdr's CLI (`src/herdr.ts`, argument vectors
  only), says in the alert when the agent waits for a person, and posts the result file.
  A handover's note becomes a file of its own that the instructions name. The agent can
  start in another directory than the one its files are in (`AGENT_DIR`, e.g. a repository
  with its instructions), in a named herdr session (`AGENT_SESSION`), in a workspace named
  after the alert. What the agent may touch is the operator's to bound; its README says how.
  It is released from `main` as an archive with an installer and a systemd user unit
  (`scripts/package.sh`, `.github/workflows/release-handlers.yml`).
- A result is untrusted text from another program. Links must be `http` or `https`
  (checked on the way in); clients render the body as text and load nothing from it.

## Runtime

- Node.js runs the TypeScript sources directly using type stripping. There is no build
  step. Because of that, only erasable syntax is allowed (no `enum` and no
  `namespace`), enforced by `erasableSyntaxOnly`. `tsc` only type-checks.
- Relative imports use the `.ts` extension.
- Deployed as one container image (`Dockerfile`). It applies migrations on startup and
  writes nothing to disk, so it runs with a read-only root filesystem.
- Configuration comes from the environment (`src/config.ts`): `DATABASE_URL` (required),
  `HOST`, `PORT`, `LOG_LEVEL`, `ALERTMANAGERS`, `IRM_API_URL`, `IRM_API_TOKEN`, `METRICS`,
  `NOTIFICATION_DESTINATIONS`, `NOTIFICATIONS`, `NOTIFICATIONS_FILE`, `HANDLER_TOKENS`, `AUTH_REQUIRED` (default `true`; `false`
  only while moving to sign-in, with a warning at startup, ADR 0028). With sign-in
  required and nobody enrolled, startup logs how to make the first invite. The
  standard libpq variables (`PGPASSWORD`, …) fill in what `DATABASE_URL` leaves out, so a
  password never needs URL-encoding.
- `ALERTMANAGERS` is a JSON object of instance name → `{ "url": "…", "username": "…",
  "password": "…" }` (the credentials are optional, basic auth). It holds credentials,
  so set it from a secret. An instance without an entry can't be silenced and has no
  entry in the home view. An entry may also name `irmIntegrationId`, its cluster's
  Grafana IRM integration, whose heartbeat its Home tile shows (ADR 0012).
- `METRICS` is a JSON object of instance name → `{ "url": "…", "username": "…",
  "password": "…", "bearerToken": "…", "headers": {…}, "matchers": {…} }`: the instance's
  Prometheus-compatible query API (ADR 0026). All but `url` are optional; basic auth or a
  bearer token, not both; `headers` (not `Authorization`) e.g. for Mimir's tenant;
  `matchers`, label name → value, added to every query. It holds credentials, so set it
  from a secret. An instance without an entry has no graphs.
- `NOTIFICATION_DESTINATIONS` is a JSON object of destination id → `{ "kind":
  "teams-webhook", "url": "…" }`. A webhook URL lets anyone post to its channel, so set it
  from a secret. It is never logged or stored, and no config error quotes it.
- `NOTIFICATIONS` is `{ "formats": {…}, "routes": […] }` (ADR 0030). It isn't secret and
  may come from a ConfigMap key. A route naming an unknown destination or format, a bad
  regex or an unknown placeholder fails the start.
- `NOTIFICATIONS_FILE` names a file with the same document as YAML (or JSON), e.g. a
  mounted ConfigMap key, instead of `NOTIFICATIONS` (ADR 0031). The server rereads it every
  10 seconds and applies a change to events from then on, without a restart. An invalid
  file never stops the server: at start it runs without routes, later it keeps the last
  good config, and either way it logs why at error. A route may also have a `name` and
  `enabled: false`, which keeps it in the file but never matches.
- `NOTIFICATIONS_CONFIGMAP` names the ConfigMap the file is mounted from, in the server's
  own namespace; the file's name is its key. With it, `PUT /api/notifications/config`
  checks a routing, patches it into the ConfigMap (`clients/kubernetes.ts`, the pod's
  service account, `resourceVersion` for optimistic locking), applies it at once and
  records it in `notification_config_versions`, as does a change the server sees in the
  file without a save (ADR 0031). It needs `NOTIFICATIONS_FILE` and
  `KUBERNETES_SERVICE_HOST`; without a service account the server logs why and stays
  read only.
- `HANDLER_TOKENS` is a JSON object of handler id → token (at least 16 characters),
  the plugins that may use the handler API (ADR 0023). Secrets, so set it from a secret.
  Without it no plugin can connect; only with `AUTH_REQUIRED=false` is the handler API
  open without it, and a registering handler is logged as a warning.
- `IRM_API_URL` (e.g. `https://oncall-prod-eu-west-0.grafana.net/oncall`, no credentials
  in it) and `IRM_API_TOKEN` (sent raw as `Authorization`) go together or not at all.
  The token is a secret. Without them, no tile has an IRM heartbeat.
- Logs are structured JSON from pino (through Fastify). `/healthz` reports liveness and
  `/readyz` reports readiness, which fails with a 503 while the database is unreachable.

## Witness (`witness/`)

The dead man's switch ([ADR 0024](adr/0024-dead-mans-switch-witness.md)): a Cloudflare
Worker that alerts when expected heartbeats stop. It is a separate program, deployed to
Cloudflare by wrangler, and shares no code with the server: it must work when the
cluster the server runs in is gone. Setup, the request formats and the secrets:
[`witness/README.md`](../witness/README.md).

- A **check** (id, sender, interval, grace, rules) is one Durable Object
  (`src/check-object.ts`), addressed by its id. It stores one record, `CheckState`: the
  last beat, the deadline, the open incident, and the notifications not yet delivered. Its
  alarm is the deadline, or a delivery's next try.
- What happens to a check is pure and in `src/check-state.ts`: `armed`, `beaten`,
  `missed`, `delivered`, and `wakeAt` (when the alarm must run). The object loads the
  record, applies one of them, stores the result together with its alarm, then delivers
  the outbox. It takes one beat, arm or alarm at a time.
- A check's status is `waiting` (watched, no beat yet), `ok`, `missing` (the deadline
  passed) or `failing` (beats arrive, their payload fails a rule). Missing and failing
  are reasons of one incident, with one alert id, `achtung-witness:<check>:<start>`.
  `missed` is idempotent per deadline, so an alarm run again alerts once.
- `POST /beat/<check>` (`src/http.ts`): unknown check 404, body over 16 KB 413, then the
  signature (`src/signature.ts`: HMAC-SHA256 over `v1:<timestamp>:<check>:<body>`, the
  sender's current or previous secret, the timestamp within 5 minutes) 401, then the
  payload (`src/payload.ts`, version 1) 400. Only then is the Durable Object called, so
  it trusts its caller. `src/rules.ts` judges the payload against the check's rules.
- `GET /checks`, with the read token: every configured check and the canary.
- The cron (`src/self-check.ts`), every minute: beats the canary check and reads it back,
  arms every configured check (a first deadline; missing, if its deadline passed without
  its alarm; a waiting notification tried again; a lost alarm set again), then posts the
  witness's heartbeat to Grafana IRM. A failure anywhere throws, and so does a
  notification IRM hasn't accepted for over 5 minutes (`cannotDeliver`): the heartbeat
  stops.
- `src/irm.ts` posts alerts and resolves to an IRM webhook integration (`alert_uid`,
  `state`) and the heartbeat. A failure is a value; the alarm retries every minute.
- `src/config.ts` is the only reader of the bindings. All real configuration is Worker
  secrets (`CHECKS`, `SENDER_SECRETS`, `READ_TOKEN`, `IRM_WEBHOOK_URL`,
  `IRM_HEARTBEAT_URL`); an invalid one throws on every request and cron run.
- Tests (`witness/test/`) run in workerd through `@cloudflare/vitest-plugin`, against the
  Worker's handlers, with real Durable Objects and alarms. The clock is faked, alarms are
  run by the test, and `fetch` is replaced by a fake IRM.

## macOS client (`macos/`)

- The Xcode project is generated from `project.yml` with XcodeGen and is not committed.
- `Packages/AchtungDomain`: the model, mirroring `server/src/domain/` (`Channel`,
  `Occurrence`, `IncomingAlert`, events), plus client-only rules: `OccurrenceList`
  (pages and refreshes merged in the server's `(lastEventAt, id)` order), `ReadState`,
  and `Instance` (channels grouped by the sending system, in the server's order).
  A channel is identified by `ChannelID`, its instance and name (ADR 0006), because two
  instances can have a channel of the same name. No UI and no I/O.
- `Packages/AchtungAPI`: the server client. swift-openapi-generator's build plugin
  generates it from `Sources/AchtungAPI/openapi.yaml`, a symlink to `api/openapi.yaml`,
  so nothing generated is committed and the spec has one copy. The generated code is
  `internal`; `Mapping.swift` turns it into AchtungDomain types, and failures into
  `ServerError`. The app never sees a generated type. Requests bypass the HTTP cache.
- `Achtung/`: the app target, SwiftUI. The sidebar (`InboxSidebar`) lists Home, Live,
  then each instance with its channels underneath; the app opens on Home. Each row has a trailing badge with its
  unread occurrences and, next to the name in white on red, its unread critical ones
  (hidden at 0); an instance shows the sums of its channels, Live the sums of all. A row
  with nothing unread is greyed out, and a dot means something happened since the user
  last looked. Instances with anything unread come first, then the rest, each group by
  name; channels inside an instance follow the same rule (`Instance.sidebar` in
  AchtungDomain holds these rules). Live (`GET /api/occurrences`) is one stream of
  every channel's alerts (`LiveStream`), each as a card (`LiveCard`): the client folds the
  loaded occurrences of one alert identity (source, channel with its instance, source key;
  never the name) into one `LiveAlert` in AchtungDomain, which shows the
  occurrence that started last. `LiveArrangement` orders the cards: alerts firing now, then
  the resolved ones, each by the latest change to any of their occurrences (below). The
  expanded card lists the earlier ones (`LiveHistory`). Only loaded occurrences fold, so a
  count can be lower than the server's; it states its span ("5× since 08:12") only when
  every occurrence started since then is loaded. A card is unread while any of its
  occurrences is, and opening it marks them all read. A card is
  collapsed to one line, about as tall as its icon: the header (icon, title, and under it
  status, severity and age) on the left, and on the right the summary, the start and end times and
  the instance and channel; the summary truncates first, and on cards narrower than 600
  points the times give way (the title's tooltip has them). Clicking a collapsed card, or
  Return or Space on the one ↑ and ↓ moved to, expands it into all its details and marks it
  read; it is then the list's open alert (`kept` in `LiveAlert.shown`), so expanding the
  next one collapses it, and with read alerts hidden it leaves the stream. Clicking the
  expanded header collapses it. The expanded card holds still on screen while what's
  above it changes (a card collapsing or leaving, new alerts arriving): the stream scrolls
  by as much in the same frame, with room added at the top for a moment when it can't
  scroll that far. Visiting Live counts as visiting every channel whose newest change it
  has loaded. Beside the stream, a card shows the last 24
  hours as a vertical timeline, now at the top under a "now" line that moves with the
  clock (`LiveTimeline`; positions, bars and clustering are `Timeline` in AchtungDomain):
  a marker where each alert fired (filled) and resolved (hollow), in its severity's
  colour, unread ones ringed and read ones dimmed, and per severity one bar for when
  anything of it was firing, open to now while something still fires. Markers closer than
  18 points become one, drawn at its newest marker, with the number of alerts in it. Markers are buttons with
  an accessibility label; hovering shows the details, and clicking scrolls the stream to
  the card of the marker's alert (a cluster's newest), expands and highlights it, and
  highlights the marker's occurrence in the card's history when it isn't the latest. Below 730 points of width the timeline
  goes away before the cards would get narrower. A channel
  (`GET /api/instances/{instance}/channels/{slug}/occurrences`; the deprecated route by
  name alone is not used) is a list in a fixed-width column (summaries wrap), with a
  detail pane: what the source reported in the main column, and the occurrence's
  channel, identity (source and key), delivery facts, events and the alert's other
  occurrences in a 280-point column on the right that scrolls on its own
  (`AlertMetadataPanel`). When the pane is narrower than 680 points, that column goes
  below the main one.
  Opening a channel selects its first unread occurrence, if any. If the open channel
  disappears, for example because the operator moved it to another instance, the view
  switches to Live. Both are loaded newest change first and paged by `nextCursor`;
  `OccurrenceScope` (all channels or one) selects the route. `InboxModel`, the
  `HomeModel` it makes on the same server, `IgnoredAlertsModel` (one in `HomeModel`,
  one in Settings) and `OccurrenceGraphs` (one per inbox window) are the only code that
  talks to the server; the views only read them.
  `SampleData` exists for SwiftUI previews.
- Resolved alerts step back in Live. Under a "Resolved" heading their cards are grey, with
  a checkmark instead of the severity's icon and "Resolved 4 min ago · lasted 12m"
  (`ResolvedStatus`), and with unread only on they leave 15 minutes after their last
  change. The rules are pure functions of a passed-in time in AchtungDomain
  (`LiveArrangement`), which also says when the next card leaves; the view sleeps until
  then once (`LiveUpkeep`), so nothing polls. What is news to the user stays until they
  have looked at it, and 15 minutes more: an alert they never saw firing, a reminder that
  came due, and one that is flapping (three or more occurrences in 24 hours), whose count
  they must have seen since it last resolved. Looked at means read, or at least half the
  card on screen for a second in the key window with some input on the Mac in the last two
  minutes. `LiveLooks` holds that per occurrence, stored per server in `UserDefaults` next
  to the read state, and drops what is no longer loaded. It is not read state: an alert
  that left is still unread in its channel, in every badge (Live's too) and for the read
  baseline, and "All caught up" says how many left unread. A card stays where it is while
  it is expanded, the keyboard is on it or the pointer is over it, and none leaves while
  the pointer is over a resolved one; other cards moving can still shift the one under the
  pointer while the stream is at its top, with nothing to scroll back. A timeline marker brings back an alert that left, like
  a read one. With unread only off nothing leaves. The setting (`ResolvedInLive`, in
  Settings › General) is Keep, Hide after 15 minutes, or Hide at once if you saw it fire;
  what is news gets its 15 minutes there too.
- An alert's details (`AlertDetails`, in the detail pane and on Live cards) read top
  down: the header, the summary and the `description` annotation as prose (inline
  Markdown, bare URLs made links), the links as buttons (the source's own and any
  annotation whose value is a URL, titled from its name), then every annotation (summary
  and description first) and every label, one per row on a card: the name in a column on
  the left, the value wrapping on the right, URLs clickable. Labels that say what and
  where come first (alertname, severity in its colour, cluster, namespace, job, pod,
  instance, service, container, deployment), then the rest by name. Hovering a row shows
  a button that copies `name=value`; its context menu also copies the value, or a label
  as a PromQL matcher. The order and the link titles are in AchtungDomain
  (`IncomingAlert.orderedAnnotations`, `orderedLabels`, `linkAnnotations`).
- An event's `cause` (ADR 0014) is mapped as `OccurrenceEvent.Cause`, and an unknown one
  is rejected like any value the spec doesn't list. The history shows a resolve Achtung
  recorded itself, because the alert was gone from its Alertmanager, as "Resolved …" over
  "Gone from Alertmanager", with a question-mark check and a help text saying
  Alertmanager never sent the resolve; Copy for Agent's history says so too.
- Reminders (ADR 0025). "Remind Me" in an alert's details (`ReminderButton`, ⇧⌘R in the
  detail pane) opens a popover with the presets and the time each means now
  (`ReminderPreset` in AchtungDomain: later today, this evening, tomorrow morning, next
  week; computed in the user's calendar and time zone, a preset with nothing to offer left
  out), and a date and time to pick. A row's context menu has the presets too
  (`ReminderMenuItems`). Setting one (`PUT /api/occurrences/{id}/reminder`) marks the alert
  read here; while it is pending the button, the header (`ReminderPill`) and the row say
  when, and the popover changes or cancels it. Once it came due the alert is unread again
  with an alarm for its unread mark and a "Reminder" pill (`RemindedPill`), like a resend's.
  The views get the actions from the environment (`ReminderActions`, set by `InboxView`).
  In the history: "Reminder set" with the time it was set for, "Reminder cancelled", and
  "Reminder" where one came due. Copy for Agent lists them with their kind
  (`reminder_set for …`). A server from before reminders sends no `remindAt` and answers
  404 for the route: its alerts show as before, and Remind Me says the server is too old.
  A reminder set or cancelled on another Mac doesn't move `lastEventAt`, so, like a
  silence's end, it shows here on the next refresh only for alerts on the newest page,
  which every refresh re-reads; for older ones, when their list is loaded again.
- The alerted pod's CPU and memory, or its disk's space (ADR 0026, proposed). For the panels the detail lists in
  `metricPanels`, the detail pane shows `AlertGraphs` under the summary and the actions: one
  card per panel (`MetricGraphCard`, with the Swift Charts plot in `MetricChart`), side by
  side when each gets 340 points (`GraphRow`, a `Layout`, as tall as the tallest so the
  plots line up), else one under the other, where a fixed width for the value axis' labels
  keeps the time axes aligned. Each shows each container's usage as a
  line over a soft area, the request and limit of the alert's own container (its
  `container` label) or of the only one as quiet dashed lines, the alert's firing span
  shaded in its severity's colour with "Fired" and "Resolved" marked, and "No data after …"
  where the samples stop well before the window's end (a pod gone); memory crosses each OOM
  kill where the container's samples stopped before the restart the server saw. A disk's
  card (`filesystem-space`, `pvc-space`) shows its used space the same way against its size
  as a plain line, the last point's share used and what is free under the title, with the
  server's estimate of when it is full if it gave one, and its hover adds the share and
  what is free (`DiskUse`, `FullEstimate`). CPU reads
  in millicores below a core and cores above, memory in binary units with ticks a power of
  two apart (`MetricGraph.Unit`); time ticks fall on round times. Hovering either graph
  shows a crosshair with each container's value, and the OOM kills there, in both;
  VoiceOver gets an audio graph (`AXChartDescriptor`). A plot keeps its height while
  loading, empty ("No CPU data for this pod in this window") or failed, so nothing below
  it moves, and each card shows its own answer, so one failing leaves the other. While the
  alert fires and the app is active, both reload together every minute; a failed reload
  keeps the graph and marks it not updated. `OccurrenceGraphs`, made by the inbox window
  for its server, loads them; the series maths (segments split at gaps, references, OOM
  kills, axis top, hover values, ticks, `CPUFormat`, `MemoryFormat`) is `MetricGraph` in
  AchtungDomain. Live's cards have no graph.
- Search (ADR 0017): the window's search field (⌘F, `InboxSearch`) searches every
  channel 300 ms after typing stops (`GET /api/occurrences` with `q`, `label`, `severity`,
  `instance`). A finished word that names a filter becomes a token: `name=value` (a
  Prometheus label name), `severity:critical`, `instance:cdx` (`SearchToken`,
  `OccurrenceSearch` in AchtungDomain). The results replace the list, newest change first
  with each row's channel (`SearchResults`), paged and kept up to date by the 30-second
  refresh like any list: a search is an `OccurrenceScope`, whose list only the server
  fills, read alerts included. Clicking a result opens it in its channel and ends the
  search, as does choosing a sidebar row; arrow keys move through the results, and Return
  opens one. Clearing the field (Esc) returns to the list that was open. The search is
  fetched apart from the inbox's refresh, with its own error, so one the server refuses
  (e.g. an invalid instance) doesn't stop the inbox refreshing or notifying. A label row's
  context menu in an alert's details searches for that label ("Search for name=value").
  No match says so with the query; the server's 400 shows in place of the results.
  Tokens are added once each, and a new instance token replaces the old one.
- Keyboard shortcuts are defined once, in `Shortcut` (AchtungDomain): key, modifiers,
  title and group. Controls take theirs with `shortcut(_:)` (`ShortcutKeys`), never with
  a `keyboardShortcut` of their own, and `onKeyPress` takes a catalogue shortcut's
  `keyEquivalent` (SwiftLint's `shortcuts_from_the_catalogue` and
  `key_presses_from_the_catalogue`; only a dialog's default and cancel buttons are
  exempt), and the
  help lists `Shortcut.allCases`, so a new shortcut can't be missing from it. The
  catalogue covers the main window and the menu bar menu, not the Settings window. The help (`ShortcutsHelp`) is an overlay in the main
  window: a dimmed backdrop and a panel with the shortcuts by group, opened and closed
  with ⌥? or Help › Keyboard Shortcuts, closed with Esc, its close button or a click
  beside the panel. ⌥? means Option and whichever key types "?" on the keyboard layout.
  A local event monitor for that window (`ShortcutsHelpEvents`) handles the keys, because
  a key without ⌘ would go to the focused view first (the search field would type "¿").
  It also makes the help modal: while it's open, every key but Esc, ⌥? and the App
  group's shortcuts (Settings, close, quit) stops there, a click on the title bar or the
  toolbar, or a right click anywhere, closes the help instead of acting on what is there,
  and the backdrop takes the clicks on the content. The focus never moves, so closing the help returns to where the user was.
- The command palette (⌘P, or View › Command Palette…; `CommandPaletteHost`) is an
  overlay on the main window for working from the keyboard: a field over a list of
  channels, pages and commands. ⌘P is Print in apps that print; Achtung doesn't, so the
  key is free. Typing filters and ranks the rows with `FuzzyMatch` in AchtungDomain:
  every word of the query must be in a row's text as a subsequence, ignoring case and
  diacritics; a match at the start of the text ranks first, then at the start of a word,
  then characters next to each other, with a small cost for the ones skipped; equal
  matches put the shorter text first. The matched characters are bold. A channel's text
  is its name and its instance, shown beside it (two instances can have a channel of the
  same name, ADR 0006), so "plat us" finds `platform` on `us-prod`; it has the
  sidebar's unread counts. ↑ and ↓ or ⌃P and ⌃N move the selection, which starts on the
  first row; Return or a click runs it; Esc, ⌘P again or a click outside closes the
  palette. Before anything is typed the list has headings: the channels visited last in
  this window (up to five, not kept across launches), Go to (Home, Live, each
  Alertmanager's detail), Commands, then the other channels in the sidebar's order. The
  commands are data (`PaletteCommand`: id, title, detail, group, icon, the catalogue's
  `Shortcut` of the control that does the same, why it is unavailable, and an action).
  The window lists its own for what is on screen (`InboxView.paletteCommands`): Refresh,
  Mark All as Read (on Live and in a channel; unavailable with nothing unread), Copy for
  Agent, Silence Alert… and Remind Me… for the alert open in a channel (unavailable
  without one), Search Alerts, which focuses the search field, and on Live, Back to the
  Latest. The palette adds the app's (`CommandPaletteHost`): Open Settings, Check for
  Updates… (unavailable with the reason where this copy can't update itself) and Keyboard
  Shortcuts. Going to a page is choosing its sidebar row, so it ends a search. Silence
  Alert… and Remind Me… ask for how long or when in the palette itself, with the silence
  button's durations and the Remind Me button's presets (no date picker); a silenced alert gets Change Silence… with End Silence, one with
  a reminder Change Reminder… with Cancel Reminder, and a failure shows in an alert. The
  palette only displays shortcuts; each still belongs to the control that has it. Its own
  keys are in the catalogue too (⌘P, ⌃N, ⌃P; the arrows, Return and Esc it shares with
  the lists), so the help lists them.
- "Copy for Agent" (the details' button, ⇧⌘C in the detail pane, a list row's context
  menu) puts the alert on the pasteboard as Markdown for an agent to investigate
  (`AgentReport` in AchtungDomain): the title; its state, severity, instance and channel;
  its times in ISO 8601 UTC; the summary and description; the links; every other
  annotation; the labels sorted as `key=value` lines in a code block; its fingerprint
  and occurrence id; and its history when the detail pane has loaded it. Only what the
  alert carries. The button says "Copied" for a moment.
- Every alert, in the detail pane and on Live cards, has a silence button
  (`SilenceButton`, `POST /api/occurrences/{id}/silence`, ADR 0008): a split button whose
  main part silences for the remembered duration and whose menu offers 1h, 4h, 1d and 1w;
  the one picked silences and becomes the default (`SilenceDuration`, kept in
  `UserDefaults`). The server returns the occurrence with `silencedUntil`, which replaces
  it in every list. A silenced alert shows "Silenced until …" in its header, a muted bell
  in list rows, and a "Silenced" menu instead of the button, until the silence ends: it
  changes the alert's own silence to end 1h, 4h, 1d or 1w from now (the same `POST`, which
  changes an exact silence rather than adding one) or ends it (`DELETE
  /api/occurrences/{id}/silence`, ADR 0015); a broader silence that still mutes the alert
  is reported next to it ("Still silenced until … by another silence"), and one that alone
  mutes it gets the server's 409 message (end it in Alertmanager). A channel row's context
  menu offers the same: Silence, or Change Silence and End Silence, with any error or
  remaining silence in an alert (`SilenceActions` carries both). Its help text says that a
  silence mutes the alert for every receiver of that Alertmanager, not only in Achtung. A
  failure (409, 502) shows the server's reason next to the button. `silencedUntil` can
  change without `lastEventAt` moving (a silence made or expired in Alertmanager), so a
  refresh merges every fetched page whole, not only what changed: the newest page of Live
  and of the open channel picks up such changes within about a minute (the server reads
  Alertmanager at most every 30 seconds). Older loaded occurrences show them when they
  next change, or after a relaunch.
- The app refreshes when the change stream says something changed (ADR 0019, below), and
  every 30 seconds while the stream is down, about every 2 minutes while it's live, with
  or without a window (`AppModel`, ADR 0013), when a list opens, and whenever it becomes
  active. A refresh reloads the
  channels and the all-channels feed, plus the selected channel's list, asking each for
  everything changed since a minute before its newest known `lastEventAt`. The unread
  counts are made from the feed: `GET /api/channels` has no unread information (read state
  is the client's), so every refresh also pages the feed back to the read baseline, and to
  24 hours ago for the Live timeline, whichever is further, at most 2000 occurrences; past
  that, counts and timeline cover only the newest ones. It also loads every firing
  occurrence (`GET /api/occurrences?status=firing`), so the timeline shows an alert that
  started before the 24 hours and still fires. The server stamps `lastEventAt` before its
  transaction commits, so a change can appear after a later-stamped one; the overlap
  catches it, and merging by id makes it harmless.
- Read state (ADR 0002) is per server and stored in `UserDefaults`. It holds server
  times only, so the Mac's clock doesn't matter. Channel visits are keyed by
  `ChannelID`; visits stored before instances existed, keyed by name alone, are dropped
  on load (read marks and the last-visit marker are kept). An occurrence is read when the
  user has opened it at its current `lastEventAt`, or when its `lastEventAt` is at or
  before the baseline; a fire, resolve, reopen or resend after that makes it unread
  again. A resend (`lastEventKind` `resent`) is a repeat notification for an alert that
  still fires, recorded by the server at most once an hour; other repeats don't make it
  unread. A resent occurrence counts as unread in every badge, but shows a circular arrow
  instead of the unread dot (`UnreadMark`), a "Resent 14:05" pill in its header
  (`ResentPill`), "Resent" in its history, and a small circular arrow on the Live
  timeline at its last resend. The baseline is first set on the first refresh after
  unread counts arrived (also for a migrated stored state), to the newest `lastEventAt`
  on the server, so an existing backlog doesn't all show as unread. After each refresh
  whose feed reaches back to it (not stopped by the cap or by Live's own paging), it
  moves forward to just before the oldest unread occurrence, never past the newest loaded
  change minus the 60-second refresh overlap (so a late commit still counts as unread),
  and never back (`ReadState.advanceBaseline`). A change committed more than 60 seconds
  late, which the refresh would miss anyway, then counts as read. Read marks at or below
  the baseline are dropped, which can't change what is read: a mark only makes read what
  last changed at or below it, and the baseline covers all of that. So the backlog each
  launch pages through stays small and the stored read state doesn't grow without
  bound. "New since last visit" means a `lastEventAt`
  after the newest event the client had loaded when the app last went to the
  background.
- A channel's list and Live hide read occurrences by default, showing only new alerts and
  resends. An "Unread only" switch (`ListHeader`) sits in the toolbar in place of the
  window title, on the line of the list's name, and turns this off and on for each
  channel and for Live separately. The exceptions are stored in the read state
  (`ReadState.hidesRead`, a channel keyed by `ChannelID`). While hiding, a channel's list
  also takes the channel's unread occurrences from the all-channels feed, which holds
  every unread one, so it matches the sidebar count and needs no older pages: the "load
  older" row is hidden, in Live too. Where the feed and the channel's list hold different
  copies of an occurrence, the later `lastEventAt` wins. Opening an occurrence marks it
  read, so the one the user has open stays listed until they move on, also when hiding is
  turned off (`ReadState.shown`): a channel's selected occurrence, and in Live the card
  last clicked or shown from the timeline. Only opening a channel selects its first
  unread occurrence, never each later one. A resend lists it again. With nothing unread
  the list says "All caught up", with a button that shows read alerts again; Live's
  timeline stays beside it and always shows every alert. Badges are unchanged.
- Beside the switch, "Mark All as Read" (⇧⌘K) marks everything unread in the list read:
  what the list shows with unread only on, from the list and the all-channels feed
  (`ReadState.markAllRead`). That's the badge's set, plus the rare occurrence only the
  list has, or has newer: a change between a refresh's feed and list loads, or one past
  the feed's cap. Each occurrence is marked at the `lastEventAt` the client
  has loaded, never by moving a baseline to now, so whatever arrived after the last
  refresh, and any later resend, stays unread. It also lets go of the open alert (a
  channel's selection, Live's last clicked card), so with unread only on the list
  empties into "All caught up". There's no confirmation: read state is local, and a
  resend brings an alert back. It's disabled when nothing in the list is unread.
- Home (`GET /api/home`, `HomeView`, its state in `HomeModel`) shows each configured
  Alertmanager as a tile in an adaptive grid (`AlertmanagerTile`), with numbers from the
  Alertmanager itself, read by the server at most every 30 seconds (ADR 0010): its
  notifying alerts as a big total coloured by the worst severity present, or a green "All
  quiet"; a stacked severity bar and breakdown; what's silenced or inhibited; a heart for
  its Watchdog, and a second one labelled "IRM" for whether Grafana IRM receives its
  heartbeat (`AlertmanagerOverview.irm`, none without an IRM integration): green while it
  does, red while it doesn't, with "IRM missing the heartbeat since …" spelled out on the
  tile, grey when IRM was never read, dimmed when the latest read of IRM failed and the
  status is older. `IrmHeartbeat` in AchtungDomain has the tone, the texts and their
  durations; its status is either known, with when IRM was read, or unknown, and the
  mapping rejects a missing heartbeat without `since`, a last miss with one end, a known
  status never read and an unknown one that was. The tile also has a status dot for
  whether the server can read it (an unreachable one keeps its last numbers, dimmed; one
  never read says so) and, when delivery between it and Achtung broke, a capsule with the
  alerts missing in Achtung and those stale in it, in a popover. The domain's
  `AlertmanagerOverview.Status` is either reachable with its read, or unreachable with the
  error and its last read, if any; the mapping rejects anything else (a read there only in
  part, reachable but never read, unreachable without an error). Below the tiles: silences
  ending soon, the noisiest alerts of 24 hours and the longest firing, each a
  `FittedSection`: it shows as many rows as fit the height left under the tiles, measured
  from its own title and rows (`ListFit` in AchtungDomain does the arithmetic; stacked
  sections share the height, a short one passing on what it doesn't need), then "Show N
  more", which expands it and lets the page scroll. Never fewer than three rows, so a
  small window scrolls. It recomputes as the window resizes, collapses again once
  everything fits or when the user reloads Home (⌘R; the refresh every 30 seconds leaves
  an open list alone), and starts collapsed whenever Home appears. A future list on Home
  uses the same view. Rows with an occurrence open it in its channel, selected even when
  neither the channel's loaded pages nor the feed hold it
  (`InboxModel.shownOccurrences(revealing:)`), and let go when the user opens anything
  else. Home loads on its own, without waiting for the inbox's first refresh. It reloads
  every 30 seconds while the app is on screen, at once when it comes back, and on ⌘R.
- Clicking an Alertmanager's tile opens its detail in place of the tiles, as a page of its
  own without a sidebar row (`InboxPage.alertmanager`), so Home in the sidebar, Back or Esc
  returns to the tiles (`AlertmanagerDetailView`, `GET /api/alertmanagers/{instance}/alerts`, from the same
  read as its counts): the active alerts grouped by severity, most severe first, each with
  its summary, how long it has fired and a few key labels (`AlertmanagerAlert.keyLabels`,
  the rest in the help), then the silenced and inhibited ones, folded away; "All quiet"
  when nothing is active. A row with an occurrence in Achtung opens it in its channel; one
  without says "Not in Achtung". An instance the server no longer has says so. The mapping
  rejects impossible lists (reachable but never read, unreachable without an error, never
  read but listing alerts, a silence end on an alert that isn't silenced). Back or Esc
  returns to Home; the detail reloads every 30 seconds while on screen, at once when it
  comes back, and on ⌘R. A row's context menu, "Ignore Alerts Named “…”", adds its
  alertname to the ignored alert names. The header marks the listed alerts read, like a
  channel's (⇧⌘K; those with an occurrence the feed has unread), and silences alerts
  (`POST /api/alertmanagers/{instance}/silences`, ADR 0016), each with its own exact
  silence: active and inhibited rows have a checkbox, and each severity group a select-all
  box; the button reads "Silence N Selected…", or "Silence All…" for every active alert
  (inhibited ones notify nothing now, so only a selection includes them; silenced ones are
  changed or ended from their occurrence). It asks first ("Silence N alerts on … for 4h?
  They are muted for every receiver of this Alertmanager…"), then reloads, clears the
  selection, refreshes the inbox so the new silences show everywhere at once, and shows
  above the list what was silenced and, per alert, what wasn't and why. The mapping
  rejects a result with both or neither of an end and an error.
- Ignored alert names (`GET`/`PUT /api/settings/ignored-alerts`): alert names Home leaves
  out of each Alertmanager's counts, its detail and its delivery check, matched exactly
  on alertname. One list on the server, shared by every user (ADR 0002); channels and
  Live show those alerts as usual, and Watchdog's heart doesn't depend on it. Settings has
  an Ignored Alerts tab (`IgnoredAlertsSettings`) that edits it: add with the field
  (Return or Add), remove the selection with − or Delete. Each change saves the whole list
  at once (`IgnoredAlertsModel`), and shows the server's 400 below the field. A change
  reads the list first and waits for the change before it, so neither a name removed
  elsewhere nor one added a moment ago is lost; the server's answer, trimmed,
  deduplicated and sorted, is the list from then on. A saved change posts
  `ignoredAlertNamesChanged` with the server's URL, so Home and an open detail reload at
  once, and Settings shows a change made from a detail.
- Live's "All caught up" has a small pixel scene above it (`CoffeeBreak`): the icon's
  krysa at a table, sipping coffee every few seconds, an unused fire extinguisher in the
  corner. `CoffeeBreakScene` places the pixels for a moment in the loop, and the view
  draws them on a `Canvas`, one path per colour. It only moves while its window is key,
  through a `TimelineSchedule` that wakes 8 times a second while the mug moves, not at
  all while the krysa holds it at its mouth, 4 times a second otherwise, and once a
  second when the system asks for low frequency. With Reduce Motion, or in the
  background, it's a plain still `Canvas`, because even a paused
  `TimelineView(.animation)` keeps the window redrawing. A setting ("Animate even when
  Reduce Motion is on", `MotionSetting`, off by default) lets it move despite the
  system's Reduce Motion, for people who want it in Achtung only. Its colours are in
  `CoffeeBreakPalette`, Foundation only, which `macos/scripts/render-coffee-break.sh`
  shares to export the scene as GIFs (`macos/Icon/coffee-break/`), so they match the app.
- Notifications (ADR 0013): `AppModel` owns the server connection (`InboxModel`) and its
  30-second refresh for the app's lifetime; closing the last window leaves Achtung in the
  menu bar (`MenuBarMenu`: a bell with the unread, unsilenced critical count, the newest
  five, mark them read, pause notifications, Settings, Quit). After each refresh it asks
  `AlertNotificationState` in AchtungDomain which occurrences to announce: new, reopened
  or resent firings after the connection's baseline (the first refresh's newest event),
  of the severities picked in Settings' Notifications tab, not silenced, read or ignored
  (ADR 0011), each event once (a ledger). A reminder that came due (`lastEventKind`
  `reminded`, ADR 0025) notifies whatever those rules would leave out, firing or resolved,
  titled "Reminder: …". The baseline and the ledger are saved per
  server and restored on the next launch within a day, so what fired while Achtung was
  closed notifies then (ADR 0018). The alert whose detail is on screen in the active app
  gets no banner: the window tells `AppModel` which one it shows.
  `AlertNotifier` posts them, one each or one summary for more than three
  (`AlertNotificationPlan`), with Mark as Read and Silence 1h … 1w under Options (Mark
  All as Read on a summary). Its actions and clicks come back to `AppModel`, which uses
  `InboxModel`'s own read and silence paths and opens the window on the alert through
  `InboxModel.openRequest`. Reading an alert removes its delivered notification.
- Notification Routing (ADR 0031): a window of its own (`NotificationsView`), opened from
  the Window menu and the menu bar. `NotificationsModel` reads the three notification
  routes above at once, when the window opens and every 30 seconds while it is open; the
  sidebar has the destinations with a health dot (`DestinationHealth.state`), the routes
  in order with what they did in 7 days (`RouteActivity.verdict`), and the formats. A
  route reads as a sentence (`NotificationRoute.filters`), and an alert it would have
  posted opens in the main window. A destination is green only when cards went out and none
  failed or waits for a retry. When `editing` says the server can save, Edit starts a
  `RoutingEditor` on a `RoutingDraft` (AchtungDomain), a copy whose routes keep an id
  through reorders; each change is checked against the server 600 ms after the last one
  (`check` with the draft), and the route's latest alert previews as a card (`preview`,
  drawn by `NotificationCardPreview`). Review & Save shows the per-destination counts
  before and after and a diff of the file (`DiffLine`, folded like `git diff`) before the
  `PUT`; a conflict asks for a reload. The History section lists the versions; one opens
  as a diff against the routing in use and restores through the same review. A
  destination can be sent a test card.
- The change stream (ADR 0019): `AppModel` keeps the server's `GET /api/events` open
  (`ChangeStream`). `AchtungServer.followChanges` in AchtungAPI reads it with
  OpenAPIRuntime's Server-Sent Events decoder and reconnects when it ends, when
  `ChangeStreamSchedule` in AchtungDomain says: after the server's retry, doubling after
  repeated failures up to a minute. A stream that said `ready` before it ended is no
  failure (a gateway's request timeout). Waking or the network coming back reconnects at
  once. `ready` re-reads everything; changes gathered for 300 ms re-read their part
  through the usual routes: occurrences and silences the inbox (notifications come out of
  the same `AlertNotificationState` path), and any change Home and an Alertmanager's
  detail, through `.alertsChanged` and `.ignoredAlertNamesChanged`. The poll goes on,
  every 2 minutes while the stream is live, and shares one refresh at a time with the
  stream.
- In-app updates ([ADR 0021](adr/0021-in-app-updates.md), `Achtung/Updates/`): Sparkle
  2, pinned exactly in `project.yml`, reads the signed feed at
  `https://updates.achtunk8s.io/tip/appcast.xml` once a day and on "Check for Updates…"
  (app menu and menu bar menu), and installs only what the user accepts.
  `UpdateController`, made by `AchtungApp`, owns the updater, and creates it only when
  `UpdaterAvailability` (AchtungDomain) is `active`. It is off, and the menu item and
  Settings say why, in a Debug build or one with build number 0 (Xcode, `run.sh`, demo
  mode, previews, `check.sh`), in a build without the public key (`SUPublicEDKey`, from
  `ACHTUNG_UPDATE_PUBLIC_KEY` in `project.yml`), and when macOS runs the
  app translocated (its bundle path contains `/AppTranslocation/`, a downloaded copy not
  yet approved in place), where an update couldn't land: then the pill says so at launch,
  with the fix. `UpdateDriver` is Sparkle's user interface: with the main window on
  screen as a check begins it reports to `UpdateModel`, else Sparkle's standard dialogs
  show that check to its end. `UpdateModel` holds the `UpdateState` (idle, checking,
  available, downloading, extracting, installing, up to date, failed; changed by
  `UpdateEvent`s, both in AchtungDomain) and the one answer Sparkle waits for. The
  window's toolbar shows a pill while the state isn't idle (`UpdateToolbar`); its popover
  has the build's version, date and size, a link to the commits since the running build,
  and Install and Relaunch, Skip or Later. "Up to Date" goes away after 5 seconds. A feed
  or a download that fails its signature check is its own failure ("Update Rejected", red,
  no Try Again): with ad-hoc signing the EdDSA signature is the only protection, so that
  means tampering, not a hiccup (`UpdateFailure`, from the codes of Sparkle's error
  chain). Settings' General tab has "Check for updates automatically" and the version and
  build. `UpdateSimulator` (Debug only) plays the states without a feed:
  `macos/scripts/demo.sh -simulateUpdate available` (or `up-to-date`, `tampered-update`,
  `tampered-feed`, `failed`, `translocated`).
- The server address is a setting (Settings window, General tab). The app allows plain
  HTTP (ATS exception in the generated Info.plist): servers are self-hosted and protected
  by the operator's network; the device token travels in a header, so TLS is advised where
  that network isn't the operator's (ADR 0028).
- Sign-in (ADR 0028). `AchtungServer(baseURL:token:)` sends the token with every request,
  the change stream included, through `SignInMiddleware`, which turns any 401 into
  `ServerError.signedOut` (the spec declares 401 on the security scheme, not per route).
  `followChanges` stops on it with `.signedOut`. `AchtungServer.signedIn(at:)` reads the
  token for the server from `TokenStore`: a file only the user can read,
  `~/Library/Application Support/Achtung/tokens.json` (0600), per server URL. Not the
  Keychain: the app is ad-hoc signed, so the data-protection Keychain refuses it (it needs
  a team's entitlement) and a login-Keychain item is tied to the exact build, so every
  update would ask for the password; with a Developer ID it moves to the Keychain.
  `SignInState` (AchtungDomain) is the flow: unknown, not offered (an old server's 404),
  optional, signed in, or needed (first time, or signed out). `AppModel` asks `GET
  /api/me` on connect (`AppModel+SignIn.swift`); a 401 from it, a refresh or the stream
  makes it `needed`: the window shows `SignInView` instead of the inbox, and the poll,
  the stream and refreshes stop until a sign-in, so there's no error loop. `SignInForm`
  takes the code (`InviteCode.isComplete` enables Sign In) and the name, prefilled with
  the macOS account's full name; the device name is the Mac's. Signing in stores the token
  and connects again. Settings has an Account tab (`AccountSettings`): not offered,
  optional (the form, during the rollout), or signed in: name, this Mac, the person's
  devices with Revoke, Invite Someone and Add a Device (the code once, with Copy), and
  Sign Out of This Mac, which revokes this device on the server and forgets its token.
- Who did it: an event's `actor` (`Person`) shows under it in the history
  (`OccurrenceEvent.attribution`: "By Ada" for an action, "For Ada" for a reminder that
  came due), with a silence's end ("Until …"); Copy for Agent adds "by Ada". Demo mode:
  `demo-server.py` requires sign-in, accepts any well-formed token and any code of the
  right shape, and names everything Alex Example; `demo.sh` stores a demo token so the
  app starts signed in (`-signedOut`: the sign-in screen) and removes it at the end.
- Package dependencies enforce the layering. The compiler rejects imports a package
  hasn't declared.
- The domain and API packages must build on Linux, so they can't import AppKit or
  SwiftUI. Enforced by a SwiftLint custom rule (`macos/.swiftlint.yml`) and by a CI job
  that runs `swift test` for both packages on Linux.
