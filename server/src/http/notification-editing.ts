import { z } from "zod";
import type { Api, Inbox } from "./api-contract.ts";
import { errorBody, timestamp } from "./api-schemas.ts";
import { draftFields, draftOf, oneDraft } from "./notification-drafts.ts";

// Saving the chat notification routing from the app, and its history (ADR 0031). Anyone
// signed in may save (ADR 0028's rule for shared settings); each version records who.

const saveBody = z
  .object({
    baseVersion: z
      .string()
      .min(1)
      .describe("editing.version from GET /api/notifications/config, which this edit started from"),
    ...draftFields,
  })
  .refine(oneDraft, "routing or yaml, exactly one");

const savedBody = z
  .object({ version: z.string().describe("The new version, for the next save") })
  .meta({ id: "NotificationConfigSaved" });

const versionSummary = z.object({
  id: z.int().positive(),
  savedAt: timestamp,
  origin: z
    .enum(["app", "outside"])
    .describe("app: saved in the app; outside: a change to the file the server found"),
  savedBy: z.string().nullable().describe("Who saved it; null outside the app or without sign-in"),
});

const versionsBody = z
  .object({
    versions: z
      .array(versionSummary.meta({ id: "NotificationConfigVersionSummary" }))
      .describe("Newest first, at most 200"),
  })
  .meta({ id: "NotificationConfigVersions" });

const versionBody = versionSummary
  .extend({ yaml: z.string().describe("The file as it was") })
  .meta({ id: "NotificationConfigVersion" });

const labelsBody = z
  .object({
    labels: z
      .array(
        z
          .object({
            name: z.string(),
            values: z
              .array(z.object({ value: z.string(), count: z.int().positive() }))
              .describe("The most frequent first, at most 20"),
          })
          .meta({ id: "NotificationLabel" }),
      )
      .describe("By name"),
  })
  .describe("The labels of the alerts that changed in the last 7 days, counted by occurrence")
  .meta({ id: "NotificationLabels" });

export function registerNotificationEditingRoutes(api: Api, inbox: Inbox): void {
  registerSave(api, inbox);
  registerHistory(api, inbox);
}

function registerSave(api: Api, inbox: Inbox): void {
  api.put(
    "/api/notifications/config",
    {
      schema: {
        tags: ["client"],
        operationId: "saveNotificationConfig",
        summary: "Save the chat notification routing",
        description:
          "Checks it as the server checks its file, writes it into the ConfigMap the file is mounted from, uses it at once and records it in the history. " +
          "422: it wouldn't load, with the field and why. 409: someone saved since baseVersion; reload and redo. " +
          "403: the routing can't be saved from the app (the reason says why). 502: Kubernetes refused or couldn't be reached.",
        body: saveBody,
        response: {
          200: savedBody,
          403: errorBody,
          409: errorBody,
          422: errorBody,
          502: errorBody,
        },
      },
    },
    async (request, reply) => {
      const draft = draftOf(request.body);
      if (!draft.ok) {
        return reply.code(422).send({ error: draft.error });
      }
      const actorId = request.viewer?.actor.id ?? null;
      const result = await inbox.notificationEditing.save(
        draft.draft,
        request.body.baseVersion,
        actorId,
      );
      if (result.kind === "saved") {
        request.log.info({ actor: actorId }, "notification routing saved");
        return { version: result.version };
      }
      if (result.kind === "invalid") {
        return reply.code(422).send({ error: result.error });
      }
      if (result.kind === "conflict") {
        return reply.code(409).send({
          error:
            "Someone saved the routing since you opened it. Reload it and make your change again.",
        });
      }
      if (result.kind === "readOnly") {
        return reply.code(403).send({ error: result.reason });
      }
      request.log.error({ reason: result.reason }, "notification routing not saved");
      return reply.code(502).send({ error: `Kubernetes didn't take it: ${result.reason}` });
    },
  );
}

function registerHistory(api: Api, inbox: Inbox): void {
  api.get(
    "/api/notifications/config/versions",
    {
      schema: {
        tags: ["client"],
        operationId: "listNotificationConfigVersions",
        summary: "The routing's history",
        response: { 200: versionsBody },
      },
    },
    async () => ({
      versions: (await inbox.notificationEditing.listVersions()).map((version) => ({
        ...version,
        savedAt: version.savedAt.toISOString(),
      })),
    }),
  );
  api.get(
    "/api/notifications/config/versions/:id",
    {
      schema: {
        tags: ["client"],
        operationId: "getNotificationConfigVersion",
        summary: "One version of the routing, with its file",
        params: z.object({ id: z.coerce.number().int().positive() }),
        response: { 200: versionBody, 404: errorBody },
      },
    },
    async (request, reply) => {
      const version = await inbox.notificationEditing.getVersion(request.params.id);
      if (version === null) {
        return reply.code(404).send({ error: "No such version" });
      }
      return { ...version, savedAt: version.savedAt.toISOString() };
    },
  );
  api.get(
    "/api/notifications/labels",
    {
      schema: {
        tags: ["client"],
        operationId: "listNotificationLabels",
        summary: "Label names and their frequent values, for writing a route",
        response: { 200: labelsBody },
      },
    },
    async () => ({
      labels: (await inbox.notifications.labels()).map(({ name, values }) => ({
        name,
        values: values.map(({ value, count }) => ({ value, count })),
      })),
    }),
  );
}
