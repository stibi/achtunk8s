# Plan: notifications to Microsoft Teams (PoC)

Decision: [ADR 0030](../adr/0030-teams-notifications.md) (proposed). Server only, with no
client or API change.

1. **Config** (`config.ts`)
   - `NOTIFICATION_DESTINATIONS` (a secret): id → `{kind: "teams-webhook", url}`.
   - `NOTIFICATIONS`: `{formats, routes}`.
   - Templates, regexes and references are checked at start.
2. **Domain**
   - `domain/notification-route.ts`: the matchers and `deliveriesFor`, which picks the
     destinations and formats for an event.
   - `domain/notification-message.ts`: a format plus an occurrence gives the message:
     state, texts, facts, links and labels, capped.
3. **Storage**
   - A `deliveries` table (the outbox and the record) and its migration.
   - `db/deliveries.ts`: queue rows, claim a due one with a lease (skipping a pair with
     an earlier pending row), finish it, and count the alert's firings in 24 h.
   - `recordEvent` returns the event id.
4. **Clients**
   - `clients/teams-card.ts`: message → Adaptive Card 1.3, with the size fallback.
   - `clients/teams-webhook.ts`: the POST and its outcome (sent, retry with
     `Retry-After`, failed). No URL appears in an outcome.
5. **Services**
   - Ingest queues in its transaction.
   - `services/deliveries.ts`: the sweep (order, pacing at 20 per 5 minutes per
     destination, `Retry-After` across sweeps, backoff, giving up). `main.ts` runs it
     every 5 s.
6. **Preview**
   - `scripts/preview-card.ts` (`pnpm run notify:preview`), added to `tsconfig.json`'s
     include list and to knip's project.
   - Golden cards in `test/fixtures/teams/`.
7. **Tests**
   - Config validation.
   - Routing.
   - Message and card (golden).
   - The sweep against a stub Teams server: 202, 429 with `Retry-After`, 5xx, slow,
     200 with a "429" body.
   - Ingest idempotency: a redelivery posts nothing.
   - The resolve only after its firing.
   - Pacing.
   - The URL never reaches a row, a result or an error.
8. **Docs**
   - README: configuration, a feature entry, and the "Why" paragraph kept honest.
   - Website: where it talks about Teams.
   - `docs/architecture.md` and AGENTS.md (the preview command).
   - The card image is missing. Real Teams can't be used, and a fake screenshot is out.

Reviewed before the code. What changed after review:
- the table is named `deliveries`;
- pacing follows Workflows' limit;
- the order is strict for each occurrence and destination;
- `Retry-After` holds across sweeps;
- only TextRuns carry alert values;
- placeholders are prefixed (`alert.*`);
- the silenced check and posting vanished resolves were cut;
- redirects are refused.

Out of the PoC:
- an API field and the client showing what was sent;
- a metrics endpoint;
- digests or storm grouping;
- @mentions;
- custom URL buttons (ADR 0027's dashboard rules add `dashboard` links, which become
  buttons once both land);
- the send-time silence check;
- vanished resolves (ADR 0014);
- "Open in Achtung" (no URL scheme in the client);
- the bot.
