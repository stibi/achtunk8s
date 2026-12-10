import fastifySwagger from "@fastify/swagger";
import Fastify, { type FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { Config } from "../config.ts";
import type { Changes } from "../services/changes.ts";
import type { SourceAdapter } from "../sources/source-adapter.ts";
import { type Inbox, registerApiRoutes } from "./api.ts";
import { registerAccountRoutes, registerEnrolRoute, requireSignIn, type SignIn } from "./auth.ts";
import { type EventStreamOptions, registerEventRoutes } from "./events.ts";
import { type HandlerApiOptions, registerHandlerRoutes } from "./handler-api.ts";
import { registerHealthRoutes } from "./health.ts";
import { type Ingest, registerIngestRoutes } from "./ingest.ts";
import { openApiTransform, openApiTransformObject } from "./openapi.ts";

/** The use cases the routes call; src/main.ts binds them to the database. */
export type Services = Inbox & { readonly ingest: Ingest; readonly changes: Changes };

export interface AppOptions {
  readonly logLevel: Config["logLevel"] | "silent";
  readonly sources: readonly SourceAdapter[];
  readonly services: Services;
  /** Sign-in (ADR 0028): the identity use cases and whether sign-in is required. */
  readonly signIn: SignIn;
  readonly checkReady: () => Promise<void>;
  /** Where log lines go; stdout when absent. Tests pass a stream to assert on logs. */
  readonly logStream?: { write(line: string): void };
  /** The change stream's timing and limit; its defaults otherwise. */
  readonly events?: EventStreamOptions;
  /** The handler API's tokens (ADR 0023) and its claim waits; no tokens when absent. */
  readonly handlers?: HandlerApiOptions;
}

export function buildApp(options: AppOptions): FastifyInstance {
  const logger =
    options.logStream === undefined
      ? { level: options.logLevel }
      : { level: options.logLevel, stream: options.logStream };
  const app = Fastify({ logger });

  // Zod route schemas validate requests and responses, and generate the OpenAPI document.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler((error, _request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.code(400).send({ error: error.message });
    }
    // Client errors Fastify raises itself, e.g. a body that is not JSON: keep the reason.
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send({ error: (error as Error).message });
    }
    throw error;
  });
  app.register(fastifySwagger, {
    openapi: {
      info: {
        title: "Achtung",
        description:
          "Self-hosted alert inbox. Client routes need a device token (ADR 0028); without one, " +
          "or with one that was revoked, they answer 401 with WWW-Authenticate: Bearer. " +
          "The handler API takes a handler's token instead (ADR 0023).",
        version: "0.1.0",
      },
      components: {
        securitySchemes: {
          bearer: {
            type: "http",
            scheme: "bearer",
            description:
              "The device token POST /api/enrol issued. Missing (once sign-in is required), " +
              "unknown or revoked: 401 on any route that needs it.",
          },
        },
      },
      security: [{ bearer: [] }],
    },
    transform: openApiTransform,
    transformObject: openApiTransformObject,
  });

  // Registered as a plugin, after swagger, so swagger sees every route.
  app.register(async (routes) => {
    registerHealthRoutes(routes, options.checkReady);
    registerIngestRoutes(routes, options.sources, options.services.ingest);
    registerEnrolRoute(routes, options.signIn);
    // Its own plugin, so the sign-in hook covers these routes only.
    routes.register(async (signedIn) => {
      requireSignIn(signedIn, options.signIn);
      registerApiRoutes(signedIn, options.services);
      registerAccountRoutes(signedIn.withTypeProvider<ZodTypeProvider>(), options.signIn);
      registerEventRoutes(
        signedIn,
        options.services.changes,
        options.signIn.identity,
        options.events,
      );
    });
    // Not behind sign-in: a handler is a program with a token of its own (ADR 0023). Where
    // people must sign in, a handler must have one: without any configured, none gets in.
    registerHandlerRoutes(routes, options.services.handovers, options.services.changes, {
      ...options.handlers,
      tokens: options.handlers?.tokens ?? (options.signIn.required ? new Map() : null),
    });
  });
  return app;
}
