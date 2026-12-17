import { env } from "cloudflare:workers";
import worker from "../src/index.ts";

/** The senders' secrets of vitest.config.ts. */
export const secrets = {
  inbox: "current-secret-of-the-inbox-sender-0001",
  inboxPrevious: "previous-secret-of-the-inbox-sender-01",
  prodEu: "current-secret-of-the-prod-eu-sender-01",
};

export const readToken = "made-up-read-token-of-the-witness-tests";

interface Beat {
  readonly secret: string;
  /** The payload; none for a plain liveness beat. */
  readonly payload?: unknown;
  /** The sender's clock, in milliseconds; the witness's own by default. */
  readonly sentAt?: number;
  /** The check the signature is made for; the beaten one by default. */
  readonly signedFor?: string;
}

async function hmac(secret: string, text: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(text));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A beat as a sender makes it: the body, its clock and the signature over both. */
export async function signedBeat(checkId: string, sent: Beat): Promise<Request> {
  const body = sent.payload === undefined ? "" : JSON.stringify(sent.payload);
  const timestamp = String(Math.floor((sent.sentAt ?? Date.now()) / 1000));
  const signature = await hmac(sent.secret, `v1:${timestamp}:${sent.signedFor ?? checkId}:${body}`);
  return new Request(`https://witness.example.com/beat/${checkId}`, {
    method: "POST",
    headers: { "X-Witness-Timestamp": timestamp, "X-Witness-Signature": `v1=${signature}` },
    body,
  });
}

/** Sends a signed beat to the Worker's fetch handler. */
export async function beat(checkId: string, sent: Beat): Promise<Response> {
  return call(await signedBeat(checkId, sent));
}

export function call(request: Request): Promise<Response> {
  return worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, env);
}

interface ListedCheck {
  readonly id: string;
  readonly status: "waiting" | "ok" | "failing" | "missing";
  readonly intervalSeconds: number;
  readonly graceSeconds: number;
  readonly lastBeatAt: string | null;
  readonly deadline: string | null;
  readonly since: string | null;
  readonly failures: readonly string[];
  readonly payload: unknown;
  readonly lastNotification: { readonly state: "alerting" | "ok"; readonly sentAt: string } | null;
  readonly undelivered: number;
}

/** `GET /checks` with the read token, by check id. */
export async function listedChecks(): Promise<Record<string, ListedCheck>> {
  const response = await call(
    new Request("https://witness.example.com/checks", {
      headers: { Authorization: `Bearer ${readToken}` },
    }),
  );
  const { checks } = await response.json<{ checks: ListedCheck[] }>();
  return Object.fromEntries(checks.map((check) => [check.id, check]));
}
