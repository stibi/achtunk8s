import { createHash, randomBytes } from "node:crypto";
import type { Database } from "../db/client.ts";
import {
  type Device,
  enrolWithInvite,
  findSignedIn,
  hasActors,
  insertInvite,
  isDeviceValid,
  listDevices,
  listPeople,
  revokeDevice,
} from "../db/identity.ts";
import {
  inviteCodeFrom,
  inviteLifetimeMs,
  parseInviteCode,
  parseName,
  type SignedIn,
} from "../domain/identity.ts";

export type { Device } from "../db/identity.ts";

// Sign-in with server-issued device tokens (ADR 0028). A token is `achtung_` and 32 random
// bytes in base64url; the prefix lets secret scanners recognise one. Tokens and invite
// codes are stored as their SHA-256: random values that long need no slow hash or salt,
// and looking one up by its hash leaks nothing a timing attack could use.

const tokenPrefix = "achtung_";
// 32 bytes in base64url, without padding.
const tokenPattern = /^achtung_[A-Za-z0-9_-]{43}$/;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export type EnrolResult =
  | {
      readonly kind: "enrolled";
      /** Shown once, to the device; never stored or logged. */
      readonly token: string;
      readonly signedIn: SignedIn;
      readonly inviteId: number;
    }
  | { readonly kind: "invalid"; readonly reason: string };

/** What the person entered on the sign-in screen. */
export interface EnrolRequest {
  readonly code: string;
  readonly name: string;
  readonly deviceName: string;
}

/** Who an invite is for: a new person, or another device of the one who makes it. */
export type InviteKind = "person" | "device";

export interface Invite {
  /** Shown once; only its hash is kept. */
  readonly code: string;
  readonly expiresAt: Date;
}

export function identityFor(db: Database, now: () => Date = () => new Date()) {
  const invite = async (createdBy: SignedIn | null, kind: InviteKind): Promise<Invite> => {
    const code = inviteCodeFrom(randomBytes(16));
    const createdAt = now();
    const expiresAt = new Date(createdAt.getTime() + inviteLifetimeMs);
    await insertInvite(db, {
      codeHash: sha256(parseInviteCode(code) ?? code),
      actorId: kind === "device" && createdBy !== null ? createdBy.actor.id : null,
      createdBy: createdBy?.deviceId ?? null,
      createdAt,
      expiresAt,
    });
    return { code, expiresAt };
  };

  return {
    /** The device signed in with `token`, or null when it isn't a valid token. */
    authenticate: (token: string): Promise<SignedIn | null> =>
      tokenPattern.test(token) ? findSignedIn(db, sha256(token), now()) : Promise.resolve(null),

    /** Exchanges an invite code for a device token. */
    async enrol({ code, name, deviceName }: EnrolRequest): Promise<EnrolResult> {
      const parsedName = parseName(name, "name");
      if ("problem" in parsedName) {
        return { kind: "invalid", reason: parsedName.problem };
      }
      const parsedDevice = parseName(deviceName, "device name");
      if ("problem" in parsedDevice) {
        return { kind: "invalid", reason: parsedDevice.problem };
      }
      const canonical = parseInviteCode(code);
      // One answer for every bad code: whether it exists, was used or expired is nobody's
      // business before they have a good one.
      const invalidCode = { kind: "invalid", reason: "This code is not valid (any more)" } as const;
      if (canonical === null) {
        return invalidCode;
      }
      const token = `${tokenPrefix}${randomBytes(32).toString("base64url")}`;
      const enrolment = await enrolWithInvite(
        db,
        {
          codeHash: sha256(canonical),
          name: parsedName.name,
          deviceName: parsedDevice.name,
          tokenHash: sha256(token),
        },
        now(),
      );
      return enrolment.kind === "invalid" ? invalidCode : { ...enrolment, token };
    },

    /** The device this request came from. */
    async device(signedIn: SignedIn): Promise<Device | null> {
      const devices = await listDevices(db, signedIn.actor.id);
      return devices.find((device) => device.id === signedIn.deviceId) ?? null;
    },

    /** The person's valid devices, the oldest first. */
    devices: (signedIn: SignedIn): Promise<Device[]> => listDevices(db, signedIn.actor.id),

    /** Revokes one of the person's devices; false when they have no such valid device. */
    revokeDevice: (signedIn: SignedIn, deviceId: number): Promise<boolean> =>
      revokeDevice(db, deviceId, signedIn.actor.id, now()),

    /** A one-time code, made by a signed-in device. */
    invite: (createdBy: SignedIn, kind: InviteKind): Promise<Invite> => invite(createdBy, kind),

    /** Whether the device is still signed in: an open change stream asks now and then. */
    isDeviceValid: (deviceId: number): Promise<boolean> => isDeviceValid(db, deviceId),

    /** Whether anybody can sign in yet: someone has enrolled. */
    hasPeople: (): Promise<boolean> => hasActors(db),

    // The server's CLI (src/admin.ts), run by whoever can exec into its container.
    admin: {
      /** A one-time code for a new person. */
      invite: (): Promise<Invite> => invite(null, "person"),
      list: () => listPeople(db, now()),
      revokeDevice: (deviceId: number): Promise<boolean> => revokeDevice(db, deviceId, null, now()),
    },
  };
}

export type Identity = ReturnType<typeof identityFor>;
