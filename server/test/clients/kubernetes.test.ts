import { describe, expect, it } from "vitest";
import { readConfigMapKey, writeConfigMapKey } from "../../src/clients/kubernetes.ts";
import { startKubernetesStub } from "../kubernetes-stub.ts";

// The ConfigMap the app saves the routing into (ADR 0031).

describe("readConfigMapKey", () => {
  it("returns the key's text and the ConfigMap's version, sending the service account's token", async () => {
    const kubernetes = await startKubernetesStub("routes: []\n");

    expect(await readConfigMapKey(kubernetes.target)).toEqual({
      kind: "read",
      text: "routes: []\n",
      version: "100",
    });
    // Trimmed: the token file ends with a newline.
    expect(kubernetes.requests[0]?.authorization).toBe("Bearer service-account-token");
  });

  it("returns null for an absent key, and why it failed otherwise", async () => {
    const kubernetes = await startKubernetesStub(null);
    expect(await readConfigMapKey(kubernetes.target)).toMatchObject({ kind: "read", text: null });

    kubernetes.fail(403);
    expect(await readConfigMapKey(kubernetes.target)).toEqual({
      kind: "failed",
      reason: "HTTP 403",
    });

    const nowhere = { ...kubernetes.target, apiUrl: "http://127.0.0.1:1" };
    expect(await readConfigMapKey(nowhere)).toEqual({
      kind: "failed",
      reason: "unreachable (ECONNREFUSED)",
    });
  });
});

describe("writeConfigMapKey", () => {
  it("writes the key with a merge patch while the version is current, and refuses a stale one", async () => {
    const kubernetes = await startKubernetesStub("routes: []\n");

    const written = await writeConfigMapKey(kubernetes.target, "routes: [a]\n", "100");

    expect(written).toEqual({ kind: "written", version: "101" });
    expect(kubernetes.data["notifications.yaml"]).toBe("routes: [a]\n");
    expect(kubernetes.requests.at(-1)?.type).toBe("application/merge-patch+json");

    // Someone else's save moved the version on: nothing is written.
    expect(await writeConfigMapKey(kubernetes.target, "routes: [b]\n", "100")).toEqual({
      kind: "conflict",
    });
    expect(kubernetes.data["notifications.yaml"]).toBe("routes: [a]\n");
  });
});
