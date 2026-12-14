import { z } from "zod";
import type { FormatOverrides } from "../domain/notification-message.ts";
import type { Api, Inbox } from "./api-contract.ts";
import { errorBody, severity, timestamp } from "./api-schemas.ts";
import { formatFrom } from "./notification-drafts.ts";
import { formatBody } from "./notification-route-schemas.ts";

// Trying the notification routing from the app (ADR 0031): the card a format makes of an
// alert, and a test card posted to a destination.

const textPair = z.object({ name: z.string(), value: z.string() });

const messageBody = z
  .object({
    state: z.enum(["firing", "firing-again", "still-firing", "resolved"]),
    severity,
    title: z.string(),
    subject: z.string().describe("What it is about, e.g. the namespace and the pod"),
    summary: z.string().nullable(),
    text: z.string().nullable(),
    startsAt: timestamp,
    endsAt: timestamp.nullable(),
    eventAt: timestamp,
    firedInDay: z.int().nonnegative().describe("How often it fired in the 24 hours up to this"),
    where: z.string().describe("Where it arrived, e.g. prod / payments"),
    facts: z.array(textPair),
    links: z.array(z.object({ title: z.string(), url: z.string() })),
    labels: z.array(textPair).describe("Sorted by name; empty when the format leaves them out"),
  })
  .describe("A card's content, in plain text, before Teams draws it")
  .meta({ id: "NotificationMessage" });

const previewRequest = z.object({
  occurrenceId: z.int().positive(),
  format: z.string().describe("The format's id; default is the built-in one, unless defined"),
  resolved: z.boolean().describe("The resolve's card instead of the firing's"),
  formats: z
    .array(formatBody)
    .max(100)
    .optional()
    .describe("Formats being edited, in place of the config's"),
});

export function registerNotificationToolRoutes(api: Api, inbox: Inbox): void {
  registerPreview(api, inbox);
  registerTestCard(api, inbox);
}

function registerPreview(api: Api, inbox: Inbox): void {
  api.post(
    "/api/notifications/preview",
    {
      schema: {
        tags: ["client"],
        operationId: "previewNotification",
        summary: "The card a format makes of an alert, without posting it",
        description:
          "422: the format isn't defined, or the formats wouldn't load. 404: no such occurrence.",
        body: previewRequest,
        response: { 200: messageBody, 404: errorBody, 422: errorBody },
      },
    },
    async (request, reply) => {
      const { occurrenceId, format, resolved, formats } = request.body;
      const chosen = formatNamed(inbox, format, formats);
      if (!chosen.ok) {
        return reply.code(422).send({ error: chosen.error });
      }
      const message = await inbox.notifications.preview(
        occurrenceId,
        chosen.format,
        resolved ? "resolved" : "fired",
      );
      if (message === null) {
        return reply.code(404).send({ error: "No such occurrence" });
      }
      return {
        ...message,
        startsAt: message.startsAt.toISOString(),
        endsAt: message.endsAt?.toISOString() ?? null,
        eventAt: message.eventAt.toISOString(),
        facts: [...message.facts],
        links: [...message.links],
        labels: [...message.labels],
      };
    },
  );
}

function registerTestCard(api: Api, inbox: Inbox): void {
  api.post(
    "/api/notifications/destinations/:id/test",
    {
      schema: {
        tags: ["client"],
        operationId: "sendNotificationTest",
        summary: "Post a test card to a destination now",
        description:
          "A made-up alert in the default format that says it is a test. It counts against the destination's pacing and isn't retried. " +
          "409: the destination is held (Retry-After or pacing). 502: Teams refused it or couldn't be reached. Send an empty object.",
        params: z.object({ id: z.string() }),
        body: z.object({}),
        response: {
          200: z.object({ outcome: z.string() }).meta({ id: "NotificationTestSent" }),
          404: errorBody,
          409: errorBody,
          502: errorBody,
        },
      },
    },
    async (request, reply) => {
      const by = request.viewer?.actor.name ?? null;
      const result = await inbox.notifications.sendTest(request.params.id, by);
      request.log.info(
        {
          actor: request.viewer?.actor.id ?? null,
          destination: request.params.id,
          result: result.kind,
        },
        "notification test card",
      );
      switch (result.kind) {
        case "sent":
          return { outcome: result.outcome };
        case "unknown":
          return reply.code(404).send({ error: "No such destination" });
        case "held":
          return reply.code(409).send({
            error: `The destination takes no card until ${result.until.toISOString()}: Teams asked to wait, or it had its 20 cards in 5 minutes.`,
          });
        case "failed":
          return reply.code(502).send({ error: `The card didn't go out: ${result.outcome}` });
      }
    },
  );
}

/** The format's overrides, from the formats being edited or the config's. */
function formatNamed(
  inbox: Inbox,
  id: string,
  drafts: z.output<typeof formatBody>[] | undefined,
): { ok: true; format: FormatOverrides } | { ok: false; error: string } {
  let formats = inbox.notifications.getConfig().formats;
  if (drafts !== undefined) {
    // Checked as the file would be, so a format that previews also saves.
    const checked = inbox.notificationEditing.checked({
      routing: { routes: [], formats: new Map(drafts.map((f) => [f.id, formatFrom(f)])) },
    });
    if (!checked.ok) {
      return checked;
    }
    formats = checked.routing.formats;
  }
  const format = formats.get(id);
  if (format === undefined && id !== "default") {
    return { ok: false, error: `No format ${id}` };
  }
  return { ok: true, format: format ?? {} };
}
