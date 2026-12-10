// Who is asking, and how a device joins (ADR 0028).

/** A person, as the API names them next to what they did. */
export interface Actor {
  readonly id: number;
  readonly name: string;
}

/** A signed-in request: the person and the device (credential) it came from. */
export interface SignedIn {
  readonly actor: Actor;
  readonly deviceId: number;
}

/**
 * Who a request comes from: a signed-in device, or nobody, which only happens while
 * sign-in is optional (`AUTH_REQUIRED=false`, the rollout).
 */
export type Viewer = SignedIn | null;

/** Who an Alertmanager silence made through Achtung says created it (ADR 0028). */
export function silenceAuthor(viewer: Viewer): string {
  return viewer === null ? "Achtung" : `${viewer.actor.name} via Achtung`;
}

/** Crockford's base32: no I, L, O or U, so a code read aloud or retyped survives. */
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const codeLength = 16;

/** How long an invite code can be used. */
export const inviteLifetimeMs = 24 * 60 * 60 * 1000;

/**
 * An invite code from `bytes` (at least 16; each gives one character, 5 bits of it):
 * 16 characters, 80 bits, shown in groups of four.
 */
export function inviteCodeFrom(bytes: Uint8Array): string {
  if (bytes.length < codeLength) {
    throw new Error(`An invite code needs ${codeLength} random bytes`);
  }
  const characters = [...bytes.subarray(0, codeLength)].map((byte) => alphabet[byte % 32]);
  return characters.join("").replaceAll(/(.{4})(?=.)/g, "$1-");
}

/**
 * The code as typed, in its one canonical form (no dashes or spaces, upper case, and the
 * letters Crockford reads as digits turned into them), or null when it can't be a code.
 */
export function parseInviteCode(typed: string): string | null {
  const code = typed
    .toUpperCase()
    .replaceAll(/[\s-]/g, "")
    .replaceAll("O", "0")
    .replaceAll(/[IL]/g, "1");
  return code.length === codeLength && [...code].every((c) => alphabet.includes(c)) ? code : null;
}

const longestName = 100;

/** A display or device name trimmed, or why it can't be one. */
export function parseName(
  typed: string,
  what: "name" | "device name",
): { readonly name: string } | { readonly problem: string } {
  const name = typed.trim();
  if (name === "") {
    return { problem: `A ${what} can't be empty` };
  }
  if (name.length > longestName) {
    return { problem: `A ${what} can be at most ${longestName} characters` };
  }
  // Postgres text can't hold a NUL, and control characters have no place in a name.
  if (
    [...name].some((character) => (character.codePointAt(0) ?? 0) < 0x20 || character === "\u007f")
  ) {
    return { problem: `A ${what} can't contain control characters` };
  }
  return { name };
}
