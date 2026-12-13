import { z } from "zod";
import {
  type Format,
  idSchema,
  type NotificationsDocument,
  notificationsSchema,
  unknownReferences,
} from "./config/notifications.ts";
import {
  configMapEnv,
  configMapEnvIssues,
  configMapOf,
  type NotificationsConfigMap,
} from "./config/notifications-configmap.ts";

// One instance's Alertmanager. The instance name is the one in the ingest URL (ADR 0006).
const alertmanagerSchema = z
  .object({
    url: z.url({ protocol: /^https?$/ }),
    username: z.string().min(1).optional(),
    password: z.string().min(1).optional(),
    // Its cluster's Grafana IRM integration, whose heartbeat Home shows (ADR 0012).
    irmIntegrationId: z
      .string()
      .regex(/^[A-Za-z0-9]{1,64}$/, "an IRM integration ID, e.g. CABC123")
      .optional(),
  })
  .strict()
  .refine((value) => (value.username === undefined) === (value.password === undefined), {
    message: "username and password go together",
  })
  .refine(({ url }) => withoutCredentialsIfURL(url), {
    message: "put credentials in username and password, not in the URL",
  });

// fetch refuses a URL with credentials and quotes it in its error, which would log them.
function withoutCredentialsIfURL(url: string): boolean {
  return !URL.canParse(url) || withoutCredentials(new URL(url));
}

function withoutCredentials(url: URL): boolean {
  return url.username === "" && url.password === "";
}

const alertmanagersSchema = z.record(
  z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "an instance name"),
  alertmanagerSchema,
);

// One instance's Prometheus-compatible query API (Prometheus, Mimir, Thanos,
// VictoriaMetrics), for the graphs in an alert's details (ADR 0026).
const metricsSchema = z
  .object({
    // The base the query API hangs off, e.g. https://mimir.example.com/prometheus: the
    // server asks <url>/api/v1/query_range.
    url: z.url({ protocol: /^https?$/ }),
    username: z.string().min(1).optional(),
    password: z.string().min(1).optional(),
    bearerToken: z.string().min(1).optional(),
    // Sent with every query, e.g. Mimir's tenant: {"X-Scope-OrgID": "…"}.
    headers: z
      .record(
        z
          .string()
          .regex(/^[A-Za-z0-9-]{1,64}$/, "a header name")
          .refine((name) => name.toLowerCase() !== "authorization", {
            message: "use username and password, or bearerToken",
          }),
        z.string().regex(/^[^\r\n]*$/, "a header value on one line"),
      )
      .optional(),
    // Added to every query as name="value", e.g. {"cluster": "…"} when one backend holds
    // many clusters.
    matchers: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "a label name"), z.string())
      .optional(),
  })
  .strict()
  .refine((value) => (value.username === undefined) === (value.password === undefined), {
    message: "username and password go together",
  })
  .refine((value) => value.username === undefined || value.bearerToken === undefined, {
    message: "basic auth or a bearer token, not both",
  })
  .refine(({ url }) => withoutCredentialsIfURL(url), {
    message: "put credentials in username and password, not in the URL",
  });

// Each handler's token, by handler id (ADR 0023).
const handlerTokensSchema = z
  .record(
    z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "a handler id"),
    z.string().min(16, "a token of at least 16 characters"),
  )
  .refine((tokens) => new Set(Object.values(tokens)).size === Object.keys(tokens).length, {
    message: "each handler needs its own token",
  });

/** JSON text in an environment variable, validated by `schema`. */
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

// Where notifications go (ADR 0030). The URL is a credential: no message here quotes it.
const destinationSchema = z.strictObject({
  kind: z.literal("teams-webhook"),
  url: z.url({ protocol: /^https?$/ }).refine(withoutCredentialsIfURL, "no credentials in the URL"),
});

// The only module allowed to read process.env (enforced by Biome).
const envSchema = z
  .object({
    HOST: z.string().min(1).default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // {"<instance>": {"url": "https://…", "username": "…", "password": "…"}}. Holds
    // credentials, so deployments set it from a secret (ADR 0008).
    ALERTMANAGERS: json(alertmanagersSchema).optional(),
    // {"<instance>": {"url": "https://…", …}}: each instance's metrics backend, for the
    // graphs in an alert's details (ADR 0026). Holds credentials, so set it from a secret.
    METRICS: json(
      z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "an instance name"), metricsSchema),
    ).optional(),
    // Grafana IRM's API, e.g. https://oncall-prod-eu-west-0.grafana.net/oncall, and a token
    // for it: both or neither (ADR 0012). The token is a secret.
    IRM_API_URL: z
      .url({ protocol: /^https?$/ })
      .refine(withoutCredentialsIfURL, { message: "no credentials in the URL; use IRM_API_TOKEN" })
      .optional(),
    IRM_API_TOKEN: z.string().min(1).optional(),
    // {"<id>": {"kind": "teams-webhook", "url": "https://…"}}: where notifications go (ADR
    // 0030). A webhook URL lets anyone post to its channel, so set it from a secret.
    NOTIFICATION_DESTINATIONS: json(z.record(idSchema, destinationSchema)).optional(),
    // {"formats": {…}, "routes": […]}: which alerts go where, and how they read. Not secret.
    NOTIFICATIONS: json(notificationsSchema).optional(),
    // The same as YAML in a file, e.g. a mounted ConfigMap, which the server rereads while it
    // runs and the app edits (ADR 0031). Instead of NOTIFICATIONS.
    NOTIFICATIONS_FILE: z.string().min(1).optional(),
    ...configMapEnv,
    // Whether every client route needs a signed-in device (ADR 0028). false only while
    // moving a deployment to sign-in: requests without a token are served anonymously.
    AUTH_REQUIRED: z.stringbool().default(true),
    // {"<handler>": "<token>"}: the plugins that may use the handler API, each with its
    // bearer token (ADR 0023). Secrets. Unset: no handler gets in, unless sign-in is off too.
    HANDLER_TOKENS: json(handlerTokensSchema).optional(),
  })
  .refine((env) => (env.IRM_API_URL === undefined) === (env.IRM_API_TOKEN === undefined), {
    message: "IRM_API_URL and IRM_API_TOKEN go together",
    path: ["IRM_API_TOKEN"],
  })
  .refine((env) => env.NOTIFICATIONS === undefined || env.NOTIFICATIONS_FILE === undefined, {
    message: "NOTIFICATIONS or NOTIFICATIONS_FILE, not both",
    path: ["NOTIFICATIONS_FILE"],
  })
  .superRefine(configMapEnvIssues)
  .superRefine(
    ({ NOTIFICATIONS: notifications, NOTIFICATION_DESTINATIONS: destinations }, context) => {
      const ids = new Set(Object.keys(destinations ?? {}));
      for (const { path, message } of unknownReferences(
        notifications,
        ids,
        "NOTIFICATION_DESTINATIONS",
      )) {
        context.addIssue({ code: "custom", path: ["NOTIFICATIONS", ...path], message });
      }
    },
  );

/** Where an instance's Alertmanager is, for silences (ADR 0008). */
interface AlertmanagerConfig {
  readonly url: string;
  readonly basicAuth: { readonly username: string; readonly password: string } | null;
  /** Its Grafana IRM integration, whose heartbeat Home shows (ADR 0012); null for none. */
  readonly irmIntegrationId: string | null;
}

/** Where an instance's metrics are, for the graphs in an alert's details (ADR 0026). */
interface MetricsConfig {
  readonly url: string;
  readonly auth:
    | { readonly kind: "basic"; readonly username: string; readonly password: string }
    | { readonly kind: "bearer"; readonly token: string }
    | null;
  readonly headers: Readonly<Record<string, string>>;
  /** Label name → value, added to every query. */
  readonly matchers: Readonly<Record<string, string>>;
}

export interface Config {
  readonly host: string;
  readonly port: number;
  readonly logLevel: z.infer<typeof envSchema>["LOG_LEVEL"];
  /** postgres://user:password@host:5432/database */
  readonly databaseUrl: string;
  /** By instance name. An instance without one can't be silenced. */
  readonly alertmanagers: ReadonlyMap<string, AlertmanagerConfig>;
  /** Grafana IRM's API, for the heartbeats on Home (ADR 0012); null when not configured. */
  readonly irm: { readonly url: string; readonly token: string } | null;
  /** By instance name. An instance without one has no graphs. */
  readonly metrics: ReadonlyMap<string, MetricsConfig>;
  /** Posting alerts to chats (ADR 0030); no routes when not configured. */
  readonly notifications: {
    /** By id. The URLs are credentials. */
    readonly destinations: ReadonlyMap<string, z.output<typeof destinationSchema>>;
    /** By name; each field a format leaves out comes from the default. */
    readonly formats: ReadonlyMap<string, Format>;
    readonly routes: NotificationsDocument["routes"];
    /** Where routes and formats are reread from while the server runs; null: they're fixed. */
    readonly file: string | null;
    /** The ConfigMap the app saves the file into (ADR 0031); null: read only in the app. */
    readonly configMap: NotificationsConfigMap | null;
  };
  /** Whether client routes need a signed-in device (ADR 0028). */
  readonly authRequired: boolean;
  /** Each handler's token, by handler id (ADR 0023); null: the handler API needs none. */
  readonly handlerTokens: ReadonlyMap<string, string> | null;
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return {
    host: result.data.HOST,
    port: result.data.PORT,
    logLevel: result.data.LOG_LEVEL,
    databaseUrl: result.data.DATABASE_URL,
    alertmanagers: new Map(
      Object.entries(result.data.ALERTMANAGERS ?? {}).map(
        ([instance, { url, username, password, irmIntegrationId }]) => [
          instance,
          {
            url,
            basicAuth:
              username !== undefined && password !== undefined ? { username, password } : null,
            irmIntegrationId: irmIntegrationId ?? null,
          },
        ],
      ),
    ),
    irm: irmOf(result.data),
    metrics: new Map(
      Object.entries(result.data.METRICS ?? {}).map(([instance, entry]) => [
        instance,
        metricsConfigOf(entry),
      ]),
    ),
    notifications: {
      destinations: new Map(Object.entries(result.data.NOTIFICATION_DESTINATIONS ?? {})),
      formats: new Map(Object.entries(result.data.NOTIFICATIONS?.formats ?? {})),
      routes: result.data.NOTIFICATIONS?.routes ?? [],
      file: result.data.NOTIFICATIONS_FILE ?? null,
      configMap: configMapOf(result.data),
    },
    authRequired: result.data.AUTH_REQUIRED,
    handlerTokens:
      result.data.HANDLER_TOKENS === undefined
        ? null
        : new Map(Object.entries(result.data.HANDLER_TOKENS)),
  };
}

function metricsConfigOf({
  url,
  username,
  password,
  bearerToken,
  headers,
  matchers,
}: z.infer<typeof metricsSchema>): MetricsConfig {
  let auth: MetricsConfig["auth"] = null;
  if (username !== undefined && password !== undefined) {
    auth = { kind: "basic", username, password };
  } else if (bearerToken !== undefined) {
    auth = { kind: "bearer", token: bearerToken };
  }
  return { url, auth, headers: headers ?? {}, matchers: matchers ?? {} };
}

function irmOf({ IRM_API_URL: url, IRM_API_TOKEN: token }: z.infer<typeof envSchema>) {
  return url !== undefined && token !== undefined ? { url, token } : null;
}
