import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { reasonOf } from "./failure-reason.ts";

// One key of one ConfigMap, read and written through the Kubernetes API with the pod's
// service account (ADR 0031): the notification routing the app saves. Nothing else of
// Kubernetes is used. The token is read for every call, since a projected token rotates.

export interface ConfigMapKey {
  /** E.g. https://10.96.0.1:443, from KUBERNETES_SERVICE_HOST and _PORT. */
  readonly apiUrl: string;
  readonly namespace: string;
  readonly name: string;
  readonly key: string;
  readonly token: () => Promise<string>;
  /** The cluster's CA in PEM; null trusts the system's (and plain http, in tests). */
  readonly ca: string | null;
}

export type ConfigMapRead =
  | { readonly kind: "read"; readonly text: string | null; readonly version: string }
  | { readonly kind: "failed"; readonly reason: string };

export type ConfigMapWrite =
  | { readonly kind: "written"; readonly version: string }
  /** Someone wrote it since `version`: nothing was written. */
  | { readonly kind: "conflict" }
  | { readonly kind: "failed"; readonly reason: string };

const timeoutMs = 10_000;

/** The key's text (null when the key is absent) and the ConfigMap's resourceVersion. */
export async function readConfigMapKey(target: ConfigMapKey): Promise<ConfigMapRead> {
  const response = await call(target, "GET", null);
  if (response.kind === "failed") {
    return response;
  }
  if (response.status !== 200) {
    return { kind: "failed", reason: `HTTP ${response.status}` };
  }
  const configMap = parsed(response.body);
  const version = configMap?.metadata?.resourceVersion;
  if (typeof version !== "string") {
    return { kind: "failed", reason: "no resourceVersion in the answer" };
  }
  const text = configMap?.data?.[target.key];
  return { kind: "read", text: typeof text === "string" ? text : null, version };
}

/**
 * Sets the key to `text` if the ConfigMap is still at `version`: a merge patch that names
 * the resourceVersion, which the API server refuses with 409 when it moved on.
 */
export async function writeConfigMapKey(
  target: ConfigMapKey,
  text: string,
  version: string,
): Promise<ConfigMapWrite> {
  const patch = { metadata: { resourceVersion: version }, data: { [target.key]: text } };
  const response = await call(target, "PATCH", JSON.stringify(patch));
  if (response.kind === "failed") {
    return response;
  }
  if (response.status === 409) {
    return { kind: "conflict" };
  }
  if (response.status !== 200) {
    return { kind: "failed", reason: `HTTP ${response.status}` };
  }
  const written = parsed(response.body)?.metadata?.resourceVersion;
  return typeof written === "string"
    ? { kind: "written", version: written }
    : { kind: "failed", reason: "no resourceVersion in the answer" };
}

interface ConfigMapJson {
  readonly metadata?: { readonly resourceVersion?: unknown };
  readonly data?: Readonly<Record<string, unknown>>;
}

function parsed(body: string): ConfigMapJson | null {
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === "object" && value !== null ? (value as ConfigMapJson) : null;
  } catch {
    return null;
  }
}

type Answer =
  | { readonly kind: "answered"; readonly status: number; readonly body: string }
  | { readonly kind: "failed"; readonly reason: string };

async function call(
  target: ConfigMapKey,
  method: "GET" | "PATCH",
  body: string | null,
): Promise<Answer> {
  let token: string;
  try {
    token = (await target.token()).trim();
  } catch (error) {
    return { kind: "failed", reason: `no service account token (${reasonOf(error)})` };
  }
  const url = new URL(
    `/api/v1/namespaces/${encodeURIComponent(target.namespace)}/configmaps/${encodeURIComponent(target.name)}`,
    target.apiUrl,
  );
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    const outgoing = send(
      url,
      {
        method,
        timeout: timeoutMs,
        ...(target.ca === null ? {} : { ca: target.ca }),
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(body === null ? {} : { "content-type": "application/merge-patch+json" }),
        },
      },
      (incoming) => {
        let text = "";
        incoming.setEncoding("utf8");
        incoming.on("data", (chunk: string) => {
          text += chunk;
        });
        incoming.on("end", () =>
          resolve({ kind: "answered", status: incoming.statusCode ?? 0, body: text }),
        );
        incoming.on("error", (error) =>
          resolve({ kind: "failed", reason: `unreachable (${codeOf(error)})` }),
        );
      },
    );
    outgoing.on("timeout", () =>
      outgoing.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })),
    );
    outgoing.on("error", (error) =>
      resolve({ kind: "failed", reason: `unreachable (${codeOf(error)})` }),
    );
    outgoing.end(body ?? undefined);
  });
}

/** node:http puts the code on the error itself; fetch puts it on its cause. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : reasonOf(error);
}
