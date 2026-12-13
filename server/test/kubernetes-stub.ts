import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { onTestFinished } from "vitest";
import type { ConfigMapKey } from "../src/clients/kubernetes.ts";

/**
 * A stand-in for the Kubernetes API with one ConfigMap (ADR 0031), so tests never reach a
 * cluster. A merge patch naming a resourceVersion other than the current one gets 409, as
 * from the API server; every write moves the version on.
 */
export interface KubernetesStub {
  /** Where the client points, and the key it reads. */
  readonly target: ConfigMapKey;
  /** The ConfigMap's data and version now. */
  readonly data: Record<string, string>;
  version(): string;
  /** Changes the key as `kubectl edit` would: the version moves on. */
  edit(text: string): void;
  /** Every request's method and authorization header. */
  readonly requests: {
    method: string;
    authorization: string | undefined;
    type: string | undefined;
  }[];
  /** Answers the next request with this status instead. */
  fail(status: number): void;
}

export async function startKubernetesStub(initial: string | null): Promise<KubernetesStub> {
  const data: Record<string, string> = initial === null ? {} : { "notifications.yaml": initial };
  let version = 100;
  let failing: number | null = null;
  const requests: KubernetesStub["requests"] = [];
  const path = "/api/v1/namespaces/achtung/configmaps/notification-routes";
  /** The status and body for a request, as the API server would answer. */
  function respond(
    method: string | undefined,
    url: string | undefined,
    body: string,
  ): [number, unknown] {
    if (failing !== null) {
      const status = failing;
      failing = null;
      return [status, { kind: "Status", code: status }];
    }
    if (url !== path) {
      return [404, { kind: "Status", code: 404 }];
    }
    if (method === "PATCH") {
      const patch = JSON.parse(body) as {
        metadata?: { resourceVersion?: string };
        data?: Record<string, string>;
      };
      if (patch.metadata?.resourceVersion !== String(version)) {
        return [409, { kind: "Status", code: 409, reason: "Conflict" }];
      }
      Object.assign(data, patch.data);
      version += 1;
    }
    return [
      200,
      { metadata: { name: "notification-routes", resourceVersion: String(version) }, data },
    ];
  }
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      requests.push({
        method: request.method ?? "",
        authorization: request.headers.authorization,
        type: request.headers["content-type"],
      });
      const [status, value] = respond(request.method, request.url, body);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  return {
    target: {
      apiUrl: `http://127.0.0.1:${port}`,
      namespace: "achtung",
      name: "notification-routes",
      key: "notifications.yaml",
      token: async () => "service-account-token\n",
      ca: null,
    },
    data,
    version: () => String(version),
    edit(text) {
      data["notifications.yaml"] = text;
      version += 1;
    },
    requests,
    fail(status) {
      failing = status;
    },
  };
}
