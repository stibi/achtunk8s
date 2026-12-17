import type { Rule } from "./config.ts";
import type { BeatPayload } from "./payload.ts";

/** One thing a beat's payload got wrong. `rule` names it the same way on every beat. */
export interface Failure {
  readonly rule: string;
  readonly detail: string;
}

/** What the payload of a beat received at `now` fails of the check's rules. */
export function failedRules(
  rules: readonly Rule[],
  payload: BeatPayload | null,
  now: number,
): Failure[] {
  if (rules.length === 0) {
    return [];
  }
  if (payload === null) {
    return [{ rule: "payload", detail: "the beat carried no payload" }];
  }
  return rules.flatMap((rule) => {
    if (rule.kind === "last-ingest") {
      return tooOld("last-ingest", "last ingest", payload.lastIngestAt, rule.maxAgeSeconds, now);
    }
    return rule.instances.flatMap((instance) =>
      tooOld(
        `watchdog:${instance}`,
        `${instance}'s Watchdog`,
        payload.watchdogs[instance],
        rule.maxAgeSeconds,
        now,
      ),
    );
  });
}

function tooOld(
  rule: string,
  what: string,
  seenAt: string | null | undefined,
  maxAgeSeconds: number,
  now: number,
): Failure[] {
  if (seenAt === undefined) {
    return [{ rule, detail: `${what} is not in the payload` }];
  }
  if (seenAt === null) {
    return [{ rule, detail: `${what} was never seen` }];
  }
  const ageSeconds = Math.floor((now - Date.parse(seenAt)) / 1000);
  if (ageSeconds <= maxAgeSeconds) {
    return [];
  }
  return [{ rule, detail: `${what} is ${ageSeconds} s old, the limit is ${maxAgeSeconds} s` }];
}
