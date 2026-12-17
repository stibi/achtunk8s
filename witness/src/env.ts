import type { CheckObject } from "./check-object.ts";

/** The Worker's bindings: wrangler.jsonc declares the Durable Object, the rest are secrets. */
export interface Env {
  readonly CHECK_OBJECTS: DurableObjectNamespace<CheckObject>;
  /** JSON: the checks, as in checks.example.json. */
  readonly CHECKS: string;
  /** JSON: sender name → its HMAC secrets, the current one first. */
  readonly SENDER_SECRETS: string;
  /** Bearer token of `GET /checks`. */
  readonly READ_TOKEN: string;
  /** The Grafana IRM webhook integration's URL: alerts and resolves go there. */
  readonly IRM_WEBHOOK_URL: string;
  /** The heartbeat URL of the IRM integration that watches the witness itself. */
  readonly IRM_HEARTBEAT_URL: string;
}
