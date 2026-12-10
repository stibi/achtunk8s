# 0028: Users, sign-in and who did it

- Status: proposed
- Date: 2026-11-22
- Supersedes, once accepted: [ADR 0002](0002-no-authentication.md); changes [ADR 0025](0025-remind-me.md)

## Context

ADR 0002 left out authentication and users: anyone who reaches the server reads every
alert and acts on it, and nobody knows who silenced an alert or set a reminder.
Reminders are everyone's, so one person's "remind me tomorrow" resurfaces the alert and
notifies every Mac (ADR 0025).

The user decided (2026-11-22):

- Identity lives on the server, not in the macOS client, so other clients (Windows,
  Linux, web, CLI) can sign in the same way over HTTP.
- Login is required: a client that isn't signed in gets nothing from the API.
- The features now: every action records who did it and the client shows it, and
  reminders are personal. Nothing else is per user yet.
- No OIDC yet, but it comes soon: the first sign-in method must need no external
  service, and OIDC must be a second method for the same user records.

The plan with the details, the comparison with other self-hosted tools and the rollout:
[`docs/plans/users-and-identity.md`](../plans/users-and-identity.md).

## Decision

- **Actors.** An `actors` table holds whoever can act, with a kind: `human` now; the
  handlers of ADR 0022 become the second kind. Sources and Achtung itself are not
  actors: an event without one was caused by a notification or by Achtung.
- **Devices sign in with a server-issued token.** A device enrols once with a one-time
  invite code, and gets a random token (`achtung_` + 32 bytes, base64url) that it keeps
  and sends as `Authorization: Bearer`. The macOS app keeps it in a file only the user can
  read: it is ad-hoc signed, so the data-protection Keychain refuses it, and a
  login-Keychain item would ask for the user's password after every update. With a
  Developer ID it moves to the Keychain. The server stores only
  its SHA-256, per device, with its name, creation, last use and revocation. OIDC will
  issue the same token after the provider's sign-in, and link the provider's subject to
  the actor in a table of its own.
- **Invite codes, from the CLI or a signed-in person.** The first person comes from
  `node src/admin.ts invite`, run in the server's container (`kubectl exec`). After that,
  anyone signed in can invite someone or add a device of their own. Codes are 80 random
  bits, single use, valid 24 hours, and void once the device that made them is revoked;
  the enrolment route is rate limited. No bootstrap
  secret, no open enrolment, no email.
- **The name is what the person types.** The macOS account's full name only prefills it.
- **Every client route needs a token**, including the change stream, whose open streams
  end within a keepalive of their device being revoked. Public: health, enrolment and
  ingest. **Ingest stays as it is** behind the operator's gateway; an ingest credential
  is a separate, later change.
- **`AUTH_REQUIRED`**, `true` by default. `false` exists for the rollout only: requests
  without a token are served anonymously, as before. A token that is unknown or revoked
  is refused either way.
- **Attribution.** `events.actor_id` records who did it. Silencing and ending a silence
  through Achtung become events (`silenced`, `silence_ended`), which don't move
  `lastEventAt`; the Alertmanager silence's `createdBy` names the person. Events in the
  API carry `actor: { id, name } | null`. Events from before keep no actor.
- **Reminders are personal** (changes ADR 0025). Each reminder belongs to the person who
  set it. Its pending time, its coming due and its notification are theirs only: the
  server reports the occurrence's `lastEventAt` and `lastEventKind` per viewer, so the
  occurrence resurfaces in that person's lists and nobody else's. Everyone sees the
  reminder in the history, with the name. Reminders from before, and any set anonymously
  during the rollout, stay everyone's and behave as ADR 0025 says.
- **No roles.** Everyone signed in can do everything, including inviting. Removing a
  person is revoking their devices.

## Consequences

- Reaching the server is no longer enough to read alerts or act. An open ingest still
  lets anyone who reaches it inject alerts. The metrics graphs of ADR 0026, which reasoned
  from no users, are behind sign-in like the rest of the app's API. Chat notifications
  (ADR 0030) read occurrences as nobody: a chat sees no one's reminders.
- Tokens travel in a header; without TLS between the client and the server they can be
  read on the wire. The server is still meant to sit behind a private gateway, and TLS
  in front of it is advised.
- `lastEventAt` is no longer the same for everyone: a viewer's own reminder that came due
  lifts it for them, in every answer that carries an occurrence or a channel. Lists page
  by the viewer's value, which costs a few extra rows per page.
- A deployment must create the first invite with the CLI before anyone can use the app.
- The enrolment limit is one window for all callers: someone who can reach the server can
  keep it full and hold up enrolments. Accepted behind a private gateway, where per-address
  limits would see only the gateway.
- The rollout is in order: clients first (they work with old servers), then the server
  with `AUTH_REQUIRED=false`, everyone signs in, then the default. The plan has the
  steps.
- The handler token of ADR 0023 is to become a credential of a handler actor in the same
  table, instead of `HANDLER_TOKENS`; that plan changes accordingly.
- Read state stays on each client. Server-side read state, assignment, presence and
  roles can attach to `actors` later; each needs its own decision.
- Rejected: identity from the macOS account (proves nothing, and only on macOS); a
  bootstrap secret that may create users (a permanent master key); first-come enrolment
  (an open door on every new install); passwords (to store, reset and rate limit, and
  OIDC replaces them soon); OIDC now (the user wants it small first); a token per person
  shared by their devices (one lost Mac would sign out every other).
