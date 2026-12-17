import { z } from "zod";

const timestamp = z.iso.datetime({ offset: true });

/**
 * What a beat may carry, version 1: the sender's own view of the alert path, which the
 * check's rules judge (the "deep heartbeat"). A beat without a body only says "alive".
 * Unknown fields are dropped, so a sender may add one before the witness knows it; a
 * change of meaning needs a new `v`.
 */
const beatPayloadSchema = z.object({
  v: z.literal(1),
  /** When the sender last ingested a notification from anywhere; null if never. */
  lastIngestAt: timestamp.nullable(),
  /** Per Alertmanager instance: when its Watchdog last reached the sender; null if never. */
  watchdogs: z.record(z.string().min(1).max(63), timestamp.nullable()),
});

export type BeatPayload = z.infer<typeof beatPayloadSchema>;

export type ParsedBody =
  | { readonly ok: true; readonly payload: BeatPayload | null }
  | { readonly ok: false; readonly error: string };

/** A beat's body: empty for a plain liveness beat, else a version 1 payload as JSON. */
export function parseBeatBody(body: string): ParsedBody {
  if (body.trim() === "") {
    return { ok: true, payload: null };
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { ok: false, error: "the body is not valid JSON" };
  }
  const parsed = beatPayloadSchema.safeParse(value);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`,
    );
    return { ok: false, error: `not a version 1 payload: ${problems.join("; ")}` };
  }
  return { ok: true, payload: parsed.data };
}
