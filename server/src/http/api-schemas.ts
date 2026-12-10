import { z } from "zod";
import type { OccurrenceEvent } from "../domain/occurrence.ts";
import type { SilencedOccurrence } from "../domain/silence.ts";
import type { ChannelOverview, OccurrenceDetail } from "../services/inbox.ts";

// The public API's JSON shapes. They validate every response and generate
// api/openapi.yaml, which the macOS client is generated from. Changing a shape changes
// the client contract: ask first (AGENTS.md), then run `pnpm run api:generate`.
// Adding a field is safe for existing clients. Adding an enum value is not: generated
// Swift enums are closed, so regenerate the client in the same change.

export const timestamp = z.iso.datetime({ offset: true });
export const labelSet = z.record(z.string(), z.string());
const changeKind = z.enum(["fired", "resolved", "reopened", "resent", "reminded"]);
const eventKind = z.enum([
  ...changeKind.options,
  "reminder_set",
  "reminder_cancelled",
  "silenced",
  "silence_ended",
]);
export const severity = z.enum(["critical", "warning", "info", "unknown"]);

export const errorBody = z.object({ error: z.string() }).meta({ id: "Error" });

export const actorBody = z
  .object({ id: z.int().positive(), name: z.string() })
  .describe("A person, as shown next to what they did")
  .meta({ id: "Actor" });

export const channelBody = z
  .object({
    instance: z.string().describe("The sending system the channel belongs to, e.g. a cluster"),
    slug: z.string(),
    firing: z.int().nonnegative().describe("Occurrences in the channel that are firing now"),
    lastEventAt: timestamp.nullable().describe("Latest event in the channel"),
  })
  .meta({ id: "Channel" });

export const occurrenceBody = z
  .object({
    id: z.int().positive(),
    instance: z.string().describe("The instance of the channel"),
    channel: z.string(),
    source: z.string(),
    sourceKey: z.string().describe("Identity of the alert in its source, e.g. a fingerprint"),
    status: z.enum(["firing", "resolved"]),
    severity,
    title: z.string(),
    summary: z.string().nullable(),
    labels: labelSet,
    annotations: labelSet,
    links: z.array(z.object({ kind: z.enum(["source", "runbook", "dashboard"]), url: z.string() })),
    startsAt: timestamp,
    endsAt: timestamp.nullable().describe("Set exactly when the status is resolved"),
    firstReceivedAt: timestamp,
    lastReceivedAt: timestamp,
    lastEventAt: timestamp.describe(
      "Last time it fired, resolved, reopened or was resent (at most hourly, while firing), " +
        "or, for you only, when your reminder on it came due (ADR 0028). Lists are in this order",
    ),
    lastEventKind: changeKind.describe(
      "What happened at lastEventAt; resent: Alertmanager repeated an alert that is still firing; " +
        "reminded: a reminder set on it came due (ADR 0025): yours, or an everyone's one (ADR 0028)",
    ),
    notificationCount: z.int().positive(),
    remindAt: timestamp
      .nullable()
      .describe(
        "When your reminder on it (or an everyone's one, the earlier) comes due and resurfaces it; " +
          "null when none is pending (ADR 0025, ADR 0028)",
      ),
    silencedUntil: timestamp
      .nullable()
      .describe(
        "When the Alertmanager silence muting this alert ends; null when none does, or when its Alertmanager can't be asked",
      ),
  })
  .meta({ id: "Occurrence" });

const eventBody = z
  .object({
    id: z.int().positive(),
    kind: eventKind.describe(
      "reminder_set, reminder_cancelled, silenced and silence_ended don't move the occurrence's " +
        "lastEventAt; reminded, when the reminder came due, does (ADR 0025). silenced and " +
        "silence_ended: silenced, or its own silence ended, through Achtung (ADR 0028)",
    ),
    cause: z
      .enum(["vanished"])
      .nullable()
      .describe(
        "Null when a notification caused the event. vanished: a resolve Achtung recorded " +
          "itself, because the alert was gone from its Alertmanager",
      ),
    recordedAt: timestamp,
    remindAt: timestamp
      .nullable()
      .describe("The time a reminder_set event set the reminder for; null for any other kind"),
    silencedUntil: timestamp
      .nullable()
      .describe("When a silenced event's silence ends; null for any other kind"),
    actor: actorBody
      .nullable()
      .describe(
        "Who did it (ADR 0028). Null: a notification or Achtung itself caused it, or it was " +
          "done before sign-in, or without signing in while that was optional",
      ),
  })
  .meta({ id: "Event" });

export const occurrenceDetailBody = z
  .object({
    occurrence: occurrenceBody,
    events: z.array(eventBody).describe("Oldest first"),
    otherOccurrences: z
      .array(occurrenceBody)
      .describe("Other occurrences of the same alert, newest first, at most 20"),
    metricPanels: z
      .array(z.string())
      .optional()
      .describe(
        "The graphs GET /api/occurrences/{id}/metrics/{panel} has for it, e.g. pod-cpu (ADR 0026): " +
          "none when its instance has no metrics backend or the alert names nothing a panel shows. " +
          "A string, not an enum, so a client skips the panels it doesn't know. Always sent; " +
          "absent from servers before graphs",
      ),
  })
  .meta({ id: "OccurrenceDetail" });

export const channelListBody = z
  .object({ channels: z.array(channelBody) })
  .meta({ id: "ChannelList" });

export const occurrencePageBody = z
  .object({
    occurrences: z.array(occurrenceBody),
    nextCursor: z
      .string()
      .nullable()
      .describe("Pass as cursor for the next page; null on the last"),
  })
  .meta({ id: "OccurrencePage" });

export function toChannelBody(channel: ChannelOverview): z.infer<typeof channelBody> {
  return { ...channel, lastEventAt: channel.lastEventAt?.toISOString() ?? null };
}

export function toOccurrenceBody(occurrence: SilencedOccurrence): z.infer<typeof occurrenceBody> {
  return {
    ...occurrence,
    links: [...occurrence.links],
    startsAt: occurrence.startsAt.toISOString(),
    endsAt: occurrence.endsAt?.toISOString() ?? null,
    firstReceivedAt: occurrence.firstReceivedAt.toISOString(),
    lastReceivedAt: occurrence.lastReceivedAt.toISOString(),
    lastEventAt: occurrence.lastEventAt.toISOString(),
    remindAt: occurrence.remindAt?.toISOString() ?? null,
    silencedUntil: occurrence.silencedUntil?.toISOString() ?? null,
  };
}

function toEventBody(event: OccurrenceEvent): z.infer<typeof eventBody> {
  return {
    ...event,
    recordedAt: event.recordedAt.toISOString(),
    remindAt: event.remindAt?.toISOString() ?? null,
    silencedUntil: event.silencedUntil?.toISOString() ?? null,
  };
}

export function toOccurrenceDetailBody(
  detail: OccurrenceDetail,
): z.infer<typeof occurrenceDetailBody> {
  return {
    occurrence: toOccurrenceBody(detail.occurrence),
    events: detail.events.map(toEventBody),
    otherOccurrences: detail.otherOccurrences.map(toOccurrenceBody),
    metricPanels: [...detail.metricPanels],
  };
}
