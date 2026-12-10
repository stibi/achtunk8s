# Plan: users, sign-in and "who did it"

Status: **built, uncommitted, for review** (2026-11-22), with
[ADR 0028](../adr/0028-users-and-sign-in.md) (proposed). Replaces ADR 0002 (no
authentication, no users). Built as phases 1 to 4 below; what changed against this plan
while building is marked *Built:*.

The user's decisions (2026-11-22): identity lives on the server, independent of the
client's OS; login is required; the features now are attribution ("who did it") and
personal reminders; no OIDC yet, but the model must take it as a second sign-in method
without new tables or a new client flow. Read state, assignment, presence, roles and
permissions are out of scope (section 9 says where they would fit).

What comparable self-hosted tools do, and what this plan takes from each:

| Tool | What it does | Taken |
|---|---|---|
| Tailscale | A device joins with a one-time auth key made by an admin; each device is listed and can be removed on its own. | Enrol a device with a one-time code; a token per device; list and revoke devices. |
| Gitea / Forgejo | `gitea admin user create` on the server makes the first admin; access tokens are random, shown once, stored hashed, with a recognisable prefix. | The first person comes from a CLI run on the server; tokens shown once, stored as a hash, prefixed for secret scanners. |
| Miniflux | `miniflux -create-admin` in the container makes the first user. | The CLI is run with `kubectl exec`, nothing else needed. |
| ntfy | `ntfy user add` in the container; tokens per user, listable, revocable, with last use. | Last used per device; the CLI lists people and devices. |
| Grafana service accounts | Machines get their own accounts with tokens, apart from people, in the same user model. | Handlers (ADR 0023) become actors of their own kind with the same tokens. |
| Grafana OnCall, Sentry | Actions in an alert group's timeline name who did them ("acknowledged by …"); invitations, not open sign-up. | Events name their actor; joining is by invitation only. |
| Gotify | Clients and applications each get their own token; deleting one cuts off that client only. | A token per device, never shared between devices. |

---

## 1. Bootstrap and enrolment

**Recommended: one-time invite codes**, made by a CLI in the server's container for the
first person, and by any signed-in person from the app after that.

- `kubectl exec deploy/achtung -- node src/admin.ts invite` prints a code such as
  `7KQ2-M9XD-4TPA-W3HN` (16 characters of Crockford base32, 80 bits), valid for 24 hours
  and once. The CLI talks to the database with the container's own `DATABASE_URL`; no
  secret, port or extra service is involved. `node src/admin.ts list` shows people and
  their devices (name, created, last used); `node src/admin.ts revoke <device>` revokes
  one.
- On the Mac, the sign-in screen asks for the server's address (prefilled from
  Settings), the code and the display name (prefilled with the macOS account's full
  name, which proves nothing; the person can change it). `POST /api/enrol` exchanges the
  code for a device token.
- A signed-in person can, in Settings → Account, **invite someone** (a code for a new
  person) or **add a device** (a code for another device of their own). Both are the
  same one-time code; the second kind carries the person it belongs to, and enrolling
  with it adds a device to that person instead of making a new one (the name entered is
  then not used; the answer says who signed in).
- There is no open door: without a valid, unused, unexpired code nobody can enrol, and
  making a code needs either the cluster (`kubectl exec`) or a signed-in device. No email.

Considered: a bootstrap secret in the server's config that may create users (one more
secret that stays valid forever, and anyone holding it can make people at any time; the
CLI needs none); a "first one to enrol becomes the admin" window (an open door on every
fresh install and after every database restore); invite links by email (needs an SMTP
server and its secret).

## 2. Data model

New tables (migration `0010`), all additive, existing rows unchanged:

```
actors       id (identity), kind enum actor_kind ('human'), name text,
             created_at
credentials  id (identity), actor_id → actors, name text (the device's name),
             token_hash text unique (SHA-256, hex), created_at, last_used_at,
             revoked_at (null while valid)
invites      id (identity), code_hash text unique, actor_id → actors (null: invites a
             new person; set: adds a device to that person), created_by → credentials
             (null: the CLI), created_at, expires_at, used_at, used_by → credentials
```

- An **actor** is whoever can act: a person now (`human`), a handler when ADR 0023 is
  reworked (section 8). Sources and Achtung itself are not rows: an event without an
  actor was caused by a notification, or by Achtung (its `cause`, or a reminder coming
  due). Existing events read exactly as before.
- A **credential** is one device's sign-in: what the client holds is a token issued by
  the server, however the person proved who they are. Revoking sets `revoked_at`; rows
  are kept for the audit trail. `last_used_at` is written at most once a minute per
  device.
- An invite made by a device dies with it: enrolment accepts a code only while the
  device that made it is valid, so revoking a device (or every device of a person) also
  voids the codes it handed out. `admin.ts list` shows the pending invites.
- **OIDC later** adds one table, `actor_identities (actor_id, issuer, subject, unique
  (issuer, subject))`, and a sign-in route that, after the provider's redirect, finds or
  creates the actor and issues the same device token. The tables above and the client's
  token handling stay. An invite could then be "link your OIDC login" instead of a code.

Where the actor is recorded: `events.actor_id` (null: not a person, or recorded before
users existed). Every mutating route, and what it records:

| Route | Records |
|---|---|
| `POST /ingest/…` | events with no actor (the source) |
| `POST /api/occurrences/{id}/silence` | **new** `silenced` event with the end and the actor; the Alertmanager silence's `createdBy` is the person's name ("Ada Example via Achtung") |
| `DELETE /api/occurrences/{id}/silence` | **new** `silence_ended` event with the actor |
| `POST /api/alertmanagers/{instance}/silences` | `createdBy` as above; a `silenced` event on each of those alerts' occurrences in Achtung |
| `PUT` / `DELETE /api/occurrences/{id}/reminder` | `reminder_set` / `reminder_cancelled` with the actor |
| the reminder sweep | `reminded` with the reminder's owner as the actor |
| `PUT /api/settings/ignored-alerts` | no event (not about an occurrence): an audit log line with the actor |
| the reconciler | `resolved` with cause `vanished`, no actor |

There is no acknowledge, resolve or mark-read route on the server (read state is the
client's, ADR 0002), so nothing else to attribute. `silenced` and `silence_ended` are not
news: like `reminder_set` they leave `lastEventAt` alone.

## 3. API

- Every `/api/` route takes `Authorization: Bearer achtung_<43 characters>`. The token is
  never in a URL (SSE included: `URLSession` sets headers on the stream).
- **Public**: `/healthz`, `/readyz`, `POST /api/enrol`, and **ingest**. Ingest stays as
  it is (recommended): Alertmanager can't sign in like a person, the running integration
  keeps working unchanged, and ingest's exposure is the gateway's job as before. An
  ingest credential is a later, separate change: Alertmanager's `webhook_config` takes
  `http_config.authorization`, so a per-instance ingest token of the same credentials
  model fits without breaking anything, turned on per instance.
- `AUTH_REQUIRED` (default `true`): with it, a request without a token gets 401. Set to
  `false` only for the rollout: a request without a token is served as before, an
  anonymous viewer. A request with a token that is unknown or revoked is a 401 in both
  modes, so a client always learns that it has been signed out. 401s carry
  `WWW-Authenticate: Bearer` and `{ "error": … }`.
- `POST /api/enrol` `{ code, name, deviceName }` → `{ token, me }`. 400 for a code that is
  wrong, used or expired (one message for all three), 429 when rate limited.
- `GET /api/me` → `{ signIn: "optional" | "required", me: { actor: { id, name }, device:
  { id, name, createdAt, lastUsedAt } } | null }`. `me` is null only for an anonymous
  request while `AUTH_REQUIRED=false`; with sign-in required, a request without a token
  is a 401 like any other. So the client tells three servers apart: 404 (no sign-in at
  all: an old server), 200 with `me: null` (sign-in offered: Settings shows Sign In and
  nothing else changes), 401 (sign-in needed: the sign-in screen).
- `GET /api/me/devices` → this person's valid devices, the current one marked.
- `DELETE /api/me/devices/{id}` revokes one of them; on the current one it is signing out.
- `POST /api/invites` `{ kind: "person" | "device" }` → `{ code, expiresAt }`.
- `GET /api/events` (ADR 0019) needs the token like any route. The stream keeps its
  device's id and reads that device by id at every keepalive (20 s): revoked, the stream
  ends, and the reconnect gets 401. A stream opened anonymously while sign-in was
  optional ends with the restart that makes it required.
- Events gain `actor: { id, name } | null` and the kinds `silenced` (with
  `silencedUntil`) and `silence_ended`.
- The OpenAPI document declares a bearer security scheme for the client routes and
  `security: []` on the public ones. 401 is documented on the scheme, not per route, so
  the generated client's per-route answers don't change; `AchtungAPI` maps an
  undocumented 401 to `ServerError.signedOut` in one place.
- `api/openapi.yaml` regenerated; `macos/scripts/demo-server.py` serves the new routes,
  accepts any token and signs anyone in with any code.

## 4. Reminders become personal

- `reminders` gets `actor_id` (null: everyone's) and one row per occurrence **and** actor.
  Existing reminders keep `actor_id` null: they stay everyone's, as ADR 0025 made them,
  and come due for everyone. Whoever next sets or cancels one makes it theirs or removes
  it. An anonymous request during the rollout also makes an everyone's reminder.
- One reminder per occurrence and owner: `unique nulls not distinct (occurrence_id,
  actor_id)`, so also at most one everyone's reminder per occurrence.
- An occurrence's `remindAt` is the earlier of the viewer's own reminder and an
  everyone's one. Setting a reminder as a person replaces their own and deletes an
  everyone's one in the same transaction (it is theirs now); cancelling deletes both.
- A personal reminder coming due records `reminded` with its owner, and resurfaces the
  occurrence **for its owner only**: for that viewer, the server reports the occurrence's
  `lastEventAt` as the due time and `lastEventKind` as `reminded`, and lists it in that
  order. Everyone else sees the shared `lastEventAt`, unchanged. So the client's unread
  marks, order and notifications work as they do (ADR 0025), for the owner only, and
  any other client (Windows, web) gets the same without extra calls. An everyone's
  reminder moves the shared `lastEventAt`, as before.
- **Others see that someone has a reminder in the history** ("Reminder set by Ada for
  08:00", "Reminder for Ada"): history is shared and attribution is the point. The
  pending marker, the pill and the notification are only the owner's. Recommended,
  because a colleague's "I'll look at it tomorrow" is useful context, and showing it in
  the history costs nothing.

How lists keep their order. For a viewer, an occurrence's `lastEventAt` is
`greatest(shared, the viewer's latest reminded event on it)`, and its `lastEventKind` is
`reminded` when that event is the later one. "Lifted" are the occurrences where it is:
the viewer's reminders that came due after the occurrence's last shared news. A page:

1. Find the viewer's lifted occurrences, with their lifted time. *Built:* the partial
   index is `events_actor` on `(actor_id, occurrence_id) where actor_id is not null`, not
   one on `reminded` events: a migration can't name an enum value added in the same
   transaction (an old database migrates in one), and an index condition can't cast it.
2. Read the usual index range below the cursor (shared order, with the status, channel
   and search filters) for `limit + 1 + k` rows, k the number lifted.
3. Read the lifted occurrences themselves, with the same filters.
4. Merge by id, compute each one's value for the viewer, drop those at or above the
   cursor, sort by `(lastEventAt, id)` descending, take `limit + 1`.

The cursor carries the viewer's value, so a lifted occurrence is listed once, at its
lifted place; at its shared place it is above the cursor and dropped. Step 2 reads k more
because at most k of its rows can be lifted away. The lifted set only holds occurrences
with no shared news since the reminder came due, so it stays small; the partial index
grows with every personal reminder ever due, which is fine at this scale.

Every read that returns an occurrence goes through the one select that applies the
viewer (lists, search, detail, other occurrences, Home's lists, the silence and reminder
answers), so no answer sends back the shared value and moves an occurrence backwards in
the client's merge. `GET /api/channels`' `lastEventAt` is per viewer too (the newest of
its occurrences' values for the viewer): the client uses it for the sidebar's "new"
dot, the last visit and the read baseline.

## 5. Client (macOS)

- `AchtungServer(baseURL:token:)` adds the header through an OpenAPIRuntime middleware;
  every route and the change stream use it. `ServerError.signedOut` for 401.
- `AchtungDomain` gets `Actor`, `Account` (me and devices), `EnrolmentCode` (normalises
  what is typed: case, spaces, dashes) and `SignInState` (signed out, signing in, signed
  in, revoked): the flow, platform-free, so another client can copy it. *Built:* `Person`
  (Swift's standard library has an `Actor`), `Device`, `SignedInAs`, `ServerAccount`,
  `InviteCode` (only whether a code is complete; the server normalises it), `Invitation`,
  and `SignInState`: unknown, not offered, optional, signed in, needed (first time or
  signed out).
- The token is kept per server, never in `UserDefaults`. *Built:* not in the Keychain
  but in `~/Library/Application Support/Achtung/tokens.json`, mode 0600 (`TokenStore`).
  The app is ad-hoc signed: on the Mac mini the data-protection Keychain refused an
  ad-hoc binary (`errSecMissingEntitlement`), and a login-Keychain item's access list
  names the exact build, so each update (daily) would ask for the user's password. With a
  Developer ID the store moves to the data-protection Keychain; nothing else changes.
- **Sign-in screen** in the main window when the server answers 401: the server's
  address (the Settings value), the code, the name, Sign In. A revoked token shows
  "This Mac was signed out", and the same screen; the client stops polling and the stream
  until signed in (no error loop). A server too old to have sign-in (404 on `/api/me`)
  works as before.
- **Settings → Account**: name, this device, other devices (revoke), Sign Out, Invite
  Someone, Add a Device (shows the code once with Copy). During the rollout, with
  `AUTH_REQUIRED=false`, this is where a Mac signs in.
- **Who did it**: the history shows "Silenced until 18:00 by Ada", "Reminder set by Ada
  for …", "Reminder for Ada". Copy for Agent includes the names.
- **Reminders as mine**: the server's answers do it (section 4); the client's unread
  marks, order, dots and notifications follow `lastEventAt` as before.
- **Demo mode** keeps working without a real sign-in. *Built:* the demo server requires
  sign-in and accepts any well-formed token and any code of the right shape; `demo.sh`
  stores a demo token for its address, so the app starts signed in, and removes it at the
  end; `demo.sh -signedOut` shows the sign-in screen.

## 6. Security basics

- Tokens: 32 random bytes (`crypto.randomBytes`), base64url, prefix `achtung_` (secret
  scanners recognise it). Stored as SHA-256: a random 256-bit token needs no slow hash or
  salt, and a lookup by hash reveals nothing a timing attack could use. Invite codes: 80
  random bits, SHA-256, single use, 24 hours, and their endpoint rate limited.
- Constant-time comparison where a secret is compared in memory (none now; the lookup is
  by hash). Tokens never in logs, URLs or any response but the enrolment's.
- `POST /api/enrol` is limited to 30 attempts a minute in all; over it, 429. One limit
  for every caller: behind the gateway every request comes from its address, and with
  80-bit single-use codes the limit is against floods, not guessing. In memory, so per
  replica, like the change stream. Accepted trade-off: someone who reaches the endpoint
  can keep it at its limit and so hold up real enrolments for as long as they keep at it.
  Behind a private gateway that is someone inside already; per-address limits don't help
  there, as every request comes from the gateway.
- With sign-in required and nobody enrolled yet, the server logs at startup how to make
  the first invite.
- Audit log (pino, `info`): enrolled (actor, device, invite, address), invite created (by
  whom, kind), device revoked (by whom), ignored alert names changed (by whom), rejected
  enrolments (`warn`, address only). Who did what to an alert is in its events.
- What login adds: nobody who merely reaches the server reads alerts or acts; every
  action has a name; a lost Mac is cut off by revoking its device. What it doesn't:
  ingest stays open (section 3); tokens cross the operator's network in the clear where
  there is no TLS, so the server is still expected behind a private gateway, and TLS in
  front of it is advised; anyone signed in can do everything (no roles).

## 7. Rollout

The client publishes itself on every push to `main` touching `macos/` or the spec; the
server is deployed by the user from the iac repo whenever they choose.

The client and the server each stay compatible: the new client against the old server
gets no 401 and no `/api/me` (404), so it works as today and Settings says the server has
no sign-in; the new server with `AUTH_REQUIRED=false` serves the old client as before.
Only `AUTH_REQUIRED=true` (the default) needs signed-in clients.

Steps for the user:

1. Land all phases on `main`. **Don't deploy the server before that.** Installed clients
   update themselves; nothing changes yet.
2. Check every Mac runs the new build (Settings → General shows the build; or "Check for
   Updates…"). An older client can't read an alert's history once the server records
   the new event kinds (`silenced`, `silence_ended`).
3. In the iac repo, set `AUTH_REQUIRED=false` on the Achtung deployment **in the same
   change** that moves the server image to this version. Deploy. The server logs a
   warning at startup while sign-in is optional.
4. `kubectl exec deploy/achtung -- node src/admin.ts invite` → a code. On your Mac:
   Settings → Account → Sign In, enter the code. Each other Mac: from Settings → Account
   → Add a Device on a signed-in one (or another `invite` for a colleague).
5. `kubectl exec deploy/achtung -- node src/admin.ts list`: every Mac in use shows a
   recent "last used".
6. Remove `AUTH_REQUIRED` (the default is `true`). Deploy. A Mac not signed in shows the
   sign-in screen.

Rolling back the server image after step 3 is safe: the migration only adds tables and
nullable columns, and the old server ignores them.

## 8. Handlers (ADR 0022, ADR 0023): one model for credentials

The handover plan's `HANDLER_TOKENS` (handler id → token, in an environment secret)
becomes a second kind of actor:

- `actor_kind` gains `handler`; a handler is an actor whose name is the handler id,
  unique among handlers (a partial unique index on `name` where `kind = 'handler'`). Its
  token is a credential like a device's: issued by `node src/admin.ts handler <id>`
  (prints the token once), stored hashed, listed and revoked the same way. No
  `HANDLER_TOKENS`, no restart to add or rotate one.
- The handler routes check the same bearer token, and that its actor is the handler the
  path names (403 otherwise). The auth hook checks the actor's kind against the route
  group: a handler's token on a client route (reading alerts, silencing, inviting) is a
  403, and a person's on a handler route too. Handler routes require the token always,
  as the client routes do: that reverses ADR 0023's rejection of "a token required
  always"; the demo and the SDK's fake server (`achtung-handover dev`) accept any token,
  so a first try still needs no secret.
- A handover records the person who pressed the button (`requested_by → actors`), and a
  result the handler's actor, so the history says "Investigated by herdr-agent, asked by
  Ada". The plan's "Not recorded: who pressed the button" goes.
- The claim token of ADR 0022 stays as it is: it fences one handover, it isn't an
  identity.
- Order: this ADR lands first, so ADR 0023 never builds `HANDLER_TOKENS` and needs no
  migration from it. Its "restart to add or rotate" consequence goes.
- What `plugin-sdk-plan` must change: ADR 0023's Decision (env tokens, "open when unset",
  "only handlers"), the config in `config.ts`, the handler token tests, and the plan's
  sections on authentication; creating and cancelling handovers become signed-in actions,
  which closes the points ADR 0023 left open.

## 9. Later

- **OIDC**: section 2. The client opens the provider's page with
  `ASWebAuthenticationSession` and receives the same token.
- **Read state on the server**: a `reads (actor_id, occurrence_id, last_event_at)`
  table; the client's `ReadState` syncs to it.
- **Assignment**: `occurrences.assignee_id → actors`, with `assigned`/`unassigned` events.
- **Presence**: from `credentials.last_used_at` or open change streams per actor.
- **Roles**: `actors.role`, checked in the one auth hook; the first person from the CLI
  is an admin.
- **Renaming yourself**, removing a person: small routes on `actors`; for now the CLI
  revokes devices.

## 10. Phases

Each leaves `main` releasable: the client it publishes works with the server deployed
before it.

| # | What | Server | Client | Public face |
|---|---|---|---|---|
| 1 | Identity and sign-in | tables, `AUTH_REQUIRED`, the auth hook, enrol, me, devices, invites, the CLI, the stream's check | the bearer middleware, `signedOut`, the token store, the sign-in screen, 401 handling, Settings → Account, demo mode | architecture, AGENTS.md's rule, ADR |
| 2 | Who did it | `events.actor_id`, `silenced` and `silence_ended`, `createdBy`, audit lines | `Actor`, the new kinds, names in the history and Copy for Agent | architecture |
| 3 | Personal reminders | `reminders.actor_id`, per-viewer `remindAt`, `lastEventAt` and channel `lastEventAt` | none needed | architecture, ADR 0025's note |
| 4 | Public face | — | — | README, website, shots |

The client's sign-in is in phase 1, with the server side, so no published client meets a
server that requires a sign-in it can't do. Its client works with an old server (404 on
`/api/me`: no sign-in, as today).
