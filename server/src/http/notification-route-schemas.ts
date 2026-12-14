import { z } from "zod";
import type { NotificationRoute } from "../domain/notification-route.ts";
import { severity } from "./api-schemas.ts";

// A route and a format in the JSON of the notification routes (ADR 0031), both ways: as
// the server shows the file's routing, and as the app sends a draft back.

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

// A null field may be left out of a request: the app's generated client omits it.
export const routeBody = z
  .object({
    name: z
      .string()
      .nullable()
      .default(null)
      .describe("What the route is for, as written in the config"),
    enabled: z.boolean().describe("False: kept in the config, but it never matches"),
    destination: z.string().describe("The destination's id"),
    format: z.string().describe("The format's id; default is the built-in one"),
    severity: z
      .array(severity)
      .nullable()
      .default(null)
      .describe("Achtung's severities it takes; null: any"),
    instance: z
      .array(z.string())
      .nullable()
      .default(null)
      .describe("Where the alert arrived; null: any"),
    channel: z
      .array(z.string())
      .nullable()
      .default(null)
      .describe("Where the alert arrived; null: any"),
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
    title: z.string().nullable().default(null),
    subject: z.array(z.string()).nullable().default(null),
    summary: z.string().nullable().default(null),
    text: z.string().nullable().default(null),
    facts: z
      .array(z.object({ name: z.string(), value: z.string() }))
      .nullable()
      .default(null),
    links: z
      .array(z.enum(["runbook", "dashboard", "source"]))
      .nullable()
      .default(null),
    labels: z.boolean().nullable().default(null),
  })
  .describe(
    "How a card reads: templates with {{labels.x}}, {{annotations.x}} or {{alert.x}}. Null fields come from the default",
  )
  .meta({ id: "NotificationFormat" });
/** A route as the API shows it: each label's condition spelled out. */
export function routeOf(route: NotificationRoute): z.output<typeof routeBody> {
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
