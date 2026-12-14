import { z } from "zod";
import type { NotificationRoute } from "../domain/notification-route.ts";
import type { Inbox } from "./api-contract.ts";
import { severity, timestamp } from "./api-schemas.ts";

// The JSON of the notification routes (ADR 0031) and how a reply is made. Nothing here
// holds a destination's URL: it is a credential (ADR 0030).

export const labelConditionBody = z
  .object({
    label: z.string(),
    operator: z
      .enum(["in", "notIn", "regex", "present", "absent"])
      .describe(
        "in: the label has one of the values; notIn: it is absent or has none of them; " +
          "regex: it is present and the whole value matches values[0] (JavaScript syntax); " +
          "present / absent: it is set and not empty, or not",
      ),
    values: z.array(z.string()).describe("The values or the pattern; empty for present and absent"),
  })
  .meta({ id: "NotificationLabelCondition" });

export const routeBody = z
  .object({
    name: z.string().nullable().describe("What the route is for, as written in the config"),
    enabled: z.boolean().describe("False: kept in the config, but it never matches"),
    destination: z.string().describe("The destination's id"),
    format: z.string().describe("The format's id; default is the built-in one"),
    severity: z.array(severity).nullable().describe("Achtung's severities it takes; null: any"),
    instance: z.array(z.string()).nullable().describe("Where the alert arrived; null: any"),
    channel: z.array(z.string()).nullable().describe("Where the alert arrived; null: any"),
    match: z.array(labelConditionBody).describe("Every condition must hold"),
    resolved: z.boolean().describe("Also posts the resolve, where the firing was posted"),
    resent: z
      .boolean()
      .describe("Also posts Alertmanager's resend of an alert still firing after an hour"),
  })
  .describe(
    "Which alerts go to a destination. For each destination, the first route that matches decides",
  )
  .meta({ id: "NotificationRoute" });

export const formatBody = z
  .object({
    id: z.string(),
    title: z.string().nullable(),
    subject: z.array(z.string()).nullable(),
    summary: z.string().nullable(),
    text: z.string().nullable(),
    facts: z.array(z.object({ name: z.string(), value: z.string() })).nullable(),
    links: z.array(z.enum(["runbook", "dashboard", "source"])).nullable(),
    labels: z.boolean().nullable(),
  })
  .describe(
    "How a card reads: templates with {{labels.x}}, {{annotations.x}} or {{alert.x}}. Null fields come from the default",
  )
  .meta({ id: "NotificationFormat" });

const destinationBody = z
  .object({
    id: z.string(),
    kind: z.enum(["teams-webhook"]).describe("A Microsoft Teams Workflows webhook"),
  })
  .describe("Where cards go. Its URL is a credential and is never returned")
  .meta({ id: "NotificationDestination" });

export const configBody = z
  .object({
    source: z
      .enum(["file", "env", "none"])
      .describe(
        "file: NOTIFICATIONS_FILE, reread while the server runs; env: NOTIFICATIONS, fixed until a restart; none: no routing",
      ),
    yaml: z
      .string()
      .nullable()
      .describe(
        "The file the routing in use came from; null when it comes from NOTIFICATIONS or nowhere",
      ),
    error: z
      .string()
      .nullable()
      .describe(
        "Why the file isn't used now: the server keeps the last good routing (or none since it started). Null when it loaded",
      ),
    routes: z.array(routeBody).describe("In order"),
    formats: z.array(formatBody).describe("The formats the config defines, by id"),
    destinations: z.array(destinationBody),
    editing: z
      .object({
        editable: z.boolean().describe("Whether a save can work now"),
        version: z
          .string()
          .nullable()
          .describe(
            "What a save names as its base (the ConfigMap's version); null when not editable",
          ),
        reason: z.string().nullable().describe("Why it can't be saved now; null when it can"),
      })
      .meta({ id: "NotificationEditability" }),
  })
  .describe("The chat notification routing as the server uses it now (ADR 0030, 0031)")
  .meta({ id: "NotificationConfig" });

const healthBody = z
  .object({
    ...destinationBody.shape,
    last: z
      .object({
        at: timestamp,
        status: z.enum(["sent", "failed", "skipped"]),
        outcome: z
          .string()
          .nullable()
          .describe("An HTTP status or a reason, e.g. HTTP 202 or gave up after 30 minutes"),
      })
      .meta({ id: "NotificationLastCard" })
      .nullable()
      .describe("The latest card that was finished with; null when none ever was"),
    sent: z.int().nonnegative().describe("Cards sent in the last 24 hours"),
    failed: z.int().nonnegative().describe("Cards that failed for good in the last 24 hours"),
    skipped: z
      .int()
      .nonnegative()
      .describe("Resolves skipped in the last 24 hours because their firing wasn't posted"),
    pending: z
      .int()
      .nonnegative()
      .describe("Cards queued: due, waiting out a backoff after a failed attempt, or being posted"),
    retrying: z
      .int()
      .nonnegative()
      .describe("Of the queued cards, those whose last attempt failed and will be tried again"),
    retryOutcome: z
      .string()
      .nullable()
      .describe("The newest failed attempt's outcome among those, e.g. HTTP 500; null when none"),
    heldUntil: timestamp
      .nullable()
      .describe(
        "Until when it gets nothing: Teams asked to wait (Retry-After), or it had its 20 cards per 5 minutes. Kept by each server process; null: a card may go now",
      ),
  })
  .meta({ id: "NotificationDestinationHealth" });

const firingBody = z
  .object({
    occurrenceId: z.int().positive(),
    title: z.string(),
    severity,
    instance: z.string(),
    channel: z.string(),
    at: timestamp.describe("When it fired or reopened"),
  })
  .meta({ id: "NotificationPastFiring" });

export const checkBody = z
  .object({
    since: timestamp,
    until: timestamp,
    firings: z.int().nonnegative().describe("Alerts that fired or reopened in the window"),
    truncated: z
      .boolean()
      .describe("True when the window held more firings than were looked at; the newest were"),
    yaml: z
      .string()
      .nullable()
      .describe(
        "The draft as a save would write it, to compare with the config's; null without one",
      ),
    routes: z
      .array(
        z
          .object({
            sends: z
              .int()
              .nonnegative()
              .describe("Firings it would have posted: it was its destination's first match"),
            shadowed: z
              .int()
              .nonnegative()
              .describe("Firings it matched that an earlier route for its destination took"),
            latest: z.array(firingBody).describe("The latest it would have posted, newest first"),
          })
          .meta({ id: "NotificationRouteActivity" }),
      )
      .describe("One per route of the config, in its order"),
    destinations: z
      .array(
        z
          .object({ id: z.string(), sends: z.int().nonnegative() })
          .meta({ id: "NotificationDestinationActivity" }),
      )
      .describe("Firings each destination would have got"),
  })
  .describe(
    "What the routing would have posted for the alerts that fired in the last 7 days. Only firings: a resolve goes where its firing went",
  )
  .meta({ id: "NotificationCheck" });

export const destinationsBody = z
  .object({ destinations: z.array(healthBody).describe("Every configured destination") })
  .meta({ id: "NotificationDestinations" });

export async function configReply(inbox: Inbox): Promise<z.input<typeof configBody>> {
  const config = inbox.notifications.getConfig();
  const editing = await inbox.notificationEditing.editability();
  return {
    source: config.source,
    yaml: inbox.notificationEditing.yaml(),
    error: config.error,
    routes: config.routes.map(routeOf),
    formats: [...config.formats].map(([id, format]) => ({
      id,
      title: format.title ?? null,
      subject: format.subject === undefined ? null : [...format.subject],
      summary: format.summary ?? null,
      text: format.text ?? null,
      facts: format.facts?.map(({ name, value }) => ({ name, value })) ?? null,
      links: format.links === undefined ? null : [...format.links],
      labels: format.labels ?? null,
    })),
    destinations: [...config.destinations],
    editing: editing.editable
      ? { editable: true, version: editing.version, reason: null }
      : { editable: false, version: null, reason: editing.reason },
  };
}

export async function destinationsReply(inbox: Inbox): Promise<z.input<typeof destinationsBody>> {
  return {
    destinations: (await inbox.notifications.listDestinations()).map((health) => ({
      ...health,
      last: health.last === null ? null : { ...health.last, at: health.last.at.toISOString() },
      heldUntil: health.heldUntil?.toISOString() ?? null,
    })),
  };
}

export async function checkReply(
  inbox: Inbox,
  draft?: { readonly routes: readonly NotificationRoute[]; readonly yaml: string },
): Promise<z.input<typeof checkBody>> {
  const check = await inbox.notifications.check(draft?.routes);
  const named = inbox.notifications.getConfig().destinations.map(({ id }) => id);
  return {
    since: check.since.toISOString(),
    until: check.until.toISOString(),
    firings: check.firings,
    truncated: check.truncated,
    yaml: draft?.yaml ?? null,
    routes: check.routes.map(({ sends, shadowed, latest }) => ({
      sends,
      shadowed,
      latest: latest.map(({ occurrenceId, title, severity: level, instance, channel, at }) => ({
        occurrenceId,
        title,
        severity: level,
        instance,
        channel,
        at: at.toISOString(),
      })),
    })),
    destinations: [...new Set([...named, ...check.destinations.keys()])].map((id) => ({
      id,
      sends: check.destinations.get(id) ?? 0,
    })),
  };
}

/** A route as the API shows it: each label's condition spelled out. */
function routeOf(route: NotificationRoute): z.input<typeof routeBody> {
  return {
    name: route.name ?? null,
    enabled: route.enabled !== false,
    destination: route.destination,
    format: route.format,
    severity: route.severity === undefined ? null : [...route.severity],
    instance: route.instance === undefined ? null : [...route.instance],
    channel: route.channel === undefined ? null : [...route.channel],
    match: Object.entries(route.match).map(([label, matcher]) => ({
      label,
      ...conditionOf(matcher),
    })),
    resolved: route.resolved,
    resent: route.resent,
  };
}

type LabelCondition = Omit<z.input<typeof labelConditionBody>, "label">;

function conditionOf(matcher: NotificationRoute["match"][string]): LabelCondition {
  if ("present" in matcher) {
    return { operator: matcher.present ? "present" : "absent", values: [] };
  }
  if ("not" in matcher) {
    return { operator: "notIn", values: [...matcher.not] };
  }
  if ("regex" in matcher) {
    return { operator: "regex", values: [matcher.regex] };
  }
  return { operator: "in", values: [...matcher] };
}
