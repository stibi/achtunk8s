import { parse, stringify, YAMLError } from "yaml";
import { z } from "zod";

// Routes and formats (ADR 0030), from NOTIFICATIONS or the file NOTIFICATIONS_FILE names
// (ADR 0031). A leaf like config.ts: it parses text and imports no application code.

export const idSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "lowercase letters, digits, -");
const oneOrMore = <T extends z.ZodType>(item: T) =>
  z.union([item, z.array(item).min(1)]).transform((value) => [value].flat() as z.output<T>[]);

// A label's condition in a route: ADR 0027's value or list, or `not`, `regex`, `present`.
const labelMatcherSchema = z.union([
  oneOrMore(z.string()),
  z.strictObject({ not: oneOrMore(z.string()) }),
  z.strictObject({ regex: z.string().refine(isRegex, "not a valid regular expression") }),
  z.strictObject({ present: z.boolean() }),
]);

function isRegex(pattern: string): boolean {
  try {
    return new RegExp(pattern, "u") instanceof RegExp;
  } catch {
    return false;
  }
}

const placeholderReference =
  /^(?:(?:labels|annotations)\.[A-Za-z_][A-Za-z0-9_]*|alert\.(?:title|summary|severity|instance|channel))$/;

// Text with {{…}} placeholders, e.g. "{{labels.pod|labels.deployment}} is down".
const templateSchema = z.string().max(500).refine(isTemplate, {
  message:
    "use {{labels.<name>}}, {{annotations.<name>}} or {{alert.<title|summary|severity|instance|channel>}}; a | b takes the first that is set",
});

function isTemplate(template: string): boolean {
  const rest = template.replaceAll(/\{\{([^{}]*)\}\}/g, (whole, expression: string) =>
    expression.split("|").every((choice) => placeholderReference.test(choice.trim())) ? "" : whole,
  );
  return !rest.includes("{{") && !rest.includes("}}");
}

// How a notification reads; a missing field comes from the built-in default (ADR 0030).
const formatSchema = z
  .object({
    title: templateSchema,
    subject: z.array(templateSchema).max(10),
    summary: templateSchema,
    text: templateSchema,
    facts: z
      .array(z.object({ name: z.string().min(1).max(100), value: templateSchema }).strict())
      .max(20),
    links: z.array(z.enum(["runbook", "dashboard", "source"])),
    labels: z.boolean(),
  })
  .partial()
  .strict();

const routeSchema = z
  .object({
    // What the app shows for the route; a comment would not survive the app saving the file.
    name: z.string().min(1).max(200).optional(),
    // A route turned off stays in the file and never matches (ADR 0031).
    enabled: z.boolean().default(true),
    destination: idSchema,
    format: idSchema.default("default"),
    match: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "a label name"), labelMatcherSchema)
      .default({}),
    severity: oneOrMore(z.enum(["critical", "warning", "info", "unknown"])).optional(),
    instance: oneOrMore(idSchema).optional(),
    channel: oneOrMore(idSchema).optional(),
    resolved: z.boolean().default(true),
    resent: z.boolean().default(false),
  })
  .strict();

export const notificationsSchema = z
  .object({
    formats: z.record(idSchema, formatSchema).default({}),
    routes: z.array(routeSchema).default([]),
  })
  .strict();

export type NotificationsDocument = z.output<typeof notificationsSchema>;
export type Format = z.output<typeof formatSchema>;

/** A route naming a destination or format that doesn't exist: each with its path and why. */
export function unknownReferences(
  notifications: NotificationsDocument | undefined,
  destinations: ReadonlySet<string>,
  destinationsFrom: string,
): { path: (string | number)[]; message: string }[] {
  return (notifications?.routes ?? []).flatMap(({ destination, format }, index) => [
    ...(destinations.has(destination)
      ? []
      : [
          {
            path: ["routes", index, "destination"],
            message: `no destination "${destination}" in ${destinationsFrom}`,
          },
        ]),
    ...(format === "default" || notifications?.formats[format] !== undefined
      ? []
      : [{ path: ["routes", index, "format"], message: `no format "${format}" in formats` }]),
  ]);
}

/** A route as the routing holds it, read only: what `notificationsYaml` writes. */
interface RouteToWrite {
  readonly name?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly destination: string;
  readonly format: string;
  readonly match: Readonly<
    Record<
      string,
      | readonly string[]
      | { readonly not: readonly string[] }
      | { readonly regex: string }
      | { readonly present: boolean }
    >
  >;
  readonly severity?: readonly string[] | undefined;
  readonly instance?: readonly string[] | undefined;
  readonly channel?: readonly string[] | undefined;
  readonly resolved: boolean;
  readonly resent: boolean;
}

/**
 * The routing as the file the server writes (ADR 0031): one canonical form, so a save and
 * the history compare cleanly. Fields at their default are left out, and a list of one is
 * written as its value. Reads back to the same routing.
 */
export function notificationsYaml(routing: {
  readonly formats: Readonly<Record<string, object>>;
  readonly routes: readonly RouteToWrite[];
}): string {
  const routes = routing.routes.map(routeToWrite);
  const formats = Object.keys(routing.formats).length === 0 ? {} : { formats: routing.formats };
  return stringify({ ...formats, routes }, { lineWidth: 0 });
}

/** A list of one as its value. */
function one(values: readonly string[]): string | string[] | undefined {
  return values.length === 1 ? values[0] : [...values];
}

/** The route as the file has it: what is at its default left out. */
function routeToWrite(route: RouteToWrite): Record<string, unknown> {
  const written: Record<string, unknown> = {
    name: route.name,
    enabled: route.enabled === false ? false : undefined,
    destination: route.destination,
    format: route.format === "default" ? undefined : route.format,
    severity: route.severity && one(route.severity),
    instance: route.instance && one(route.instance),
    channel: route.channel && one(route.channel),
    match:
      Object.keys(route.match).length === 0
        ? undefined
        : Object.fromEntries(
            Object.entries(route.match).map(([label, matcher]) => [label, matcherToWrite(matcher)]),
          ),
    resolved: route.resolved ? undefined : false,
    resent: route.resent ? true : undefined,
  };
  return Object.fromEntries(Object.entries(written).filter(([, value]) => value !== undefined));
}

function matcherToWrite(matcher: RouteToWrite["match"][string]): unknown {
  if (isValues(matcher)) {
    return one(matcher);
  }
  if ("not" in matcher) {
    return { not: one(matcher.not) };
  }
  return matcher;
}

function isValues(matcher: RouteToWrite["match"][string]): matcher is readonly string[] {
  return Array.isArray(matcher);
}

/** Larger than any real routing; refused before parsing so a stray file can't eat memory. */
const maxFileBytes = 1024 * 1024;

/**
 * The routes and formats in `text`, YAML (or JSON, which is YAML), checked as at start:
 * every route's destination is one of `destinations` and its format exists. Otherwise
 * why not, with the field. The reason reaches every signed-in client (ADR 0031), so a YAML
 * error names its line and column but never quotes the file, which could hold a pasted URL.
 */
export function parseNotificationsFile(
  text: string,
  destinations: ReadonlySet<string>,
): { ok: true; value: NotificationsDocument } | { ok: false; error: string } {
  if (Buffer.byteLength(text) > maxFileBytes) {
    return { ok: false, error: `larger than ${maxFileBytes} bytes` };
  }
  let document: unknown;
  try {
    // An empty file is no routes, not an error.
    document = parse(text, { maxAliasCount: 100 }) ?? {};
  } catch (error) {
    return { ok: false, error: `not valid YAML: ${yamlProblem(error)}` };
  }
  const result = notificationsSchema.safeParse(document);
  if (!result.success) {
    return { ok: false, error: z.prettifyError(result.error) };
  }
  const unknown = unknownReferences(result.data, destinations, "NOTIFICATION_DESTINATIONS");
  if (unknown.length > 0) {
    return {
      ok: false,
      error: unknown.map(({ path, message }) => `${message} (at ${path.join(".")})`).join("\n"),
    };
  }
  return { ok: true, value: result.data };
}

/** A YAML parse error as its code and position, without the excerpt of the file. */
function yamlProblem(error: unknown): string {
  if (error instanceof YAMLError) {
    const at = error.linePos?.[0];
    return at === undefined ? error.code : `${error.code} at line ${at.line}, column ${at.col}`;
  }
  // The rest are yaml's fixed messages, such as too many aliases.
  return error instanceof Error ? error.message : "unreadable";
}
