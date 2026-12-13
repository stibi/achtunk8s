import type { Severity } from "./alert.ts";
import type { ChangeKind } from "./occurrence.ts";

/**
 * What a label must be for a route to apply (ADR 0030), as the operator writes it. A list
 * of values is ADR 0027's equality (the label has one of them); the objects add what
 * routing to a chat needs: `not` (absent, or none of them, like Alertmanager's `!=`),
 * `regex` (present and the whole value matches) and `present`.
 */
type LabelMatcher =
  | readonly string[]
  | { readonly not: readonly string[] }
  | { readonly regex: string }
  | { readonly present: boolean };

/** Which alerts go to a destination, in which format, and which of their events. */
export interface NotificationRoute {
  /** What the app shows for it (ADR 0031). */
  readonly name?: string | undefined;
  /** false: kept in the config, but never matches (ADR 0031). */
  readonly enabled?: boolean | undefined;
  readonly destination: string;
  readonly format: string;
  readonly match: Readonly<Record<string, LabelMatcher>>;
  /** Achtung's severity, instance and channel; absent matches any. */
  readonly severity?: readonly Severity[] | undefined;
  readonly instance?: readonly string[] | undefined;
  readonly channel?: readonly string[] | undefined;
  /** Also say when the alert resolves; only to where its firing was sent. */
  readonly resolved: boolean;
  /** Also post Alertmanager's resend of an alert still firing after an hour's quiet. */
  readonly resent: boolean;
}

/** What routing looks at: the alert and where Achtung received it. */
export interface RoutedAlert {
  readonly labels: Readonly<Record<string, string>>;
  readonly severity: Severity;
  readonly instance: string;
  readonly channel: string;
}

/** One message to send: where, and how it looks. */
export interface Delivery {
  readonly destination: string;
  readonly format: string;
}

/**
 * Where to send news about `alert`. Every route that matches sends, at most once per
 * destination: the first route that matches for a destination decides its format and
 * whether resolves and resends go there. A repeat that isn't news has no event, so it
 * never gets here.
 */
export function deliveriesFor(
  routes: readonly NotificationRoute[],
  alert: RoutedAlert,
  kind: Exclude<ChangeKind, "reminded">,
): Delivery[] {
  return decidingRoutes(routes, alert)
    .map((index) => routes[index] as NotificationRoute)
    .filter((route) => (kind === "resolved" ? route.resolved : kind !== "resent" || route.resent))
    .map(({ destination, format }) => ({ destination, format }));
}

/** The index of each destination's first route that matches `alert`, in route order. */
export function decidingRoutes(routes: readonly NotificationRoute[], alert: RoutedAlert): number[] {
  const decided = new Set<string>();
  const indexes: number[] = [];
  for (const [index, route] of routes.entries()) {
    if (!decided.has(route.destination) && routeMatches(route, alert)) {
      decided.add(route.destination);
      indexes.push(index);
    }
  }
  return indexes;
}

/** Whether `route` applies to `alert`, whatever the routes before it took. */
export function routeMatches(route: NotificationRoute, alert: RoutedAlert): boolean {
  return (
    route.enabled !== false &&
    oneOf(route.severity, alert.severity) &&
    oneOf(route.instance, alert.instance) &&
    oneOf(route.channel, alert.channel) &&
    Object.entries(route.match).every(([name, matcher]) =>
      labelMatches(matcher, ownValue(alert.labels, name)),
    )
  );
}

function oneOf<T>(allowed: readonly T[] | undefined, value: T): boolean {
  return allowed === undefined || allowed.includes(value);
}

function labelMatches(matcher: LabelMatcher, value: string | undefined): boolean {
  if (isValues(matcher)) {
    return value !== undefined && matcher.includes(value);
  }
  if ("not" in matcher) {
    return value === undefined || !matcher.not.includes(value);
  }
  if ("regex" in matcher) {
    return value !== undefined && new RegExp(`^(?:${matcher.regex})$`, "u").test(value);
  }
  return (value !== undefined && value !== "") === matcher.present;
}

// Array.isArray doesn't narrow a readonly array out of a union.
function isValues(matcher: LabelMatcher): matcher is readonly string[] {
  return Array.isArray(matcher);
}

/** Own properties only: a label named like a built-in, e.g. `constructor`, is absent. */
export function ownValue(
  values: Readonly<Record<string, string>>,
  name: string,
): string | undefined {
  return Object.hasOwn(values, name) ? values[name] : undefined;
}
