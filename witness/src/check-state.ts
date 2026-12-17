import type { Check } from "./config.ts";
import type { BeatPayload } from "./payload.ts";
import { type Failure, failedRules } from "./rules.ts";

/** How long after a failed delivery to Grafana IRM the check tries again. */
export const retryDelayMs = 60_000;

/** How long a notification may wait for IRM before the witness counts as unable to alert. */
const deliveryPatienceMs = 5 * 60_000;

/** Why a check has an open incident. */
export type Reason =
  // No beat arrived by the deadline.
  | { readonly kind: "missing"; readonly since: number }
  // Beats arrive, but their payload fails the check's rules.
  | { readonly kind: "failing"; readonly since: number; readonly failures: readonly Failure[] };

/** What Grafana IRM is told: an alert for an incident, or its resolve. */
export interface Notification {
  /** The incident's id. IRM groups by it, so a repeat never opens a second alert group. */
  readonly alertId: string;
  readonly state: "alerting" | "ok";
  readonly title: string;
  readonly message: string;
}

/** A notification IRM hasn't accepted, and since when its incident has had one waiting. */
export interface Undelivered extends Notification {
  readonly waitingSince: number;
}

/** Everything one check's Durable Object stores. Times are Unix milliseconds. */
export interface CheckState {
  readonly checkId: string;
  readonly lastBeat: { readonly receivedAt: number; readonly payload: BeatPayload | null } | null;
  /** When the check goes missing unless a beat arrives first. */
  readonly deadline: number;
  readonly incident: { readonly alertId: string; readonly reason: Reason } | null;
  /** Notifications not yet delivered, oldest first, at most one per incident. */
  readonly outbox: readonly Undelivered[];
  /** The last notification IRM accepted. */
  readonly lastSent: {
    readonly alertId: string;
    readonly state: "alerting" | "ok";
    readonly at: number;
  } | null;
}

export type Status = "waiting" | "ok" | "failing" | "missing";

export function statusOf(state: CheckState): Status {
  if (state.incident !== null) {
    return state.incident.reason.kind;
  }
  return state.lastBeat === null ? "waiting" : "ok";
}

function patienceMs(check: Check): number {
  return (check.intervalSeconds + check.graceSeconds) * 1000;
}

/** A check watched from `now` on: without a first beat by its deadline, it is missing. */
export function armed(check: Check, now: number): CheckState {
  return {
    checkId: check.id,
    lastBeat: null,
    deadline: now + patienceMs(check),
    incident: null,
    outbox: [],
    lastSent: null,
  };
}

/** A beat arrived at `now`: the deadline moves out, and the payload is judged. */
export function beaten(
  state: CheckState,
  check: Check,
  payload: BeatPayload | null,
  now: number,
): CheckState {
  const next = {
    ...state,
    lastBeat: { receivedAt: now, payload },
    deadline: now + patienceMs(check),
  };
  const failures = failedRules(check.rules, payload, now);
  if (failures.length > 0) {
    return failing(next, failures, now);
  }
  if (next.incident === null) {
    return next;
  }
  return queued({ ...next, incident: null }, now, {
    alertId: next.incident.alertId,
    state: "ok",
    title: `Dead man's switch: ${check.id} is beating again`,
    message: `A heartbeat arrived at ${iso(now)}, and it passes the check's rules.`,
  });
}

function failing(state: CheckState, failures: readonly Failure[], now: number): CheckState {
  const open = state.incident;
  const known = open?.reason.kind === "failing" ? open.reason : null;
  const incident = {
    alertId: open?.alertId ?? alertId(state.checkId, now),
    reason: { kind: "failing" as const, since: known?.since ?? now, failures },
  };
  // The same rules as on the last beat: the details are kept current, IRM is not told again.
  if (known !== null && rulesOf(known.failures) === rulesOf(failures)) {
    return { ...state, incident };
  }
  return queued({ ...state, incident }, now, {
    alertId: incident.alertId,
    state: "alerting",
    title: `Dead man's switch: ${state.checkId} is beating, but its payload fails`,
    message: failures.map((failure) => `- ${failure.detail}`).join("\n"),
  });
}

function rulesOf(failures: readonly Failure[]): string {
  return failures
    .map((failure) => failure.rule)
    .sort()
    .join(" ");
}

/**
 * The deadline may have passed at `now`: if it has, the check is missing. Calling it again
 * for the same deadline changes nothing, so a retried alarm alerts once.
 */
export function missed(state: CheckState, check: Check, now: number): CheckState {
  if (now < state.deadline || state.incident?.reason.kind === "missing") {
    return state;
  }
  const incident = {
    alertId: state.incident?.alertId ?? alertId(state.checkId, state.deadline),
    reason: { kind: "missing" as const, since: state.deadline },
  };
  const last = state.lastBeat === null ? "never" : iso(state.lastBeat.receivedAt);
  return queued({ ...state, incident }, now, {
    alertId: incident.alertId,
    state: "alerting",
    title: `Dead man's switch: ${state.checkId} stopped beating`,
    message:
      `No heartbeat by ${iso(state.deadline)}; the last one arrived: ${last}. ` +
      `Expected every ${check.intervalSeconds} s, with ${check.graceSeconds} s of grace.`,
  });
}

/** The first notification of the outbox was accepted by IRM at `now`. */
export function delivered(state: CheckState, now: number): CheckState {
  const [sent, ...outbox] = state.outbox;
  if (sent === undefined) {
    return state;
  }
  return { ...state, outbox, lastSent: { alertId: sent.alertId, state: sent.state, at: now } };
}

/**
 * When the check's Durable Object must wake up next: at the deadline, unless the check is
 * already missing, or sooner to retry a delivery. Null when it has nothing to wait for.
 */
export function wakeAt(state: CheckState, now: number): number | null {
  const deadline = state.incident?.reason.kind === "missing" ? null : state.deadline;
  if (state.outbox.length === 0) {
    return deadline;
  }
  const retry = now + retryDelayMs;
  return deadline === null ? retry : Math.min(deadline, retry);
}

// Stable for an incident: the check and the moment it began (for a missed beat, its deadline).
function alertId(checkId: string, startedAt: number): string {
  return `achtung-witness:${checkId}:${startedAt}`;
}

// A newer notification of the same incident replaces one that was never delivered, and
// has waited as long as that one.
function queued(state: CheckState, now: number, notification: Notification): CheckState {
  const replaced = state.outbox.find((waiting) => waiting.alertId === notification.alertId);
  const others = state.outbox.filter((waiting) => waiting !== replaced);
  const waitingSince = replaced?.waitingSince ?? now;
  return { ...state, outbox: [...others, { ...notification, waitingSince }] };
}

/**
 * Whether IRM has refused, or not answered, something of this check for so long that the
 * witness can't be said to alert. A short IRM outage is not that: deliveries are retried.
 */
export function cannotDeliver(state: CheckState, now: number): boolean {
  return state.outbox.some((waiting) => now - waiting.waitingSince > deliveryPatienceMs);
}

function iso(time: number): string {
  return new Date(time).toISOString();
}
