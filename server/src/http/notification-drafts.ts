import { z } from "zod";
import type { FormatOverrides } from "../domain/notification-message.ts";
import type { NotificationRoute } from "../domain/notification-route.ts";
import type { Draft } from "../services/notification-editing.ts";
import { formatBody, type labelConditionBody, routeBody } from "./notification-route-schemas.ts";

// A routing the app sends to check or save (ADR 0031): either the routes and formats in
// the shape GET /api/notifications/config returns them, or the YAML file's text. Turned
// into the routing here; the server then checks it as it checks the file.

const maxYamlLength = 1024 * 1024;

const routingBody = z
  .object({
    routes: z.array(routeBody).max(500).describe("In order"),
    formats: z.array(formatBody).max(100),
  })
  .describe("Routes and formats as GET /api/notifications/config returns them")
  .meta({ id: "NotificationRoutingDraft" });

export const draftFields = {
  routing: routingBody.optional().describe("The edited routing; or yaml"),
  yaml: z
    .string()
    .max(maxYamlLength)
    .optional()
    .describe("The file's text, as YAML (or JSON); or routing"),
};

/** Exactly one of routing and yaml. */
export function oneDraft(body: { routing?: unknown; yaml?: unknown }): boolean {
  return (body.routing === undefined) !== (body.yaml === undefined);
}

type RoutingBody = z.output<typeof routingBody>;

/**
 * The body's draft. What the file can't say is a problem here: a label named twice in a
 * route, a condition with the wrong number of values, a format defined twice.
 */
export function draftOf(body: {
  routing?: RoutingBody | undefined;
  yaml?: string | undefined;
}): { ok: true; draft: Draft } | { ok: false; error: string } {
  if (body.yaml !== undefined) {
    return { ok: true, draft: { yaml: body.yaml } };
  }
  const routing = body.routing ?? { routes: [], formats: [] };
  const problems = [
    ...routing.routes.flatMap((route, index) => routeProblems(route, `routes.${index}.match`)),
    ...repeated(routing.formats.map(({ id }) => id)).map((id) => `formats: ${id} twice`),
  ];
  if (problems.length > 0) {
    return { ok: false, error: problems.join("; ") };
  }
  return {
    ok: true,
    draft: {
      routing: {
        routes: routing.routes.map(routeFrom),
        formats: new Map(routing.formats.map((format) => [format.id, formatFrom(format)])),
      },
    },
  };
}

function routeProblems(route: z.output<typeof routeBody>, path: string): string[] {
  const counts = route.match.flatMap(({ label, operator, values }) => {
    if (operator === "regex" && values.length !== 1) {
      return [`${path}: ${label}'s regex needs exactly one pattern`];
    }
    if ((operator === "present" || operator === "absent") && values.length > 0) {
      return [`${path}: ${label} is ${operator}, with no values`];
    }
    return [];
  });
  const labels = repeated(route.match.map(({ label }) => label));
  return [...labels.map((label) => `${path}: label ${label} twice`), ...counts];
}

function repeated(names: readonly string[]): string[] {
  return [...new Set(names.filter((name, at) => names.indexOf(name) !== at))];
}

function routeFrom(route: z.output<typeof routeBody>): NotificationRoute {
  return {
    ...(route.name === null ? {} : { name: route.name }),
    enabled: route.enabled,
    destination: route.destination,
    format: route.format,
    match: Object.fromEntries(
      route.match.map(({ label, ...condition }) => [label, matcherOf(condition)]),
    ),
    ...(route.severity === null ? {} : { severity: route.severity }),
    ...(route.instance === null ? {} : { instance: route.instance }),
    ...(route.channel === null ? {} : { channel: route.channel }),
    resolved: route.resolved,
    resent: route.resent,
  };
}

function matcherOf(
  condition: Omit<z.output<typeof labelConditionBody>, "label">,
): NotificationRoute["match"][string] {
  switch (condition.operator) {
    case "in":
      return condition.values;
    case "notIn":
      return { not: condition.values };
    case "regex":
      return { regex: condition.values[0] as string };
    case "present":
      return { present: true };
    case "absent":
      return { present: false };
  }
}

export function formatFrom(format: z.output<typeof formatBody>): FormatOverrides {
  const fields = { ...format, id: undefined };
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && value !== undefined),
  ) as FormatOverrides;
}
