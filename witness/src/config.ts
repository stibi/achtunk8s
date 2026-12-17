import { z } from "zod";
import type { Env } from "./env.ts";

const name = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "a lowercase name, e.g. prod-eu");

const ruleSchema = z.discriminatedUnion("kind", [
  // Each named Alertmanager's Watchdog reached the sender at most this long ago.
  z.strictObject({
    kind: z.literal("watchdog"),
    instances: z.array(name).min(1),
    maxAgeSeconds: z.int().positive(),
  }),
  // The sender ingested a notification at most this long ago.
  z.strictObject({ kind: z.literal("last-ingest"), maxAgeSeconds: z.int().positive() }),
]);

const checkSchema = z.strictObject({
  id: name,
  // Whose secret signs this check's beats: a key of SENDER_SECRETS.
  sender: name,
  // How often the sender beats, and how long past that the witness waits before alerting.
  intervalSeconds: z.int().min(10).max(86_400),
  graceSeconds: z.int().min(0).max(86_400),
  rules: z.array(ruleSchema).default([]),
});

export type Rule = z.infer<typeof ruleSchema>;
export type Check = z.infer<typeof checkSchema>;

/**
 * The check the witness beats itself, from its cron trigger, to prove that its Durable
 * Objects answer before it sends its own heartbeat. No sender can beat it over HTTP.
 */
export const canary: Check = {
  id: "witness-canary",
  sender: "witness-cron",
  intervalSeconds: 60,
  graceSeconds: 180,
  rules: [],
};

// The current secret first, then the previous one while a sender is being rotated.
const senderSecretsSchema = z.record(name, z.array(z.string().min(32)).min(1).max(2));

const secretUrl = z.url({ protocol: /^https$/ });

/** JSON text in a binding, validated by `schema`. */
function json<T extends z.ZodType>(schema: T) {
  return z
    .string()
    .transform((text, context) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        context.addIssue({ code: "custom", message: "not valid JSON" });
        return z.NEVER;
      }
    })
    .pipe(schema);
}

const envSchema = z
  .object({
    CHECKS: json(z.array(checkSchema)),
    SENDER_SECRETS: json(senderSecretsSchema),
    READ_TOKEN: z.string().min(32),
    IRM_WEBHOOK_URL: secretUrl,
    IRM_HEARTBEAT_URL: secretUrl,
  })
  .superRefine((env, context) => {
    const ids = new Set<string>();
    for (const check of env.CHECKS) {
      if (check.id === canary.id || ids.has(check.id)) {
        context.addIssue({ code: "custom", message: `CHECKS: the id ${check.id} is taken` });
      }
      ids.add(check.id);
      if (!Object.hasOwn(env.SENDER_SECRETS, check.sender)) {
        context.addIssue({
          code: "custom",
          message: `CHECKS: ${check.id}'s sender ${check.sender} has no secret in SENDER_SECRETS`,
        });
      }
    }
  });

export interface Config {
  /** The checks senders beat. The canary is not among them. */
  readonly checks: readonly Check[];
  readonly senderSecrets: Readonly<Record<string, readonly string[]>>;
  readonly readToken: string;
  readonly irmWebhookUrl: string;
  readonly irmHeartbeatUrl: string;
}

/**
 * The Worker's configuration, from its secrets. Throws when they are missing or invalid:
 * then nothing works, the cron sends no heartbeat, and Grafana IRM reports the witness.
 * The message names the bindings and what is wrong with them, never their values.
 */
export function loadConfig(env: Env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`,
    );
    throw new Error(`Invalid configuration: ${problems.join("; ")}`);
  }
  return {
    checks: parsed.data.CHECKS,
    senderSecrets: parsed.data.SENDER_SECRETS,
    readToken: parsed.data.READ_TOKEN,
    irmWebhookUrl: parsed.data.IRM_WEBHOOK_URL,
    irmHeartbeatUrl: parsed.data.IRM_HEARTBEAT_URL,
  };
}

/** A check a Durable Object may hold: one of the configured ones, or the canary. */
export function watchedCheck(config: Config, id: string): Check | undefined {
  return id === canary.id ? canary : config.checks.find((check) => check.id === id);
}
