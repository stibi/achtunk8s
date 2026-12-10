# 0030: Notifications to Microsoft Teams channels

- Status: proposed
- Date: 2026-12-10

## Context

Achtung is the inbox. Some people who need to hear about an alert don't use the app,
such as a team that owns one service, a manager, or someone without a Mac. For them a
Teams channel is still where news goes. Today the post comes from Alertmanager, and it is
bad:

- `msteamsv2_configs` (Alertmanager 0.28+) sends **one card per group**.
- The card has two TextBlocks: a title like `[FIRING:3] KubePodCrashLooping payments (…)`
  and a dump of every alert's labels and annotations.
- Its `# Alerts Firing` headers aren't Adaptive Card markdown, so they show as literal text.
- Its colour reflects the state, never the severity. It has no facts, no buttons and no
  summary (alertmanager#4319: the notification reads "… Card").
- Every `repeat_interval` posts the whole group again, and a resolve is another card that
  looks almost the same.
- Templating means Go templates in a YAML string.
- prometheus-msteams (a proxy with sprig templates) colours by severity and adds facts,
  but it is the same model: one card per group, built from a template you have to debug.

Achtung knows what Alertmanager's notifier doesn't:

- each alert's identity and occurrences (ADR 0007);
- whether a notification is news or a repeat (ADR 0009);
- that a resolve belongs to a firing it has seen;
- how often the alert fired lately;
- whether it is silenced (ADR 0008);
- a resolve that never came (ADR 0014).

### What a Teams webhook is today (checked 2026-12-10)

- **Office 365 connector webhooks are gone.** That means the "Incoming Webhook" and
  `*.webhook.office.com/webhookb2/…` URLs. New ones have been blocked since August 2024,
  and existing ones stopped working in May 2026
  ([add-incoming-webhook](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook),
  [retirement post](https://devblogs.microsoft.com/microsoft365dev/retirement-of-office-365-connectors-within-microsoft-teams/)).
- **What's left is a Workflows (Power Automate) webhook.** It comes from the template
  "Send webhook alerts to a channel". Its URL today looks like
  `https://<env>.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/…`.
  The older `prod-NN.<region>.logic.azure.com` URLs were retired in November 2025.
- **What a Workflows webhook accepts.** It takes
  `{"type":"message","attachments":[{"contentType":"application/vnd.microsoft.card.adaptive","contentUrl":null,"content":<card>}]}`,
  and MessageCard too ([Teams connector](https://learn.microsoft.com/en-us/connectors/teams/)).
- **A 202 doesn't mean the card was posted.** The webhook answers **202** once the flow
  has accepted the request. A step that fails later still returns 202, and only the flow's
  run history shows it.
- **Who posts it.** The flow posts as the Flow bot or as its owner. The flow belongs to a
  user, so it can become orphaned.
- **Cards** ([cards reference](https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/cards-reference),
  [format](https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/cards-format)):
  - **Version.** Teams supports Adaptive Cards up to 1.6, but cards above 1.3 have been
    reported to fail through Workflows, and Alertmanager uses 1.2.
  - **Markdown.** It works in TextBlock and facts: bold, italic, lists, links. Headers,
    tables and HTML don't.
  - **Plain text.** RichTextBlock's TextRun is plain text by the spec. Backslash escapes
    are undocumented and show literally on mobile.
  - **Dates.** `{{DATE()}}`/`{{TIME()}}` in a TextBlock show a time in the reader's time zone.
  - **Width.** `msteams.width: "Full"` is documented, but Microsoft staff say it is ignored
    for webhook posts in channels.
  - **Actions.** Action.OpenUrl, ShowCard and ToggleVisibility work. Submit doesn't, and
    Execute needs a bot.
  - **Mentions.** Webhook cards can @mention users by Entra ID or UPN.
- **Limits.**
  - **Size.** About 28 KB per message.
  - **Old connectors.** They were limited to 4 requests per second (60 per 30 s, 1800 a
    day) and answered a throttle with a **200** whose body says "HTTP error 429"
    ([connectors-using](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/connectors-using)).
  - **Workflows.** Power Automate limits per flow and licence: trigger calls per
    5 minutes and requests per day. The Teams action allows 25 Flow-bot posts per
    connection per 5 minutes. A flow throttled for 14 days is turned off
    ([limits](https://learn.microsoft.com/en-us/power-automate/limits-and-config)).
- **Webhooks can't edit or delete.** A webhook only posts. It returns no message id, so
  nothing it posted can be edited or deleted. That needs a bot (or a flow with
  its own steps).

## Decision

### The position

Achtung stays the inbox. It may also post **a few good notifications** to a chat for
people who aren't in the app:

- one card per occurrence when it fires;
- one card when it resolves, sent only where its firing went;
- nothing for a repeat;
- by choice, a reminder when Alertmanager resends after an hour of quiet.

Teams' throttling is still why a channel makes a poor inbox. A few cards per incident
stay well within it. The README's argument doesn't change: the channel is a notice
board, the inbox is Achtung.

The PoC builds:

- one card per occurrence;
- a resolve card, posted only where its firing went, that says how long it fired;
- "fired 5× in 24 h": the alert's `fired` and `reopened` events in the 24 hours up to this
  one, over all of its occurrences (its identity, ADR 0007).

Silenced and inhibited alerts post nothing, because Alertmanager sends Achtung nothing for
them.

Left out of the PoC:
- **A check at send time for a silence made after the event.** That window lasts seconds.
  The check would tie the sweep to the silences cache and its failure states.
- **Posting Achtung's own resolve of an alert gone from Alertmanager (ADR 0014).** An
  Alertmanager that lost its state would post a wave of false resolves, then a wave of
  firings, to people who can't check the app. The catch: the resolve of an alert that was
  silenced before it ended never reaches Teams.
- **An "Open in Achtung" button.** The macOS client has no URL scheme yet.

Later, with a bot: editing the firing card in place when the alert resolves, digests, and
buttons that act (silence, acknowledge).

### Destinations: a secret of their own

`NOTIFICATION_DESTINATIONS`, JSON in an environment variable set from a secret:

```json
{ "platform-team": { "kind": "teams-webhook", "url": "https://…" } }
```

- **A webhook URL is a credential: whoever has it can post to the channel.** It is never
  logged, never returned by the API, never part of an error message, never stored in the
  database and never in a fixture. A failure is logged with the destination's id, the
  HTTP status and the reason code (`clients/failure-reason.ts`).
- **One destination kind for now.** `kind` is `teams-webhook`, which takes the Adaptive
  Card in the `message` envelope that Workflows expects. `teams-bot`, Slack and others
  become more kinds later. The legacy connector shape is not supported: it no longer
  exists.
- **Plain HTTP is allowed,** so a local stub can stand in for Teams. Credentials in the
  URL are refused.

### Routes and formats: not secret, a second variable

`NOTIFICATIONS`, JSON in an environment variable that may come from a ConfigMap key.
It is long and worth reviewing in git, unlike the secret. A mounted file would need a
reader and a path setting for no gain (ADR 0027 made the same call).

```json
{
  "formats": {
    "payments": {
      "title": "{{annotations.summary | alert.title}}",
      "subject": ["{{labels.namespace}}", "{{labels.deployment|labels.pod}}"],
      "facts": [{ "name": "Team", "value": "{{labels.team}}" }],
      "links": ["runbook", "dashboard"]
    }
  },
  "routes": [
    { "destination": "platform-team", "severity": ["critical"],
      "match": { "alertname": { "not": ["Watchdog", "InfoInhibitor"] } } },
    { "destination": "payments", "format": "payments", "instance": "prod",
      "match": { "namespace": ["payments", "checkout"], "pod": { "present": true } } }
  ]
}
```

**Matching.** `match` uses ADR 0027's syntax: a label name maps to a value or a list of
values, and every named label must have one of them. The same syntax is in ADR 0029's
`domain/label-match.ts` (branch `security-view`). This adds three object forms that
routing to a chat needs:

- `{"not": value | [values]}`: the label is absent or has none of them, as
  Alertmanager's `!=` does.
- `{"regex": "…"}`: the label is present and its whole value matches. JavaScript
  syntax, checked at start.
- `{"present": true | false}`.

Outside the labels, `severity` matches Achtung's normalised severity, and `instance` and
`channel` match where the alert arrived. Each takes a value or a list. ADR 0027 left
instance and channel out because ingest resolves the channel inside its transaction.
Routing runs after that, so here they are known. `{}` matches every alert, which is a
fine catch-all for a channel.

The matcher lives in `domain/notification-route.ts` for now, so it doesn't collide with
0029's new file. Whichever branch lands second moves both onto `label-match.ts`, which then
takes 0030's object forms: one matcher for every rule in the config.

**Every matching route sends, once per destination.** For each destination the first
matching route decides the format and the options:

- `resolved` (default true): also post the resolve, but only where the firing went;
- `resent` (default false): also post Alertmanager's resend after an hour of quiet
  (ADR 0009), as "still firing".

The rules:

- `fired` and `reopened` always notify.
- `reminded` never does: reminders are Achtung's own (ADR 0025).
- A repeat that isn't news has no event, so it never notifies. Ingest stays idempotent:
  a redelivered webhook posts nothing.
- Alertmanager doesn't send silenced or inhibited alerts at all.

**Validation.** A route naming an unknown destination or format, a bad regex, or a
template with an unknown placeholder stops the server at start with the field and the
reason.

### Formatting: a declarative format, a built-in default

A format says which words and facts appear, never how the card is built. Its fields are
all optional, and a missing one comes from the built-in default:

| Field | Default |
|---|---|
| `title` | `{{alert.title}}` (the alert's name) |
| `subject` | `{{alert.instance}}`, `{{labels.namespace}}`, then the first of `pod`, `deployment`, `statefulset`, `daemonset`, `job_name`, `service`, `node`, `instance`, `job`; joined with " · ", empty parts dropped |
| `summary` | `{{alert.summary}}` |
| `text` | `{{annotations.description}}`, unless it is what `summary` already shows |
| `facts` | Reason `{{labels.reason}}` and Container `{{labels.container}}` (name and value template), empty values dropped: why a container stopped, which the labels alone would hide |
| `links` | `["runbook", "dashboard", "source"]`, the alert's links that become buttons, in that order |
| `labels` | `true`: a "Labels" button that unfolds every label, so there is no dump by default |

Every filled-in value also loses the lines that dump the alert's value or labels, as a common
rule template prints them (`VALUE = {{ $value }}`, `LABELS = {{ $labels }}`, a bare Go
`map[…]`): the card shows the labels already, and a Go map is unreadable.

- **Placeholders.** A template is text with `{{…}}` placeholders: `labels.<name>`,
  `annotations.<name>`, and `alert.title`, `alert.summary`, `alert.severity`,
  `alert.instance`, `alert.channel`. Every placeholder has a prefix, so `a | b` can't be
  mistaken for a filter. `a | b | c` takes the first one that isn't empty. A missing value
  is empty. Spaces inside the braces are allowed, as in ADR 0027. There are no
  conditionals, loops or functions.
- **The card is built by the server, never by the operator.** So no format can produce a
  broken card. In the card:
  - a status band coloured by state and severity ("Firing · critical" in the attention
    style, "Resolved" in green);
  - the title, large;
  - the subject (the affected thing), first under the title;
  - the summary, then the text;
  - facts: when it started and, on a resolve, when it ended
    (`{{DATE}}`/`{{TIME}}`, so each reader sees their own time zone); how often it fired in
    24 h (from 2); the instance and channel; the format's facts;
  - the buttons, and the folded labels.
  - A resolve says how long it fired; a resend says "Still firing" and for how long.
  - **The state comes from the queued event, never from the occurrence as it is when the
    card goes out.** A card sent late still says what happened: a delayed firing card
    never says "resolved". One exception is accepted in the PoC: a resolve card takes its end time
    from the occurrence. So if the occurrence reopened and resolved again before a
    delayed resolve card goes out, that card shows the later end.
- **Untrusted values are plain text.** Values come from alert payloads.
  - Every such value goes into a RichTextBlock TextRun, which renders no markdown and no
    date functions. That covers the title, the subject, the summary, the text, the facts'
    values, the labels, and the format's fact names and literal text.
  - Facts and labels are rows of two columns, not a FactSet, whose values render markdown.
  - TextBlocks carry only the server's own words: the status line, the times with their
    `{{DATE}}`/`{{TIME}}`, "3× in 24 h", and the note that a card was shortened.
  - Nothing is escaped, because escapes show literally on mobile.
  - Buttons take only `http(s)` links.
- **Size.**
  - Each value is capped (the title at 200 characters, the summary at 1000, the text at
    1500, a fact at 500).
  - A card over 24 KB loses the labels, then the text, then the format's facts, and says it
    was shortened, so it stays under Teams' ~28 KB.
- **Version.** The card is version 1.3 with `msteams.width: "Full"`: below the versions
  reported to fail through Workflows, and enough for RichTextBlock and ToggleVisibility.
- **Why not raw Adaptive Card templates?** They would be an escape hatch with every
  pitfall above: markdown injection, size, and features Teams lacks. One way is enough
  for the PoC. If a real need shows up, a template could fill the same message model.
- **Seeing a card without posting.**
  - `pnpm --dir server run notify:preview` prints the card JSON for a made-up alert,
    firing or resolved, in any format of a `NOTIFICATIONS` file, ready to paste into the
    Adaptive Cards Designer.
  - Golden files in `server/test/fixtures/teams/` pin the default card.

### Delivery: an outbox in Postgres, at least once

- **Queued in the transaction that records the event.** Ingest writes a row to the
  `deliveries` table for each destination its routes pick, in the same transaction as the
  event, so the two commit together or not at all. The table is not called
  "notifications", which here already means an incoming webhook. A sweep sends what is
  due; `main.ts` runs it every 5 seconds like the reminder sweep, and once at start.
  Sending never slows or fails an ingest.
- **The rows are also the record.** A row in `deliveries` holds the occurrence, the event,
  the destination's id, the format's name, the status (`pending`, `sent`, `failed`,
  `skipped`), the attempts, the next attempt, when it finished and the outcome (an HTTP
  status or a reason, never the URL). Later it is where a bot's message id goes.
- **Claiming a row.**
  - The sweep claims a row by pushing its next attempt out by 2 minutes (a lease, with
    `for update skip locked`). It then posts outside any transaction and records the
    outcome.
  - Several servers can sweep together. The deployment runs one replica today; the change
    stream is per process anyway (ADR 0019).
- **At least once.** A crash or timeout after Teams got the request posts again once the
  lease ends. For an alert, a rare duplicate card is better than a missing one.
- **Order.** For each occurrence and destination, no row is sent while an earlier row is
  still pending, so the cards go out in the order of their events. For example: fired,
  resolved (retrying after a 429), reopened, resolved.
  - A resolve is posted only when the latest `fired` or `reopened` row before it was sent.
  - If that firing failed, was skipped or never existed, the resolve is skipped.
- **Retries.**
  - What retries: 429, 408, 5xx, timeouts (10 s) and network errors.
  - A 2xx whose body reports a 429 counts as a 429 too. That was the old connectors' way,
    and it stays because it costs one line and a stub test.
  - Redirects are refused, so a card can't be sent somewhere else.
  - Backoff: 30 s, doubling.
  - `Retry-After` is honoured, up to 10 minutes. The backoff is capped at 10 minutes too.
  - A throttled destination gets nothing until `Retry-After` ends, across sweeps. A 429
    without the header holds it for 30 s. The end is kept in memory, which is enough
    for one server. A card's own longer backoff doesn't hold the others.
  - Other 4xx fail at once: a wrong or deleted URL, or a card too large.
  - **A row gives up 30 minutes after it was queued**: an alert's news an hour late
    misleads more than it helps.
- **Pacing.** At most 20 posts per destination per 5 minutes. The flow's Teams
  connection posts at most 25 cards per 5 minutes as the Flow bot, and its throttling
  hides behind the 202.
  - In a storm, the rest wait their turn, and what can't go out within 30 minutes gives
    up and is logged.
  - The channel is then the wrong tool anyway; a digest is for later.
- **After a restart** pending rows are sent on the first sweep (within 30 minutes of
  being queued); claimed ones after their lease.

### Visibility

- Each sent card is logged at info. Each failed attempt is logged at warn, and a row given
  up at error ("notification failed"). Every line has the destination, the occurrence, the
  event and the status, so a log-based alert can watch for it.
- The `deliveries` table answers "was this sent to Teams?".
- Left out of the PoC: an API field, the client showing it, and a metric. The server has
  no metrics endpoint yet.

## Consequences

- **New schema.** A `deliveries` table with a status enum and migration 0009.
  - Other branches in flight also number theirs 0009: `security-view` and
    `users-identity`. Whichever lands later regenerates its migration.
  - `recordEvent` returns the event's id.
  - Nothing changes in the public API or the client.
- **`config.ts` is at 297 of its 300 lines.** ADR 0027's and 0029's config, on their
  branches, push it past the limit. The layer rule that keeps `config.ts` a leaf forbids
  splitting it into modules. Whichever lands second needs a decision there, such as a
  `src/config/` folder of leaf modules.
- **No configuration, no change.** Without `NOTIFICATIONS` or with no routes, nothing is
  queued.
- **A config change applies to events from then on.** Rows already queued keep their
  destination and format. A destination removed from the config fails its pending rows
  ("no such destination"), and a format removed falls back to the default.
- **202 isn't proof.** Teams accepts a card the flow may still fail to post. Only the
  flow's run history shows that.
- **With a bot** (`kind: teams-bot`):
  - The bot returns a message id, stored on the row, so the resolve updates the firing
    card instead of posting a second one.
  - Buttons can silence through Achtung.
  - A storm can become one card that is edited.
  - Formats, routes and the outbox stay as they are.
