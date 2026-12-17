# Witness

The dead man's switch: a Cloudflare Worker that expects heartbeats and alerts when they
_stop_. It runs outside the cluster the inbox runs in, so it still works when that cluster,
or the way out of it, is gone. Why and how it was chosen:
[ADR 0024](../docs/adr/0024-dead-mans-switch-witness.md).

What exists today is the witness alone. Nothing sends it beats yet: the senders (a CronJob
per cluster, the inbox's own deep heartbeat) and a section on Home come later.

## How it works

- Each **check** is one Durable Object, holding its last beat, its deadline and what
  Grafana IRM was told. The deadline is the object's alarm.
- **`POST /beat/<check>`**, signed by the check's sender, moves the deadline to now +
  interval + grace. A beat may carry a payload, which the check's rules judge.
- **The deadline passes**: the check is `missing`, and the witness posts an alert to a
  Grafana IRM webhook integration. The next beat posts the resolve. A beat that arrives on
  time but fails a rule alerts too (`failing`).
- **Every minute** a cron trigger beats a canary check to prove the Durable Objects
  answer, arms every configured check (a first deadline, so a check nobody ever beat
  alerts too; a deadline that passed without its alarm; a notification still waiting),
  and only then sends the witness's own heartbeat to IRM. If any of that fails, or IRM
  hasn't accepted an alert for over 5 minutes, the heartbeat stops and IRM reports the
  witness.
- **`GET /checks`**, with a bearer token, lists every check: state, last beat, deadline,
  last payload.

One incident has one alert id (`achtung-witness:<check>:<when it began>`), which IRM groups
by. An alarm that runs twice alerts once. A notification IRM didn't accept waits in the
check and is retried every minute until it is accepted.

## Commands

From the repository root (the witness is part of the pnpm workspace):

```bash
pnpm --dir witness run check      # typecheck, lint, tests in workerd, a dry-run bundle
pnpm --dir witness run fix        # auto-fix formatting and lint
pnpm --dir witness run test       # the tests alone
pnpm --dir witness exec vitest run test/missed-beats.test.ts   # one test file
pnpm --dir witness run dev        # the Worker locally on :8787 (copy .dev.vars.example to .dev.vars first)
```

The tests run inside workerd, the Workers runtime, with real Durable Objects and alarms
(`@cloudflare/vitest-plugin`). Grafana IRM is a fake that replaces `fetch`; no test and no
local run reaches a real IRM. Locally, `curl 'http://127.0.0.1:8787/cdn-cgi/handler/scheduled'`
runs the cron once when `dev` is started with `-- --test-scheduled`.

`check` runs in the Stop hook and the pre-commit hook for changes in `witness/`, in CI, and
before every deploy.

## Configuration

Everything real is a Worker secret, because this repository is public: check ids name
clusters, and the IRM URLs hold tokens. `wrangler.jsonc` configures only the Durable
Object and the cron.

| Secret              | What                                                                            |
| ------------------- | ------------------------------------------------------------------------------- |
| `CHECKS`            | JSON array of checks, like [`checks.example.json`](checks.example.json)         |
| `SENDER_SECRETS`    | JSON object: sender name → its HMAC secrets, the current one first, at most two |
| `READ_TOKEN`        | The bearer token of `GET /checks`, 32 characters or more                        |
| `IRM_WEBHOOK_URL`   | The URL of the Grafana IRM webhook integration that gets the alerts             |
| `IRM_HEARTBEAT_URL` | The heartbeat URL of the IRM integration that watches the witness               |

A check:

```json
{
  "id": "inbox",
  "sender": "inbox",
  "intervalSeconds": 60,
  "graceSeconds": 120,
  "rules": [
    { "kind": "watchdog", "instances": ["prod-eu", "prod-us"], "maxAgeSeconds": 300 },
    { "kind": "last-ingest", "maxAgeSeconds": 900 }
  ]
}
```

- `id` and `sender` are lowercase names (`^[a-z0-9][a-z0-9-]{0,62}$`). Several checks may
  share a sender; `witness-canary` is taken.
- The check is missing `intervalSeconds + graceSeconds` after its last beat.
- `rules` is optional. With rules, every beat needs a payload.
- An invalid configuration stops everything, including the witness's heartbeat, so IRM
  reports it. The error in the Worker's log names the binding and the problem, never a
  value. A secret holds at most 5 KB, which is room for about 25 checks.
- A check removed from `CHECKS` is forgotten when its alarm next runs. An alert it left
  open in IRM stays open; resolve it there.

## Sending a beat

```
POST /beat/<check>
X-Witness-Timestamp: <Unix time, seconds>
X-Witness-Signature: v1=<hex HMAC-SHA256 of "v1:<timestamp>:<check>:<body>" with the sender's secret>
```

The body is empty (a plain "alive"), or a payload as JSON, at most 16 KB:

```json
{
  "v": 1,
  "lastIngestAt": "2026-11-15T10:00:00Z",
  "watchdogs": { "prod-eu": "2026-11-15T10:00:30Z", "prod-us": null }
}
```

`lastIngestAt` is when the sender last ingested a notification, `watchdogs` when each
Alertmanager's Watchdog last reached it; `null` means never. Fields the witness doesn't
know are dropped. A change of meaning gets a new `v`.

From a shell, a liveness beat:

```bash
ts=$(date +%s)
sig=$(printf 'v1:%s:%s:' "$ts" prod-eu-cluster | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)
curl -fsS -X POST -H "X-Witness-Timestamp: $ts" -H "X-Witness-Signature: v1=$sig" \
  https://<the worker's address>/beat/prod-eu-cluster
```

| Answer                                                 | Meaning                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 200 `{ "status": "ok" \| "failing", "deadline": "…" }` | Counted. `failing`: the payload fails a rule                                                                        |
| 400                                                    | Signed, but the body is not a version 1 payload. Not counted as a beat                                              |
| 401                                                    | Headers missing or malformed, the timestamp over 5 minutes from the witness's clock, or the signature doesn't match |
| 404                                                    | No such check                                                                                                       |
| 413                                                    | Body over 16 KB                                                                                                     |

The timestamp is part of what is signed, so a captured beat can be replayed for 5 minutes
at most, and only to the check it was made for. Senders need a clock within 5 minutes of
real time.

### Rotating a sender's secret

1. Put the new secret first and keep the old one second:
   `"inbox": ["<new>", "<old>"]` in `SENDER_SECRETS`, then set the secret again (below).
   The witness accepts both.
2. Switch the sender to the new secret.
3. Remove the old one: `"inbox": ["<new>"]`, and set the secret again.

Generate secrets with `openssl rand -hex 32`.

## Reading the checks

```bash
curl -fsS -H "Authorization: Bearer $READ_TOKEN" https://<the worker's address>/checks
```

```json
{
  "checks": [
    {
      "id": "inbox",
      "status": "failing",
      "intervalSeconds": 60,
      "graceSeconds": 120,
      "lastBeatAt": "2026-11-15T10:01:00.000Z",
      "deadline": "2026-11-15T10:04:00.000Z",
      "since": "2026-11-15T10:00:00.000Z",
      "failures": ["prod-eu's Watchdog is 420 s old, the limit is 300 s"],
      "payload": { "v": 1, "lastIngestAt": "…", "watchdogs": { "prod-eu": "…" } },
      "lastNotification": { "state": "alerting", "sentAt": "2026-11-15T10:00:00.000Z" },
      "undelivered": 0
    }
  ]
}
```

`status` is `waiting` (watched, never beaten), `ok`, `failing` or `missing`; `since` says
since when it is failing or missing. `undelivered` counts notifications IRM hasn't
accepted yet. The canary is listed as `witness-canary`.

## Deploying to Cloudflare

Every push to `main` that touches `witness/` or the lockfile runs
`.github/workflows/witness.yml`: the same `check` as CI, then `wrangler deploy`. Deploys
never overlap. A deploy doesn't touch the Worker's secrets.

The Worker is `achtunk8s-witness`, served at its `workers.dev` address
(`achtunk8s-witness.<account subdomain>.workers.dev`). It fits the Workers Free plan; the
numbers are in ADR 0024.

Setup, once, in this order:

1. **Grafana IRM, the alerts.** Create a **Webhook** integration (the "formatted webhook"
   kind), named e.g. "Dead man's switch". Its URL is `IRM_WEBHOOK_URL`. Connect it to the
   escalation chain that should page. The witness sends `alert_uid`, `title`, `state`
   (`alerting` or `ok`) and `message`; the integration's default templates group by
   `alert_uid` and resolve on `ok`.
2. **Grafana IRM, the witness's own heartbeat.** On an integration (the same one, or a
   second one so the two are told apart), open **Heartbeat**, pick an interval a few
   times the witness's one minute (e.g. 5 minutes), and copy the heartbeat URL:
   `IRM_HEARTBEAT_URL`. The witness posts to it every minute.
3. **API token.** The workflow uses the website's `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` repository secrets (`website/README.md`). That token's
   Account permissions, Workers Scripts: Edit and Account Settings: Read, are what
   Cloudflare documents for deploying a Worker, its Durable Objects and its cron trigger.
   This was not tried against the real account: if the first deploy is refused, the error
   names the missing permission; add it to the token.
4. **First deploy.** The push to `main` that first brings `witness/` deploys it; later,
   Actions → Witness → Run workflow redeploys. Until the secrets are set, the Worker
   answers 500 on its public address and its cron fails every minute; that is expected.
5. **Secrets.** Write them to a file outside the repository and upload them, with wrangler
   logged in to the account (`wrangler login`, or the token in `CLOUDFLARE_API_TOKEN`):

   ```bash
   cat > /tmp/witness-secrets.json <<'EOF'
   {
     "CHECKS": "[{\"id\":\"…\",\"sender\":\"…\",\"intervalSeconds\":60,\"graceSeconds\":120}]",
     "SENDER_SECRETS": "{\"…\":[\"…\"]}",
     "READ_TOKEN": "…",
     "IRM_WEBHOOK_URL": "https://…",
     "IRM_HEARTBEAT_URL": "https://…"
   }
   EOF
   pnpm --dir witness exec wrangler secret bulk /tmp/witness-secrets.json
   rm /tmp/witness-secrets.json
   ```

   `CHECKS` and `SENDER_SECRETS` are JSON inside a JSON string. To change one later:
   `pnpm --dir witness exec wrangler secret put CHECKS` and paste the JSON.
6. **Check.** `GET /checks` lists the checks, each `waiting` with a deadline, and
   `witness-canary` as `ok`. In IRM, the heartbeat shows as received. A configured check
   alerts after its interval and grace unless its sender has started: add a check to
   `CHECKS` when its sender is ready, not before.
7. **Try it.** Send one beat by hand (above) to a check, then let it lapse: IRM gets
   "Dead man's switch: … stopped beating". Send another: it resolves.

## Structure

| Path                             | What                                                              |
| -------------------------------- | ----------------------------------------------------------------- |
| `src/index.ts`                   | The Worker: routes and the cron                                   |
| `src/http.ts`                    | `POST /beat/<check>` and `GET /checks`                            |
| `src/self-check.ts`              | The cron: canary, arming, the witness's heartbeat                 |
| `src/check-object.ts`            | The Durable Object: storage, the alarm, delivery to IRM           |
| `src/check-state.ts`             | What a beat, a missed deadline and a delivery do to a check. Pure |
| `src/rules.ts`, `src/payload.ts` | The payload (version 1) and the rules that judge it               |
| `src/signature.ts`               | HMAC verification and the timestamp window                        |
| `src/config.ts`                  | The secrets, validated; the only reader of the bindings           |
| `src/irm.ts`                     | The two requests to Grafana IRM                                   |
| `checks.example.json`            | Made-up checks: the example, and what the tests run with          |

## Public repository rules

Examples and tests use made-up names (`prod-eu`, `inbox`, `example.com`). Never commit a
real check id, cluster name, address or IRM URL: they belong in the Worker's secrets.
