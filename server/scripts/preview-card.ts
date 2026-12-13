// Prints the Teams card the server would post for an alert, without posting it (ADR 0030).
// Paste the output into the Adaptive Cards Designer (https://adaptivecards.microsoft.com/designer,
// host app Microsoft Teams) to see it.
//
//   pnpm --dir server run notify:preview                      the default format, a made-up firing alert
//   pnpm --dir server run notify:preview --resolved           …resolved 42 minutes later
//   pnpm --dir server run notify:preview --config notifications.yaml --format payments
//   pnpm --dir server run notify:preview --alert 1 payload.json   an Alertmanager webhook body, its 2nd alert
//
// --config takes the NOTIFICATIONS_FILE (YAML) or the JSON you set as NOTIFICATIONS; only its
// formats are used.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { teamsCardOf } from "../src/clients/teams-card.ts";
import { parseNotificationsFile } from "../src/config/notifications.ts";
import { formatOf, messageOf } from "../src/domain/notification-message.ts";
import { alertmanagerSource } from "../src/sources/alertmanager/index.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    format: { type: "string", default: "default" },
    alert: { type: "string", default: "0" },
    resolved: { type: "boolean", default: false },
  },
});

const payloadPath =
  positionals[0] ?? new URL("../test/fixtures/alertmanager/firing.json", import.meta.url).pathname;
const parsed = alertmanagerSource.parse(JSON.parse(readFileSync(payloadPath, "utf8")));
if (!parsed.ok) {
  throw new Error(`Not an Alertmanager webhook body: ${parsed.error}`);
}
const alert = parsed.alerts[Number(values.alert)];
if (alert === undefined) {
  throw new Error(`The payload has ${parsed.alerts.length} alerts; --alert counts from 0`);
}

// The config's own validation, so a format that previews also loads.
const formats = values.config === undefined ? new Map() : formatsIn(values.config);

function formatsIn(path: string) {
  const { formats: only } = (parse(readFileSync(path, "utf8")) ?? {}) as { formats?: unknown };
  const parsed = parseNotificationsFile(JSON.stringify({ formats: only }), new Set());
  if (!parsed.ok) {
    throw new Error(`Invalid formats in ${path}:\n${parsed.error}`);
  }
  return new Map(Object.entries(parsed.value.formats));
}
if (values.format !== "default" && !formats.has(values.format)) {
  throw new Error(
    `No format "${values.format}" in ${values.config ?? "the config (pass --config)"}`,
  );
}
const format = formatOf(formats.get(values.format) ?? {});

const resolvedAt = new Date(alert.startsAt.getTime() + 42 * 60_000);
const endsAt = values.resolved ? (alert.endsAt ?? resolvedAt) : null;
const card = teamsCardOf(
  messageOf(format, {
    ...alert,
    kind: values.resolved || alert.status === "resolved" ? "resolved" : "fired",
    endsAt: alert.status === "resolved" ? alert.endsAt : endsAt,
    instance: "prod",
    channel: "example-prod",
    eventAt: endsAt ?? alert.startsAt,
    firedInDay: 3,
  }),
);
process.stdout.write(`${JSON.stringify(card, null, 2)}\n`);
