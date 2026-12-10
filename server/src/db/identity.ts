import { and, asc, eq, gt, isNull, lt, or } from "drizzle-orm";
import type { Actor, SignedIn } from "../domain/identity.ts";
import type { Database, Transaction } from "./client.ts";
import { actors, credentials, invites } from "./schema.ts";

// People, their devices and the invites that let devices join (ADR 0028). Tokens and
// codes arrive here hashed; the clear text never reaches the database.

/** A device as its owner sees it in the list. */
export interface Device {
  readonly id: number;
  readonly name: string;
  readonly createdAt: Date;
  readonly lastUsedAt: Date;
}

/** `lastUsedAt` is written when it is older than this, not on every request. */
const lastUsedPrecisionMs = 60_000;

/**
 * The signed-in device whose token has this hash, or null when none valid does. Notes
 * the use, at most once a minute.
 */
export async function findSignedIn(
  db: Database,
  tokenHash: string,
  now: Date,
): Promise<SignedIn | null> {
  const [row] = await db
    .select({
      deviceId: credentials.id,
      lastUsedAt: credentials.lastUsedAt,
      actorId: actors.id,
      name: actors.name,
    })
    .from(credentials)
    .innerJoin(actors, eq(actors.id, credentials.actorId))
    .where(and(eq(credentials.tokenHash, tokenHash), isNull(credentials.revokedAt)));
  if (row === undefined) {
    return null;
  }
  if (now.getTime() - row.lastUsedAt.getTime() >= lastUsedPrecisionMs) {
    await db
      .update(credentials)
      .set({ lastUsedAt: now })
      .where(and(eq(credentials.id, row.deviceId), lt(credentials.lastUsedAt, now)));
  }
  return { actor: { id: row.actorId, name: row.name }, deviceId: row.deviceId };
}

/** Whether the device can still sign in: not revoked. */
export async function isDeviceValid(db: Database, deviceId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: credentials.id })
    .from(credentials)
    .where(and(eq(credentials.id, deviceId), isNull(credentials.revokedAt)));
  return row !== undefined;
}

/** The person's valid devices, the oldest first. */
export function listDevices(db: Database, actorId: number): Promise<Device[]> {
  return db
    .select({
      id: credentials.id,
      name: credentials.name,
      createdAt: credentials.createdAt,
      lastUsedAt: credentials.lastUsedAt,
    })
    .from(credentials)
    .where(and(eq(credentials.actorId, actorId), isNull(credentials.revokedAt)))
    .orderBy(asc(credentials.id));
}

/**
 * Revokes the device, if it is valid and, with `actorId`, that person's. Returns whether
 * it revoked one.
 */
export async function revokeDevice(
  db: Database,
  deviceId: number,
  actorId: number | null,
  now: Date,
): Promise<boolean> {
  const revoked = await db
    .update(credentials)
    .set({ revokedAt: now })
    .where(
      and(
        eq(credentials.id, deviceId),
        isNull(credentials.revokedAt),
        actorId === null ? undefined : eq(credentials.actorId, actorId),
      ),
    )
    .returning({ id: credentials.id });
  return revoked.length > 0;
}

export async function insertInvite(
  db: Database,
  invite: {
    readonly codeHash: string;
    /** Null: the code makes a new person. */
    readonly actorId: number | null;
    /** The device that made it; null: the server's CLI. */
    readonly createdBy: number | null;
    readonly createdAt: Date;
    readonly expiresAt: Date;
  },
): Promise<void> {
  await db.insert(invites).values(invite);
}

/** What enrolling with a code made. */
export type Enrolment =
  | { readonly kind: "enrolled"; readonly signedIn: SignedIn; readonly inviteId: number }
  /** No such code, or it was used, expired, or its device was revoked. */
  | { readonly kind: "invalid" };

/**
 * Uses the invite with this code hash, if it is still good, to enrol a device: for its
 * person, or for a new person named `name`. The invite is locked, so a code enrols once.
 */
export function enrolWithInvite(
  db: Database,
  {
    codeHash,
    name,
    deviceName,
    tokenHash,
  }: {
    readonly codeHash: string;
    readonly name: string;
    readonly deviceName: string;
    readonly tokenHash: string;
  },
  now: Date,
): Promise<Enrolment> {
  return db.transaction(async (tx): Promise<Enrolment> => {
    const [invite] = await tx
      .select({ id: invites.id, actorId: invites.actorId })
      .from(invites)
      .leftJoin(credentials, eq(credentials.id, invites.createdBy))
      .where(
        and(
          eq(invites.codeHash, codeHash),
          isNull(invites.usedAt),
          gt(invites.expiresAt, now),
          // Made by the CLI, or by a device that is still valid.
          or(isNull(invites.createdBy), isNull(credentials.revokedAt)),
        ),
      )
      .for("update", { of: invites });
    if (invite === undefined) {
      return { kind: "invalid" };
    }
    const actor =
      invite.actorId === null
        ? await insertActor(tx, name, now)
        : await findActor(tx, invite.actorId);
    const [device] = await tx
      .insert(credentials)
      .values({ actorId: actor.id, name: deviceName, tokenHash, createdAt: now, lastUsedAt: now })
      .returning({ id: credentials.id });
    if (device === undefined) {
      throw new Error("Inserting a credential returned no row");
    }
    await tx
      .update(invites)
      .set({ usedAt: now, usedBy: device.id })
      .where(eq(invites.id, invite.id));
    return { kind: "enrolled", signedIn: { actor, deviceId: device.id }, inviteId: invite.id };
  });
}

async function insertActor(tx: Transaction, name: string, now: Date): Promise<Actor> {
  const [actor] = await tx
    .insert(actors)
    .values({ kind: "human", name, createdAt: now })
    .returning({ id: actors.id, name: actors.name });
  if (actor === undefined) {
    throw new Error("Inserting an actor returned no row");
  }
  return actor;
}

async function findActor(tx: Transaction, id: number): Promise<Actor> {
  const [actor] = await tx
    .select({ id: actors.id, name: actors.name })
    .from(actors)
    .where(eq(actors.id, id));
  if (actor === undefined) {
    throw new Error(`Actor ${id} of an invite doesn't exist, despite the foreign key`);
  }
  return actor;
}

/** Whether anybody has ever enrolled. */
export async function hasActors(db: Database): Promise<boolean> {
  const [row] = await db.select({ id: actors.id }).from(actors).limit(1);
  return row !== undefined;
}

/** Everybody with their valid devices, and the invites not yet used or expired: the CLI's list. */
export async function listPeople(db: Database, now: Date) {
  const people = await db
    .select({ id: actors.id, name: actors.name, createdAt: actors.createdAt })
    .from(actors)
    .orderBy(asc(actors.id));
  const devices = await db
    .select({
      id: credentials.id,
      actorId: credentials.actorId,
      name: credentials.name,
      createdAt: credentials.createdAt,
      lastUsedAt: credentials.lastUsedAt,
    })
    .from(credentials)
    .where(isNull(credentials.revokedAt))
    .orderBy(asc(credentials.id));
  const pending = await db
    .select({
      id: invites.id,
      actorId: invites.actorId,
      createdBy: invites.createdBy,
      expiresAt: invites.expiresAt,
    })
    .from(invites)
    .leftJoin(credentials, eq(credentials.id, invites.createdBy))
    .where(
      and(
        isNull(invites.usedAt),
        gt(invites.expiresAt, now),
        or(isNull(invites.createdBy), isNull(credentials.revokedAt)),
      ),
    )
    .orderBy(asc(invites.id));
  return {
    people: people.map((person) => ({
      ...person,
      devices: devices.filter((device) => device.actorId === person.id),
    })),
    invites: pending,
  };
}
