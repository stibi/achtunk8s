import { z } from "zod";
import type { Api, Inbox } from "./api-contract.ts";
import { errorBody } from "./api-schemas.ts";
import { draftFields, draftOf } from "./notification-drafts.ts";
import {
  checkBody,
  checkReply,
  configBody,
  configReply,
  destinationsBody,
  destinationsReply,
} from "./notification-schemas.ts";

// Reading the chat notification routing from the app (ADR 0031).

export function registerNotificationRoutes(api: Api, inbox: Inbox): void {
  api.get(
    "/api/notifications/config",
    {
      schema: {
        tags: ["client"],
        operationId: "getNotificationConfig",
        summary: "The chat notification routing as the server uses it now",
        response: { 200: configBody },
      },
    },
    async () => configReply(inbox),
  );
  api.get(
    "/api/notifications/destinations",
    {
      schema: {
        tags: ["client"],
        operationId: "listNotificationDestinations",
        summary: "How each chat destination is doing",
        response: { 200: destinationsBody },
      },
    },
    async () => destinationsReply(inbox),
  );
  api.post(
    "/api/notifications/check",
    {
      schema: {
        tags: ["client"],
        operationId: "checkNotificationRouting",
        summary: "What the routing would have posted in the last 7 days",
        description:
          "Replays routes over the alerts that fired or reopened in the window: the ones in use when the body is empty, " +
          "else the draft in routing or yaml (not both). 422: the draft wouldn't load, with the field and why.",
        body: z
          .object(draftFields)
          .refine(
            (body) => body.routing === undefined || body.yaml === undefined,
            "routing or yaml, not both",
          ),
        response: { 200: checkBody, 422: errorBody },
      },
    },
    async (request, reply) => {
      if (request.body.routing === undefined && request.body.yaml === undefined) {
        return checkReply(inbox);
      }
      const draft = draftOf(request.body);
      const checked = draft.ok ? inbox.notificationEditing.checked(draft.draft) : draft;
      if (!checked.ok) {
        return reply.code(422).send({ error: checked.error });
      }
      return checkReply(inbox, { routes: checked.routing.routes, yaml: checked.text });
    },
  );
}
