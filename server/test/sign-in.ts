// Signing people in for tests of the client API (ADR 0028).
import type { FastifyInstance } from "fastify";
import type { Identity } from "../src/services/identity.ts";

export interface TestDevice {
  readonly token: string;
  readonly actorId: number;
  readonly deviceId: number;
  /** The header that signs a request in as this device. */
  readonly headers: { readonly authorization: string };
}

/** Enrols a device through the API with `code`, failing the test when it can't. */
export async function enrol(
  app: FastifyInstance,
  code: string,
  name = "Ada Example",
  deviceName = "Ada's Mac",
): Promise<TestDevice> {
  const response = await app.inject({
    method: "POST",
    url: "/api/enrol",
    body: { code, name, deviceName },
  });
  if (response.statusCode !== 200) {
    throw new Error(`Enrolment failed: ${response.statusCode} ${response.body}`);
  }
  const { token, me } = response.json() as {
    token: string;
    me: { actor: { id: number }; device: { id: number } };
  };
  return {
    token,
    actorId: me.actor.id,
    deviceId: me.device.id,
    headers: { authorization: `Bearer ${token}` },
  };
}

/** A new person signed in on one device, from an invite the CLI made. */
export async function signIn(
  app: FastifyInstance,
  identity: Identity,
  name = "Ada Example",
  deviceName = `${name}'s Mac`,
): Promise<TestDevice> {
  const { code } = await identity.admin.invite();
  return enrol(app, code, name, deviceName);
}
