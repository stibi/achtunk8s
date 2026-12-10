import type { FastifyReply } from "fastify";
import { z } from "zod";
import type { ReminderResult } from "../services/reminders.ts";
import type { Api, Inbox } from "./api-contract.ts";
import { errorBody, occurrenceBody, timestamp, toOccurrenceBody } from "./api-schemas.ts";

const params = z.object({ id: z.coerce.number().int().positive() });
const response = { 200: occurrenceBody, 400: errorBody, 404: errorBody };

const reminderRequest = z.object({
  remindAt: timestamp.describe(
    "When to resurface the occurrence: in the future, at most a year ahead. The client turns " +
      "'tomorrow morning' into this instant in the user's time zone; the server stores instants only",
  ),
});

export function registerReminderRoutes(api: Api, inbox: Inbox): void {
  api.put(
    "/api/occurrences/:id/reminder",
    {
      schema: {
        tags: ["client"],
        operationId: "setOccurrenceReminder",
        summary: "Remind about the occurrence at a time: it resurfaces then",
        description:
          "Sets your reminder on the occurrence, replacing yours, and records a reminder_set event " +
          "that everyone sees in its history. At remindAt the server records a reminded event; for you " +
          "the occurrence's lastEventAt becomes that time and lastEventKind reminded, so it is unread " +
          "again and notifies, whatever its state by then. Others see no change (ADR 0028). Without a " +
          "token, while sign-in is optional, the reminder is everyone's and resurfaces for all, as " +
          "ADR 0025 had it; a person setting one takes an everyone's reminder over. " +
          "400: remindAt is not in the future, or over a year ahead.",
        params,
        body: reminderRequest,
        response,
      },
    },
    async (request, reply) =>
      answer(
        await inbox.setOccurrenceReminder(
          request.viewer,
          request.params.id,
          new Date(request.body.remindAt),
        ),
        reply,
      ),
  );

  api.delete(
    "/api/occurrences/:id/reminder",
    {
      schema: {
        tags: ["client"],
        operationId: "cancelOccurrenceReminder",
        summary: "Cancel the occurrence's reminder",
        description:
          "Cancels your reminder on the occurrence, and an everyone's one, and records a reminder_cancelled event. " +
          "Cancelling when none is pending is not an error, and records nothing (ADR 0025).",
        params,
        response,
      },
    },
    async (request, reply) =>
      answer(await inbox.cancelOccurrenceReminder(request.viewer, request.params.id), reply),
  );
}

function answer(result: ReminderResult, reply: FastifyReply) {
  switch (result.kind) {
    case "changed":
      return toOccurrenceBody(result.occurrence);
    case "not-found":
      return reply.code(404).send({ error: "Occurrence not found" });
    case "invalid":
      return reply.code(400).send({ error: result.reason });
  }
}
