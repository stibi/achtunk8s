import { type CheckState, statusOf } from "./check-state.ts";
import { type Check, type Config, canary } from "./config.ts";
import type { Env } from "./env.ts";
import { parseBeatBody } from "./payload.ts";
import { sameSecret, signatureHeader, timestampHeader, verifyBeat } from "./signature.ts";

const maxBodyBytes = 16_384;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export function notFound(): Response {
  return json({ error: "not found" }, 404);
}

function iso(time: number): string {
  return new Date(time).toISOString();
}

/** `POST /beat/<check>`: a signed heartbeat from the check's sender. */
export async function receiveBeat(
  request: Request,
  env: Env,
  config: Config,
  checkId: string,
): Promise<Response> {
  const check = config.checks.find((configured) => configured.id === checkId);
  const secrets = check === undefined ? undefined : config.senderSecrets[check.sender];
  if (check === undefined || secrets === undefined) {
    return notFound();
  }
  const tooLarge = json({ error: `the body is over ${maxBodyBytes} bytes` }, 413);
  // Anyone can post here: a body that announces its size is refused before it is read.
  if (Number(request.headers.get("Content-Length") ?? 0) > maxBodyBytes) {
    return tooLarge;
  }
  const body = await request.text();
  if (new TextEncoder().encode(body).length > maxBodyBytes) {
    return tooLarge;
  }
  const verdict = await verifyBeat(
    {
      checkId,
      timestamp: request.headers.get(timestampHeader),
      signature: request.headers.get(signatureHeader),
      body,
    },
    secrets,
    Date.now(),
  );
  if (!verdict.ok) {
    return json({ error: verdict.error }, 401);
  }
  const parsed = parseBeatBody(body);
  if (!parsed.ok) {
    return json({ error: parsed.error }, 400);
  }
  const state = await env.CHECK_OBJECTS.getByName(check.id).beat(check.id, parsed.payload);
  return json({ status: statusOf(state), deadline: iso(state.deadline) });
}

/** `GET /checks`: every check's state, for whoever holds the read token. */
export async function listChecks(request: Request, env: Env, config: Config): Promise<Response> {
  const token = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (token === undefined || !(await sameSecret(token, config.readToken))) {
    return json({ error: "a valid bearer token is required" }, 401);
  }
  const checks = await Promise.all(
    [...config.checks, canary].map(async (check) =>
      listed(check, await env.CHECK_OBJECTS.getByName(check.id).status()),
    ),
  );
  return json({ checks });
}

// A check the cron has not armed yet has no state: it is waiting, without a deadline.
function listed(check: Check, state: CheckState | null) {
  const reason = state?.incident?.reason ?? null;
  return {
    id: check.id,
    status: state === null ? ("waiting" as const) : statusOf(state),
    intervalSeconds: check.intervalSeconds,
    graceSeconds: check.graceSeconds,
    lastBeatAt: state?.lastBeat ? iso(state.lastBeat.receivedAt) : null,
    deadline: state === null ? null : iso(state.deadline),
    /** Since when the check is missing or failing. */
    since: reason === null ? null : iso(reason.since),
    failures: reason?.kind === "failing" ? reason.failures.map((failure) => failure.detail) : [],
    /** The last beat's payload, as the sender sent it. */
    payload: state?.lastBeat?.payload ?? null,
    /** The last alert or resolve Grafana IRM accepted, and how many still wait. */
    lastNotification:
      state?.lastSent == null
        ? null
        : { state: state.lastSent.state, sentAt: iso(state.lastSent.at) },
    undelivered: state?.outbox.length ?? 0,
  };
}
