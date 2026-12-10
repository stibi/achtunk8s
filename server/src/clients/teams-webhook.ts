import { reasonOf } from "./failure-reason.ts";

// Posting to a Teams Workflows webhook (ADR 0030). It answers 202 once the flow accepted
// the request; what the flow does after that only its run history shows.
// https://learn.microsoft.com/en-us/connectors/teams/

/**
 * How a post went. A reason never quotes the URL, which is a credential, nor what Teams
 * answered: only an HTTP status or an error's code.
 */
export type PostOutcome =
  | { readonly kind: "sent"; readonly reason: string }
  /** Worth trying again: throttled, a server error, a timeout or the network. */
  | { readonly kind: "retry"; readonly reason: string; readonly retryAfterMs: number | null }
  /** Trying again won't help: a wrong or deleted URL, or a card Teams refuses. */
  | { readonly kind: "failed"; readonly reason: string };

const defaultTimeoutMs = 10_000;

export async function postToTeams(
  url: string,
  body: unknown,
  timeoutMs = defaultTimeoutMs,
): Promise<PostOutcome> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      // A redirect would send the card somewhere the operator didn't configure.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await response.text();
  } catch (error) {
    return { kind: "retry", reason: `unreachable (${reasonOf(error)})`, retryAfterMs: null };
  }
  const status = `HTTP ${response.status}`;
  if (response.ok) {
    // The old connectors answered 200 and said in the body that they throttled or failed.
    if (/HTTP error 429/i.test(text)) {
      return { kind: "retry", reason: `${status} reporting 429`, retryAfterMs: null };
    }
    if (/HTTP error \d{3}|delivery failed/i.test(text)) {
      return { kind: "failed", reason: `${status} reporting an error` };
    }
    return { kind: "sent", reason: status };
  }
  if (response.status === 429 || response.status === 408 || response.status >= 500) {
    const retryAfterMs = retryAfterOf(response.headers.get("retry-after"), Date.now());
    return { kind: "retry", reason: status, retryAfterMs };
  }
  return { kind: "failed", reason: status };
}

/** `Retry-After` in seconds or as an HTTP date, as a delay from `now`; null if neither. */
function retryAfterOf(header: string | null, now: number): number | null {
  if (header === null) {
    return null;
  }
  if (/^\d+$/.test(header.trim())) {
    return Number(header.trim()) * 1000;
  }
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
