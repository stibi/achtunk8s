import { basename } from "node:path";
import { z } from "zod";

// Where the app saves the notification routing (ADR 0031): a ConfigMap in the server's own
// namespace, written through the Kubernetes API. Part of config.ts's environment.

export const configMapEnv = {
  // The ConfigMap that holds NOTIFICATIONS_FILE, in the server's namespace: the app saves the
  // routing into it. Its key is the file's name. Unset: the app shows the routing read only.
  NOTIFICATIONS_CONFIGMAP: z
    .string()
    .regex(/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/, "a ConfigMap name")
    .optional(),
  // Set by Kubernetes in every pod: where its API is.
  KUBERNETES_SERVICE_HOST: z.string().min(1).optional(),
  KUBERNETES_SERVICE_PORT: z.coerce.number().int().min(1).max(65_535).default(443),
};

interface ConfigMapEnv {
  readonly NOTIFICATIONS_FILE?: string | undefined;
  readonly NOTIFICATIONS_CONFIGMAP?: string | undefined;
  readonly KUBERNETES_SERVICE_HOST?: string | undefined;
  readonly KUBERNETES_SERVICE_PORT: number;
}

/** Where the routing is saved. */
export interface NotificationsConfigMap {
  readonly name: string;
  /** The file's name: the ConfigMap's key mounted as it. */
  readonly key: string;
  /** The Kubernetes API, e.g. https://10.96.0.1:443. */
  readonly apiUrl: string;
}

export function configMapEnvIssues(env: ConfigMapEnv, context: z.RefinementCtx): void {
  if (env.NOTIFICATIONS_CONFIGMAP === undefined) {
    return;
  }
  if (env.NOTIFICATIONS_FILE === undefined) {
    context.addIssue({
      code: "custom",
      path: ["NOTIFICATIONS_CONFIGMAP"],
      message: "NOTIFICATIONS_CONFIGMAP needs NOTIFICATIONS_FILE, the file it is mounted as",
    });
  }
  if (env.KUBERNETES_SERVICE_HOST === undefined) {
    context.addIssue({
      code: "custom",
      path: ["NOTIFICATIONS_CONFIGMAP"],
      message:
        "NOTIFICATIONS_CONFIGMAP works only in a Kubernetes pod (no KUBERNETES_SERVICE_HOST)",
    });
  }
}

export function configMapOf(env: ConfigMapEnv): NotificationsConfigMap | null {
  const host = env.KUBERNETES_SERVICE_HOST;
  if (env.NOTIFICATIONS_CONFIGMAP === undefined || env.NOTIFICATIONS_FILE === undefined || !host) {
    return null;
  }
  // An IPv6 address goes in brackets in a URL.
  const address = host.includes(":") ? `[${host}]` : host;
  return {
    name: env.NOTIFICATIONS_CONFIGMAP,
    key: basename(env.NOTIFICATIONS_FILE),
    apiUrl: `https://${address}:${env.KUBERNETES_SERVICE_PORT}`,
  };
}
