import type { Severity } from "./alert.ts";
import {
  decidingRoutes,
  type NotificationRoute,
  type RoutedAlert,
  routeMatches,
} from "./notification-route.ts";

/** An alert that fired or reopened, with where it arrived: what routing would have seen. */
export interface PastFiring extends RoutedAlert {
  readonly occurrenceId: number;
  readonly title: string;
  readonly severity: Severity;
  readonly at: Date;
}

/** What one route would have done with the past firings (ADR 0031). */
interface RouteActivity {
  /** Firings this route would have posted: it was its destination's first match. */
  readonly sends: number;
  /** Firings it matched, but an earlier route for the same destination took. */
  readonly shadowed: number;
  /** The latest firings it would have posted, newest first. */
  readonly latest: readonly PastFiring[];
}

export interface RoutingActivity {
  /** One per route, in route order. */
  readonly routes: readonly RouteActivity[];
  /** Firings each destination would have got, by destination id. */
  readonly destinations: ReadonlyMap<string, number>;
}

/**
 * What `routes` would have posted for `firings` (newest first): ADR 0030's rule, the first
 * matching route decides per destination. Only firings: a resolve goes where its firing
 * went, and a resend only where a route asks for it.
 */
export function routingActivity(
  routes: readonly NotificationRoute[],
  firings: readonly PastFiring[],
  latestPerRoute: number,
): RoutingActivity {
  const activity = routes.map(() => ({ sends: 0, shadowed: 0, latest: [] as PastFiring[] }));
  const destinations = new Map<string, number>();
  for (const firing of firings) {
    const deciding = new Set(decidingRoutes(routes, firing));
    for (const [index, route] of routes.entries()) {
      const counts = activity[index] as (typeof activity)[number];
      if (deciding.has(index)) {
        posted(counts, firing, latestPerRoute);
        destinations.set(route.destination, (destinations.get(route.destination) ?? 0) + 1);
      } else if (routeMatches(route, firing)) {
        counts.shadowed += 1;
      }
    }
  }
  return { routes: activity, destinations };
}

function posted(
  counts: { sends: number; latest: PastFiring[] },
  firing: PastFiring,
  latestPerRoute: number,
): void {
  counts.sends += 1;
  if (counts.latest.length < latestPerRoute) {
    counts.latest.push(firing);
  }
}
