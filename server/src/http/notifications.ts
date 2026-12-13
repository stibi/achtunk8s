import { z } from "zod";
import type { Api, Inbox } from "./api-contract.ts";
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
          "Replays the current routes over the alerts that fired or reopened in the window. Send an empty object.",
        body: z.object({}),
        response: { 200: checkBody },
      },
    },
    async () => checkReply(inbox),
  );
}
