/** How far a beat's signed timestamp may be from the witness's clock, either way. */
export const maxClockSkewSeconds = 300;

export const timestampHeader = "X-Witness-Timestamp";
export const signatureHeader = "X-Witness-Signature";

export type SignatureVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

interface SignedBeat {
  readonly checkId: string;
  /** The timestamp header: Unix seconds. */
  readonly timestamp: string | null;
  /** The signature header: `v1=<hex HMAC-SHA256>`. */
  readonly signature: string | null;
  readonly body: string;
}

/** The text a sender signs: the version, its clock, the check it beats and the body. */
export function signedText(timestamp: string, checkId: string, body: string): string {
  return `v1:${timestamp}:${checkId}:${body}`;
}

/**
 * Whether one of the sender's secrets signed this beat, at most `maxClockSkewSeconds` from
 * `now`. The timestamp is part of what is signed, so a captured beat is useless after
 * that window, and the check's id is too, so it is useless for any other check.
 */
export async function verifyBeat(
  beat: SignedBeat,
  secrets: readonly string[],
  now: number,
): Promise<SignatureVerdict> {
  if (beat.timestamp === null || beat.signature === null) {
    return { ok: false, error: `${timestampHeader} and ${signatureHeader} are required` };
  }
  if (!/^\d{1,12}$/.test(beat.timestamp)) {
    return { ok: false, error: `${timestampHeader} is not a Unix time in seconds` };
  }
  const signature = /^v1=((?:[0-9a-f]{2}){32})$/.exec(beat.signature)?.[1];
  if (signature === undefined) {
    return { ok: false, error: `${signatureHeader} is not v1=<64 hex digits>` };
  }
  if (Math.abs(now / 1000 - Number(beat.timestamp)) > maxClockSkewSeconds) {
    return { ok: false, error: `${timestampHeader} is too far from the witness's clock` };
  }
  const text = new TextEncoder().encode(signedText(beat.timestamp, beat.checkId, beat.body));
  const mac = Uint8Array.from(signature.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
  for (const secret of secrets) {
    if (await crypto.subtle.verify("HMAC", await hmacKey(secret), mac, text)) {
      return { ok: true };
    }
  }
  return { ok: false, error: "the signature does not match" };
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

/** Whether two secrets are the same, in time that doesn't depend on where they differ. */
export async function sameSecret(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(left, right);
}
