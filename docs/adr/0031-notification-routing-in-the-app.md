# 0031: Edit notification routing in the app

- Status: proposed
- Date: 2026-12-13
- Changes, once accepted: [ADR 0030](0030-teams-notifications.md) (where routes and formats
  live, and what an invalid config does)

## Context

ADR 0030 posts alerts to Teams channels. Its routes and formats are JSON in the
`NOTIFICATIONS` environment variable. Running it for real showed what that costs:

- Every routing change is a commit to the deployment repository, a Flux reconcile and a
  pod restart, because an environment variable is read only at start.
- Whoever writes the route guesses label values and only finds out it matched too much or
  nothing at all once alerts arrive.
- A typo stops the server at start, and the inbox with it.

The user decided (2026-12-13):

- Routing is edited in the macOS app. There is no web UI.
- The config stays a readable file that a Kubernetes ConfigMap holds, and the app reads and
  saves it.
- Everybody who is signed in may edit it; there are no roles yet (ADR 0028).
- Git is not the record of the live config for now. Git integration and config history can
  come later.

## Decision

### The file

- **YAML in a file, set by `NOTIFICATIONS_FILE`.** The deployment mounts a ConfigMap key
  there. The content is ADR 0030's `NOTIFICATIONS` document, written as YAML (JSON is valid
  YAML, so the current value works as it is). Routes gain two optional fields for the app:
  `name` (shown in the list; without it the app describes the route) and `enabled`
  (default true; a route turned off is kept but never matches).
- **The server writes the file in one canonical form.** Comments are not kept, so a note
  about a route belongs in its `name`.
- **`NOTIFICATIONS` stays** for a deployment without the file, read-only in the app. Both
  set is a config error.
- **Destinations don't move.** Webhook URLs stay in `NOTIFICATION_DESTINATIONS`, from a
  secret. The app shows a destination's id and its health, never its URL, and adding one
  still means the secret.

### Reloading

- **The server reloads the file when it changes.** It reads the file every 10 seconds and
  compares its hash; the kubelet swaps a mounted ConfigMap through a symlink, which file
  watchers miss. A change applies to events from then on, as ADR 0030 says for a restart.
- **An invalid file never stops the server** (changes ADR 0030). At start the server runs
  without routes; on reload it keeps the last good config. Either way it logs the field and
  the reason at error, and the app shows them. ADR 0030 stopped the server because a
  restart was the only way to change routing; now the inbox matters more than one bad
  edit.

### Saving from the app

- **The server writes the ConfigMap, the app never talks to Kubernetes.** The server checks
  the new config exactly as at start, then patches the ConfigMap named by
  `NOTIFICATIONS_CONFIGMAP` (in its own namespace) through the Kubernetes API with its
  service account. It applies the new config in memory at once rather than waiting for
  the kubelet to update the file.
- **Optimistic locking.** A save names the version it was based on (the ConfigMap's
  `resourceVersion`). If someone saved in between, it fails with 409 and the app reloads,
  so a second save never overwrites the first.
- **Without `NOTIFICATIONS_CONFIGMAP`** (outside Kubernetes, or with `NOTIFICATIONS`) the app
  shows the config read-only, saying why.
- **A change made outside waits for the server.** While the ConfigMap holds something other
  than the file the server uses (someone edited it, and the kubelet hasn't caught up), the
  config isn't editable, so nobody saves over a change they haven't seen. An invalid file
  is the exception: the app may fix it.
- **Flux creates the ConfigMap once.** It carries
  `kustomize.toolkit.fluxcd.io/ssa: IfNotPresent`, so Flux seeds it from git and never
  reverts the app's edits. The git copy is the starting point, not the live config.
- **Every save is recorded** in a `notification_config_versions` table: the YAML, who saved
  it (`request.viewer`, or nobody when `AUTH_REQUIRED=false`) and when. The app lists the
  history, shows a version against the current one and restores it (a restore is a new
  save). A config changed outside the app (by hand or by Flux) is recorded when the
  server first sees it, without an actor.

### The API

Client routes, so they need a device token (ADR 0028). None returns a webhook URL.

- `GET /api/notifications/config`: the config, its version, where it comes from (`file`,
  `env`, none), whether it can be saved and why not, and the current error if the file is
  invalid. Whether it can be saved and its version are in `editing`; the file's text,
  as the server reads it, is in `yaml`.
- `PUT /api/notifications/config`: the new config and the version it is based on, either
  as routes and formats in the shape `GET` returns or as the file's YAML. 422 with the
  field and the reason, 409 on a conflict, 403 when it can't be saved, 502 when
  Kubernetes refuses.
- `POST /api/notifications/check`: a config to try without saving (either shape), or none
  for the one in use. 422 when it wouldn't load; else the file a save would write (`yaml`,
  for a draft) and, per route and per destination, the
  alerts it would have sent in the last 7 days: the count, how many an earlier route took,
  and the latest few occurrences. It replays the matcher over the
  `fired` and `reopened` events of those days, with ADR 0030's rule that the first
  matching route decides per destination.
- `POST /api/notifications/preview`: what a format puts on the card for a given
  occurrence, firing or resolved: the state, severity, title, subject, summary, text,
  facts, links and labels that `notify:preview` builds its card from. The app draws them
  natively; Adaptive Card JSON would need a renderer. A draft's formats may come with it,
  so an unsaved format previews too.
- `GET /api/notifications/destinations`: each destination's id and kind, its last post and
  outcome, its sent, failed, skipped and given-up counts in 24 hours, and whether it is
  held by `Retry-After` or pacing.
- `POST /api/notifications/destinations/{id}/test`: posts a card for a made-up alert, marked
  as a test and naming who sent it, to that destination. It counts against the
  destination's pacing; 409 while the destination is held, 502 with the outcome when the
  post fails (never the URL).
- `GET /api/notifications/labels`: label names and their most frequent values over the last
  7 days, for autocomplete.
- `GET /api/notifications/config/versions` and `…/versions/{id}`: the history.

### The app

A Notification Routing window, opened from the menu bar and the app's Window menu (Settings
already has a Notifications section, for the Mac's own banners):

- **A sidebar** of destinations (with a health dot and the last post), routes in their
  order, formats and the history.
- **A route reads as a sentence**: "Send alerts that arrive at *onprem / legal-machine*
  and *severity is critical* to *teams-test* as a *default* card". Editing keeps the
  sentence, with a field, checkbox or menu in place of each part; label names and values
  come from `labels`. Edit in the toolbar starts on a copy, nothing changes until it is
  saved. Routes reorder by drag, turn off with a switch, and are added, duplicated (off)
  and deleted in the sidebar.
- **What it would have sent** sits under the route while it is edited (from `check`): the
  count over 7 days and the latest alerts, so a route that is too wide or never matches
  shows before it is saved.
- **The card preview** of the latest matching alert (from `preview`).
- **Review before saving**: the YAML diff and how each destination's weekly count changes.
- **Edit as YAML…** edits the same file directly, with the same checks and review.
- **"Send Alerts Like This to…"** in an alert's context menu (and the command palette, for
  the open alert) opens a new route filled in with the alert's instance, channel and
  alertname, on and sending to the first destination; it isn't daily use, so it has no
  button of its own. The route is saved through the same review.
- **Send a test card** to a destination, after a confirmation.

## Consequences

- **The public API grows** (the routes above), so a client release goes with it. The
  macOS part builds only on macOS; CI is its gate.
- **New schema:** the `notification_config_versions` table and its migration.
- **The deployment changes:** a ConfigMap mounted at `NOTIFICATIONS_FILE`, a Role that may
  `get` and `patch` that one ConfigMap (`resourceNames`), and the service account token
  mounted. The current `NOTIFICATIONS` value moves into the ConfigMap.
- **Anyone signed in can change where alerts go, or stop them.** That is the user's choice
  for now; the history shows who did it. Roles are a later decision.
- **Git no longer shows the live routes.** The history in Achtung does, and its YAML can be
  pasted into git by hand until git integration exists.
- **A route can be wrong for up to a save.** `check` makes that visible, and a restore
  undoes it.
- **Build order**, each step useful alone: (1, done) the file and reloading, no app change;
  (2, done) the read-only API and window: destinations, routes, `check` counts; (3a, done)
  the server's saving, history, `check` of a draft and `labels`; (3b, done) the app's
  editor and history, with `preview` and the test card; (4, done) "Send Alerts Like This to…".
