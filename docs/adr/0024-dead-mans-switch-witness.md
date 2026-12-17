# 0024: A dead man's switch witness outside the cluster

- Status: accepted
- Date: 2026-11-15

## Context

Achtung, its Alertmanagers and Grafana IRM's heartbeats (ADR 0012) all report that
something *fired*. Nothing reports that the cluster Achtung runs in, or the way out of
it, is gone: then nothing fires, and silence looks like health. The user wants a witness
outside that cluster that alerts when expected signals *stop*.

Three designs were weighed (the plan, `docs/plans/dead-mans-switch-and-agent-handover.md`
on the `plans` branch):

- **Grafana IRM heartbeats only.** One IRM integration with a heartbeat per check;
  senders ping its URL. Nothing to run. But it knows only "a URL was pinged within an
  interval": no payload, so it can't tell "Achtung is up but one cluster's alert path is
  broken", and everything hangs on one vendor.
- **A NATS JetStream quorum** in three failure domains, each check a key with a TTL whose
  expiry fires the alert. A node in the minority knows it is isolated, so one network
  blip can't false-alarm. It costs three machines to run and patch. Kept for later, if the
  witness ever carries more than heartbeats.
- **A Cloudflare Worker with a Durable Object per check.** Chosen.

Rejected outright: Kafka (no timers) and public synthetic probes (they can't reach an
internal-only Achtung, and a private probe inside the cluster defeats the point).

## Decision

- **The witness is a Cloudflare Worker, `witness/` in this repository**, a pnpm workspace
  package with its own `check`, CI job and deploy workflow, like the website. It shares
  nothing with the server at run time: it runs on Cloudflare, not in the cluster. One
  repository keeps the payload contract, the docs and the ADRs together.
- **One Durable Object per check**, addressed by the check's id, SQLite-backed (the only
  kind on the free plan). It stores one record: the last beat, the deadline, the open
  incident and the notifications not yet delivered. **The deadline is the object's
  alarm**: a beat moves it to now + interval + grace.
- **Outbound only.** Senders push beats to the witness; it never connects in. Senders
  talk to it directly, not through Achtung, so Achtung is one sender among others.
- **Beats are signed**: HMAC-SHA256 over `v1:<timestamp>:<check>:<body>` with the
  sender's secret, in `X-Witness-Signature`, the timestamp in `X-Witness-Timestamp`. The
  witness accepts a timestamp within 5 minutes of its clock. A sender has up to two
  secrets, current and previous, so one can be rotated without a missed beat.
- **A payload, versioned, judged on every beat** (the "deep heartbeat"). Version 1:
  `lastIngestAt` and, per Alertmanager instance, when its Watchdog last reached the
  sender. A check's rules (`watchdog` with a maximum age per named instance, `last-ingest`)
  fail an on-time beat, which alerts like a missed one. Unknown fields are dropped, so a
  sender can run ahead of the witness. Achtung doesn't send it yet: what it computes and
  how it signs is its own ADR.
- **Alerts go to a Grafana IRM webhook integration**, so paging and escalation stay in
  one place. One incident has one `alert_uid`, `achtung-witness:<check>:<when it began>`
  (for a missed beat, its deadline), sent with `state: alerting`, then `ok`. A check has
  one incident at a time: missing and failing are two reasons for the same one, and a
  change of reason (or of which rules fail) posts again into the same group.
- **Delivery is at-least-once.** A transition and its notification are stored together,
  before anything is sent; the alarm retries an undelivered one every minute, for as long
  as it takes. Marking a check missing twice for one deadline changes nothing, so the
  platform's alarm retries don't alert twice. The object handles one beat, arm or alarm at
  a time, so an alert and its resolve can't reach IRM in the wrong order.
- **The watcher is watched.** A cron trigger, every minute, beats a canary check through
  the same Durable Object code and reads it back, arms every configured check, and only
  then posts the witness's own heartbeat to IRM. A failure of any of that, an invalid
  configuration included, stops the heartbeat, and IRM, vendor-run and outside all our
  systems, reports the witness. So does an alert or resolve that IRM hasn't accepted for
  over 5 minutes (a wrong or revoked webhook URL): a witness that can't alert must not
  look healthy. A shorter IRM outage only retries.
- **The cron doesn't trust the alarms.** Arming a check gives it a first deadline when it
  was never beaten (a switch that armed itself only on the first beat would stay silent
  for a sender that was never set up), marks it missing when its deadline has passed
  though its alarm hasn't run, tries a waiting notification again, and sets a lost alarm
  again. If the platform's alarms are late or stop, checks still alert, at most a minute
  late.
- **A resolve is sent even when its alert never got through.** When a beat returns
  while the alert still waits (IRM was unreachable), the alert is dropped and the resolve
  sent. IRM may show a group that opens resolved. The other way, sending nothing, would
  leave a group open for ever whenever IRM did accept the alert but its answer was lost.
- **`GET /checks`**, with a bearer token, lists each check's state, last beat, deadline
  and payload. It is the read API a Home section will use (not built; it needs its own ADR
  and API change).
- **The configuration is Worker secrets**: the checks (id, sender, interval, grace,
  rules), the senders' secrets, the read token and the two IRM URLs. The repository is
  public, check ids name clusters and the IRM URLs hold tokens, so the committed
  configuration is only made-up examples. No UI.
- **Deployed by wrangler from GitHub Actions**, on a push to `main` that touches
  `witness/`, after its check. Terraform owns no part of it, as with the website's Worker
  (ADR 0020).

### Trust model

- A sender's secret can beat exactly the checks configured with that sender. It can't
  read anything or beat another sender's checks. A sender shared by several checks is one
  secret for all of them.
- Without a secret, an attacker can't keep a dead check alive. A captured beat (TLS
  would have to be broken first) can be replayed to its own check for at most 5 minutes.
  Replays aren't tracked beyond that window: rejecting a timestamp that doesn't advance
  would turn a sender's clock step into a false alarm.
- The read token reads every check's state and payload, and changes nothing.
- Whoever can deploy the Worker or set its secrets owns the witness: the Cloudflare
  account and this repository's `main`. So does Cloudflare. IRM's heartbeat catches a
  witness that stopped, not one that lies.
- The IRM URLs are credentials. Errors and logs name a status or an error class, never a
  URL, a secret or a response body.
- The beat routes are public and unauthenticated until the signature is checked: an
  unknown check answers 404, which tells a prober which check ids exist. Accepted: an id
  is not a secret, and a 401 for everything would hide a sender's typo from its operator.

## Consequences

- **Cost.** It fits Workers Free: a beat is one Worker request, one Durable Object request
  and two row writes; the cron adds one invocation and, per check, one object request a
  minute. Ten checks beating every minute use about 16,000 Worker requests, 32,000 object
  requests and 32,000 row writes a day, of 100,000 each. The free plan's limits are hard
  stops, not bills: past one, beats fail, the checks go missing and the witness's
  heartbeat stops, so it fails loudly. It also allows 10 ms of CPU per request, which
  signature checking and validation fit in but leave little room above; Workers Paid ($5
  a month) lifts both.
- **Missing is reported once.** After the alert is delivered, a missing check has no
  alarm and does nothing until a beat. Reminders and escalation are IRM's.
- **Duration is not a cost**: an object is billed while it runs or holds a request, not
  while it sits idle between beats, so a check costs a few milliseconds a minute. This
  is from Cloudflare's pricing page, not measured: look at the account's usage after the
  first day.
- **The first deploy is the push that lands this**: the workflow runs on any push to
  `main` that touches `witness/`. Until the Worker's secrets are set, it answers 500 on
  its public `workers.dev` address and its cron fails every minute. Harmless, but it is
  live from then on.
- **Up to a minute of slack**: a deadline is exact, but a first deadline and a lost alarm
  are set by the cron.
- **A check removed from the configuration** is forgotten when its alarm next runs. An
  alert it left open in IRM is not resolved.
- **The sender's clock matters**: more than 5 minutes off, and its beats are refused,
  which shows as a missing check.
- **One channel.** If IRM is down, alerts wait in the check and are retried; nobody is
  told meanwhile. A second, independent channel (ntfy, Pushover) is planned: it is sent
  from the same place as the IRM alert, and each channel then needs its own record of what
  was delivered.
- **Not built yet**: the senders, Achtung's deep heartbeat, and the switches on Home.
  Until a sender exists, a configured check alerts as missing, so `CHECKS` starts empty.
- `console.warn` and `console.error` are allowed in the witness (Biome's `noConsole`
  allows only those two there): a Worker's console is its log.
