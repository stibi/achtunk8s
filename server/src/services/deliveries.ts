import { teamsMessageOf } from "../clients/teams-card.ts";
import { type PostOutcome, postToTeams } from "../clients/teams-webhook.ts";
import type { Database } from "../db/client.ts";
import {
  type ClaimedDelivery,
  claimDueDelivery,
  finishDelivery,
  firedInDay,
  firingBefore,
  retryDelivery,
} from "../db/deliveries.ts";
import { findOccurrence } from "../db/queries.ts";
import {
  type FormatOverrides,
  formatOf,
  messageOf,
  type NotifiedOccurrence,
} from "../domain/notification-message.ts";

/** Where notifications go, by id (ADR 0030). The URL is a credential: never log it. */
type Destination = { readonly kind: "teams-webhook"; readonly url: string };

interface Settings {
  readonly destinations: ReadonlyMap<string, Destination>;
  /** As they are now: the config may change while the server runs (ADR 0031). */
  readonly formats: () => ReadonlyMap<string, FormatOverrides>;
}

/** What happened to one delivery in a sweep, for the log. Names no URL. */
export interface DeliveryResult {
  readonly id: number;
  readonly occurrenceId: number;
  readonly destination: string;
  readonly kind: ClaimedDelivery["kind"];
  readonly attempt: number;
  readonly status: "sent" | "retry" | "failed" | "skipped";
  readonly outcome: string;
}

type Ending = Pick<DeliveryResult, "status" | "outcome">;

export interface DeliveryOptions {
  readonly now?: () => Date;
  /** Posts a message to a destination; the real webhook by default. */
  readonly post?: (destination: Destination, body: unknown) => Promise<PostOutcome>;
}

/** A delivery not sent this long after it was queued is old news: it gives up. */
const giveUpAfterMs = 30 * 60_000;
/** How long a claimed delivery is left alone, e.g. by a sweep after a crash mid-post. */
const leaseMs = 2 * 60_000;
const firstRetryMs = 30_000;
const maxRetryAfterMs = 10 * 60_000;
/**
 * Posts per destination per window. A Workflows flow posts at most 25 cards per 5 minutes
 * through its Teams connection and throttles inside the flow, where its 202 hides it.
 */
const budget = { posts: 20, windowMs: 5 * 60_000 };

/**
 * The sweep `main.ts` runs every few seconds: sends each due delivery, oldest first, one
 * at a time. Pacing and throttling are kept in memory per destination, which is enough for
 * one server; with several, each paces only its own posts.
 */
export function deliveriesFrom(
  db: Database,
  settings: Settings,
  {
    now = () => new Date(),
    post = (destination, body) => postToTeams(destination.url, body),
  }: DeliveryOptions = {},
) {
  const pace = pacing();

  async function deliver(delivery: ClaimedDelivery, at: Date): Promise<Ending> {
    const destination = settings.destinations.get(delivery.destination);
    const refused = await refusal(db, delivery, destination, at);
    if (refused !== null || destination === undefined) {
      const ending = refused ?? ({ status: "failed", outcome: "no such destination" } as const);
      await finishDelivery(db, delivery.id, ending.status, ending.outcome, at);
      return ending;
    }
    const body = await messageFor(db, settings.formats(), delivery);
    pace.posted(delivery.destination, at.getTime());
    return settle(db, delivery, await post(destination, body), now(), pace);
  }

  return {
    /**
     * Until when `destination` gets nothing, held by a throttle's `Retry-After` or by
     * pacing; null when a card may go now. Kept in memory, so this server's view only.
     */
    heldUntil: (destination: string): Date | null => {
      const until = pace.heldUntil(destination, now().getTime());
      return until === null ? null : new Date(until);
    },
    /**
     * Posts a test card to `destination` now, from the app (ADR 0031), in the default
     * format. It counts against the pacing and isn't retried; `by` is who asked.
     */
    sendTest: async (destination: string, by: string | null): Promise<TestCardResult> => {
      const target = settings.destinations.get(destination);
      if (target === undefined) {
        return { kind: "unknown" };
      }
      const at = now();
      const held = pace.heldUntil(destination, at.getTime());
      if (held !== null) {
        return { kind: "held", until: new Date(held) };
      }
      pace.posted(destination, at.getTime());
      const outcome = await post(target, teamsMessageOf(messageOf(formatOf({}), testCard(at, by))));
      if (outcome.kind === "retry" && outcome.retryAfterMs !== null) {
        pace.throttle(destination, at.getTime() + Math.min(outcome.retryAfterMs, maxRetryAfterMs));
      }
      return { kind: outcome.kind === "sent" ? "sent" : "failed", outcome: outcome.reason };
    },
    /** Sends what is due; returns what happened to each, in order. */
    sweep: async (): Promise<DeliveryResult[]> => {
      const results: DeliveryResult[] = [];
      for (;;) {
        const at = now();
        const blocked = pace.blocked([...settings.destinations.keys()], at.getTime());
        const delivery = await claimDueDelivery(db, at, new Date(at.getTime() + leaseMs), blocked);
        if (delivery === null) {
          return results;
        }
        const { id, occurrenceId, destination, kind, attempts: attempt } = delivery;
        const ending = await deliver(delivery, at);
        results.push({ id, occurrenceId, destination, kind, attempt, ...ending });
      }
    },
  };
}

/** How a test card went; names no URL. */
export type TestCardResult =
  | { readonly kind: "sent" | "failed"; readonly outcome: string }
  | { readonly kind: "held"; readonly until: Date }
  | { readonly kind: "unknown" };

/** A made-up alert that says what it is. */
function testCard(at: Date, by: string | null): NotifiedOccurrence {
  return {
    kind: "fired",
    severity: "info",
    title: "Achtung test card",
    summary: `${by === null ? "Sent" : `${by} sent this`} from Achtung to check this channel. Nothing is wrong.`,
    labels: { alertname: "AchtungTestCard" },
    annotations: {},
    links: [],
    instance: "achtung",
    channel: "test",
    startsAt: at,
    endsAt: null,
    eventAt: at,
    firedInDay: 1,
  };
}

/** Per destination: the posts in the current window, and a throttle's end. */
function pacing() {
  const throttledUntil = new Map<string, number>();
  const posts = new Map<string, number[]>();
  return {
    blocked: (destinations: readonly string[], at: number) =>
      destinations.filter((id) => {
        const recent = (posts.get(id) ?? []).filter((time) => time > at - budget.windowMs);
        posts.set(id, recent);
        return (throttledUntil.get(id) ?? 0) > at || recent.length >= budget.posts;
      }),
    /** Until when the destination gets nothing, or null when it may get a card now. */
    heldUntil: (destination: string, at: number): number | null => {
      const recent = (posts.get(destination) ?? []).filter((time) => time > at - budget.windowMs);
      const paced = recent.length >= budget.posts ? (recent[0] as number) + budget.windowMs : 0;
      const until = Math.max(throttledUntil.get(destination) ?? 0, paced);
      return until > at ? until : null;
    },
    posted: (destination: string, at: number) => {
      posts.set(destination, [...(posts.get(destination) ?? []), at]);
    },
    throttle: (destination: string, until: number) => {
      throttledUntil.set(destination, until);
    },
  };
}

/** Why the delivery is ended without posting it, or null to post it. */
async function refusal(
  db: Database,
  delivery: ClaimedDelivery,
  destination: Destination | undefined,
  at: Date,
): Promise<{ readonly status: "failed" | "skipped"; readonly outcome: string } | null> {
  if (destination === undefined) {
    return { status: "failed", outcome: "no such destination" };
  }
  if (at.getTime() - delivery.createdAt.getTime() > giveUpAfterMs) {
    return { status: "failed", outcome: "gave up after 30 minutes" };
  }
  if (delivery.kind === "resolved" && (await firingBefore(db, delivery)) !== "sent") {
    return { status: "skipped", outcome: "its firing wasn't posted here" };
  }
  return null;
}

/** Records how the post went: done, or due again after a backoff or `Retry-After`. */
async function settle(
  db: Database,
  delivery: ClaimedDelivery,
  outcome: PostOutcome,
  done: Date,
  pace: ReturnType<typeof pacing>,
): Promise<Ending> {
  if (outcome.kind !== "retry") {
    await finishDelivery(db, delivery.id, outcome.kind, outcome.reason, done);
    return { status: outcome.kind, outcome: outcome.reason };
  }
  // A throttle holds the whole destination, for as long as it asks; a 429 that doesn't
  // say, for the first backoff. Also when this card gives up: the others are still due.
  const throttleMs = outcome.retryAfterMs ?? (/429/.test(outcome.reason) ? firstRetryMs : null);
  if (throttleMs !== null) {
    pace.throttle(delivery.destination, done.getTime() + Math.min(throttleMs, maxRetryAfterMs));
  }
  const backoff = firstRetryMs * 2 ** (delivery.attempts - 1);
  const next =
    done.getTime() + Math.min(Math.max(backoff, outcome.retryAfterMs ?? 0), maxRetryAfterMs);
  if (next - delivery.createdAt.getTime() > giveUpAfterMs) {
    const reason = `${outcome.reason}; gave up after ${delivery.attempts} attempts`;
    await finishDelivery(db, delivery.id, "failed", reason, done);
    return { status: "failed", outcome: reason };
  }
  await retryDelivery(db, delivery.id, outcome.reason, new Date(next));
  return { status: "retry", outcome: outcome.reason };
}

async function messageFor(
  db: Database,
  formats: ReadonlyMap<string, FormatOverrides>,
  delivery: ClaimedDelivery,
): Promise<unknown> {
  // As nobody: a chat sees the shared state, not anyone's reminders (ADR 0028).
  const occurrence = await findOccurrence(db, delivery.occurrenceId, null);
  if (occurrence === null) {
    throw new Error(`Delivery ${delivery.id} has no occurrence ${delivery.occurrenceId}`);
  }
  // A format since removed from the config falls back to the default.
  const format = formatOf(formats.get(delivery.format) ?? {});
  return teamsMessageOf(
    messageOf(format, {
      ...occurrence,
      kind: delivery.kind,
      // The event's state, not the occurrence's now: it may have changed since.
      endsAt: delivery.kind === "resolved" ? (occurrence.endsAt ?? delivery.eventAt) : null,
      eventAt: delivery.eventAt,
      firedInDay: await firedInDay(db, delivery.occurrenceId, delivery.eventAt),
    }),
  );
}
