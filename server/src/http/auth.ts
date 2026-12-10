import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { SignedIn, Viewer } from "../domain/identity.ts";
import type { Device, Identity } from "../services/identity.ts";
import type { Api } from "./api-contract.ts";
import { actorBody, errorBody, timestamp } from "./api-schemas.ts";

// Sign-in (ADR 0028): every client route needs `Authorization: Bearer <device token>`,
// except while sign-in is optional (`AUTH_REQUIRED=false`, the rollout), when a request
// without one is served anonymously. A token that isn't valid is refused either way, so
// a client always learns it was signed out.

declare module "fastify" {
  interface FastifyRequest {
    /** Who is asking; null only while sign-in is optional. Set by the sign-in hook. */
    viewer: Viewer;
  }
}

/** What the routes need of sign-in. */
export interface SignIn {
  readonly identity: Identity;
  /** `AUTH_REQUIRED`: false only during the rollout. */
  readonly required: boolean;
}

const bearer = /^Bearer (\S+)$/i;

function unauthorized(reply: FastifyReply, error: string, invalidToken: boolean) {
  return reply
    .code(401)
    .header(
      "www-authenticate",
      invalidToken ? 'Bearer realm="achtung", error="invalid_token"' : 'Bearer realm="achtung"',
    )
    .send({ error });
}

/** Adds the hook that signs in every request of `scope`'s routes. */
export function requireSignIn(scope: FastifyInstance, { identity, required }: SignIn): void {
  scope.decorateRequest("viewer", null);
  scope.addHook("onRequest", async (request, reply) => {
    const header = request.headers.authorization;
    if (header === undefined) {
      if (required) {
        return unauthorized(reply, "Sign in to use this server", false);
      }
      request.viewer = null;
      return;
    }
    const token = bearer.exec(header)?.[1];
    const signedIn = token === undefined ? null : await identity.authenticate(token);
    if (signedIn === null) {
      return unauthorized(reply, "This device is signed out: sign in again", true);
    }
    request.viewer = signedIn;
  });
}

const signedInOnly = (request: FastifyRequest, reply: FastifyReply): SignedIn | null => {
  if (request.viewer === null) {
    void unauthorized(reply, "Sign in to use this server", false);
  }
  return request.viewer;
};

const tags = () => ["client"];

const deviceBody = z
  .object({
    id: z.int().positive(),
    name: z.string(),
    createdAt: timestamp,
    lastUsedAt: timestamp.describe("Accurate to a minute"),
  })
  .meta({ id: "Device" });

const signedInBody = z
  .object({ actor: actorBody, device: deviceBody })
  .describe("Who signed in, on which device")
  .meta({ id: "SignedIn" });

const deviceListBody = z
  .object({ devices: z.array(deviceBody).describe("The oldest first") })
  .meta({ id: "DeviceList" });

const meBody = z
  .object({
    signIn: z
      .enum(["optional", "required"])
      .describe(
        "required: every client route needs a token. optional: the server is being moved to " +
          "sign-in (AUTH_REQUIRED=false) and serves requests without one too",
      ),
    me: signedInBody
      .nullable()
      .describe("Who signed in, on which device; null for a request without a token"),
  })
  .meta({ id: "Me" });

const enrolRequest = z.object({
  code: z
    .string()
    .max(100)
    .describe("The invite code, as typed: case, spaces and dashes don't matter"),
  name: z
    .string()
    .max(1000)
    .describe(
      "Your display name, for a code that invites a new person. A code for another device " +
        "of yours keeps the name you have; the answer says who signed in",
    ),
  deviceName: z.string().max(1000).describe("This device's name, as the device list shows it"),
});

const enrolResponse = z
  .object({
    token: z
      .string()
      .describe(
        "The device's token: send it as Authorization: Bearer. Shown only here; keep it secret",
      ),
    me: signedInBody,
  })
  .meta({ id: "Enrolment" });

const inviteRequest = z.object({
  kind: z
    .enum(["person", "device"])
    .describe("person: someone new joins. device: another device of yours signs in as you"),
});

const inviteBody = z
  .object({
    code: z.string().describe("Shown only here. Valid once, until expiresAt"),
    expiresAt: timestamp,
  })
  .meta({ id: "Invite" });

const toDeviceBody = (device: Device): z.infer<typeof deviceBody> => ({
  ...device,
  createdAt: device.createdAt.toISOString(),
  lastUsedAt: device.lastUsedAt.toISOString(),
});

/** Enrolment attempts allowed per minute, all callers together (plan, section 6). */
const enrolmentsPerMinute = 30;

/** The one public client route: exchanging an invite code for a token. */
export function registerEnrolRoute(app: FastifyInstance, { identity }: SignIn): void {
  const api = app.withTypeProvider<ZodTypeProvider>();
  // A fixed window, in memory: per replica, like the change stream.
  let window = { startedAt: 0, attempts: 0 };
  api.post(
    "/api/enrol",
    {
      schema: {
        tags: tags(),
        operationId: "enrol",
        summary: "Sign this device in with an invite code",
        description:
          "Exchanges a one-time invite code for this device's token (ADR 0028). Needs no token. " +
          "400: the code is not valid (wrong, used, expired or revoked: one answer for all) or a " +
          "name is empty. 429: too many attempts; try again in a minute.",
        security: [],
        body: enrolRequest,
        response: { 200: enrolResponse, 400: errorBody, 429: errorBody },
      },
    },
    async (request, reply) => {
      const now = Date.now();
      if (now - window.startedAt >= 60_000) {
        window = { startedAt: now, attempts: 0 };
      }
      window.attempts += 1;
      if (window.attempts > enrolmentsPerMinute) {
        request.log.warn("enrolment rate limited");
        return reply.code(429).send({ error: "Too many sign-in attempts; try again in a minute" });
      }
      const result = await identity.enrol(request.body);
      if (result.kind === "invalid") {
        request.log.warn({ reason: result.reason }, "enrolment refused");
        return reply.code(400).send({ error: result.reason });
      }
      const { signedIn, inviteId, token } = result;
      const device = await identity.device(signedIn);
      if (device === null) {
        throw new Error(`Device ${signedIn.deviceId} enrolled but isn't listed`);
      }
      request.log.info(
        { actor: signedIn.actor.id, device: device.id, invite: inviteId },
        "device enrolled",
      );
      return { token, me: { actor: signedIn.actor, device: toDeviceBody(device) } };
    },
  );
}

/** The signed-in person's own account: who they are, their devices, invites. */
export function registerAccountRoutes(api: Api, signIn: SignIn): void {
  registerMeRoute(api, signIn);
  registerDeviceRoutes(api, signIn.identity);
  registerInviteRoute(api, signIn.identity);
}

function registerMeRoute(api: Api, { identity, required }: SignIn): void {
  api.get(
    "/api/me",
    {
      schema: {
        tags: tags(),
        operationId: "getMe",
        summary: "Who this device is signed in as, and whether the server needs sign-in",
        description:
          "A server from before sign-in answers 404. While sign-in is optional, a request " +
          "without a token gets me: null; once it is required, a 401 like every route.",
        response: { 200: meBody },
      },
    },
    async (request) => {
      const signIn = required ? "required" : "optional";
      if (request.viewer === null) {
        return { signIn, me: null } as const;
      }
      const device = await identity.device(request.viewer);
      if (device === null) {
        throw new Error(`Device ${request.viewer.deviceId} signed in but isn't listed`);
      }
      return { signIn, me: { actor: request.viewer.actor, device: toDeviceBody(device) } } as const;
    },
  );
}

function registerDeviceRoutes(api: Api, identity: Identity): void {
  api.get(
    "/api/me/devices",
    {
      schema: {
        tags: tags(),
        operationId: "listMyDevices",
        summary: "Your devices that are signed in, the oldest first",
        response: { 200: deviceListBody },
      },
    },
    async (request, reply) => {
      const signedIn = signedInOnly(request, reply);
      if (signedIn === null) {
        return reply;
      }
      return { devices: (await identity.devices(signedIn)).map(toDeviceBody) };
    },
  );

  api.delete(
    "/api/me/devices/:id",
    {
      schema: {
        tags: tags(),
        operationId: "revokeMyDevice",
        summary: "Sign one of your devices out (this one's own id signs out), and list the rest",
        description:
          "The device's token stops working at once, its open change streams end within a " +
          "keepalive, and invite codes it made can't be used any more. 404: not one of your " +
          "signed-in devices.",
        params: z.object({ id: z.coerce.number().int().positive() }),
        response: { 200: deviceListBody, 404: errorBody },
      },
    },
    async (request, reply) => {
      const signedIn = signedInOnly(request, reply);
      if (signedIn === null) {
        return reply;
      }
      const revoked = await identity.revokeDevice(signedIn, request.params.id);
      if (!revoked) {
        return reply.code(404).send({ error: "Device not found" });
      }
      request.log.info(
        { actor: signedIn.actor.id, device: request.params.id, by: signedIn.deviceId },
        "device revoked",
      );
      return { devices: (await identity.devices(signedIn)).map(toDeviceBody) };
    },
  );
}

function registerInviteRoute(api: Api, identity: Identity): void {
  api.post(
    "/api/invites",
    {
      schema: {
        tags: tags(),
        operationId: "createInvite",
        summary: "A one-time code for someone new, or for another device of yours",
        description:
          "Valid once, for 24 hours, and only while this device stays signed in (ADR 0028).",
        body: inviteRequest,
        response: { 200: inviteBody },
      },
    },
    async (request, reply) => {
      const signedIn = signedInOnly(request, reply);
      if (signedIn === null) {
        return reply;
      }
      const invite = await identity.invite(signedIn, request.body.kind);
      request.log.info(
        { actor: signedIn.actor.id, device: signedIn.deviceId, kind: request.body.kind },
        "invite created",
      );
      return { code: invite.code, expiresAt: invite.expiresAt.toISOString() };
    },
  );
}
