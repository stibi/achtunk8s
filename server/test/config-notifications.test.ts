import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const databaseUrl = "postgres://achtung:secret@db.example.com:5432/achtung";

describe("loadConfig: notifications (ADR 0030, 0031)", () => {
  const webhook =
    "https://example.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?sig=secret-signature";
  const destinations = JSON.stringify({
    "platform-team": { kind: "teams-webhook", url: webhook },
  });
  const load = (notifications: unknown, destinationsJson = destinations) =>
    loadConfig({
      DATABASE_URL: databaseUrl,
      NOTIFICATION_DESTINATIONS: destinationsJson,
      NOTIFICATIONS: JSON.stringify(notifications),
    });
  const failure = (notifications: unknown, destinationsJson = destinations) => {
    try {
      load(notifications, destinationsJson);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("the config loaded");
  };

  it("reads destinations, formats and routes, with defaults", () => {
    const config = load({
      formats: {
        payments: { title: "{{ annotations.summary | alert.title }}", links: ["runbook"] },
      },
      routes: [
        {
          destination: "platform-team",
          format: "payments",
          severity: "critical",
          instance: ["prod"],
          match: {
            namespace: "payments",
            alertname: { not: ["Watchdog", "InfoInhibitor"] },
            pod: { regex: "api-.*" },
            team: { present: true },
          },
          resent: true,
        },
        { destination: "platform-team" },
      ],
    });

    expect(config.notifications.destinations).toEqual(
      new Map([["platform-team", { kind: "teams-webhook", url: webhook }]]),
    );
    expect(config.notifications.formats).toEqual(
      new Map([
        ["payments", { title: "{{ annotations.summary | alert.title }}", links: ["runbook"] }],
      ]),
    );
    expect(config.notifications.routes).toEqual([
      {
        enabled: true,
        destination: "platform-team",
        format: "payments",
        severity: ["critical"],
        instance: ["prod"],
        match: {
          namespace: ["payments"],
          alertname: { not: ["Watchdog", "InfoInhibitor"] },
          pod: { regex: "api-.*" },
          team: { present: true },
        },
        resolved: true,
        resent: true,
      },
      {
        enabled: true,
        destination: "platform-team",
        format: "default",
        match: {},
        resolved: true,
        resent: false,
      },
    ]);
  });

  it("refuses a route to an unknown destination or format", () => {
    expect(failure({ routes: [{ destination: "nowhere" }] })).toMatch(
      /no destination "nowhere" in NOTIFICATION_DESTINATIONS/,
    );
    expect(failure({ routes: [{ destination: "platform-team", format: "fancy" }] })).toMatch(
      /no format "fancy" in formats/,
    );
  });

  it("refuses an unknown placeholder, a broken template and a bad regex", () => {
    expect(failure({ formats: { a: { title: "{{labels.pod}} on {{node}}" } } })).toMatch(
      /formats\.a\.title/,
    );
    expect(failure({ formats: { a: { title: "{{labels.pod" } } })).toMatch(/formats\.a\.title/);
    expect(
      failure({ routes: [{ destination: "platform-team", match: { pod: { regex: "(" } } }] }),
    ).toMatch(/not a valid regular expression/);
    expect(failure({ routes: [{ destination: "platform-team", match: { pod: {} } }] })).toMatch(
      /routes/,
    );
  });

  it("takes routes and formats from a file instead, read while the server runs (ADR 0031)", () => {
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      NOTIFICATION_DESTINATIONS: destinations,
      NOTIFICATIONS_FILE: "/etc/achtung/notifications.yaml",
    });

    expect(config.notifications.file).toBe("/etc/achtung/notifications.yaml");
    expect(config.notifications.routes).toEqual([]);
    expect(() =>
      loadConfig({
        DATABASE_URL: databaseUrl,
        NOTIFICATIONS: "{}",
        NOTIFICATIONS_FILE: "/etc/achtung/notifications.yaml",
      }),
    ).toThrow(/NOTIFICATIONS or NOTIFICATIONS_FILE, not both/);
  });

  it("finds the ConfigMap the file is saved into, and the Kubernetes API, for the app's edits", () => {
    const env = {
      DATABASE_URL: databaseUrl,
      NOTIFICATIONS_FILE: "/etc/achtung/notifications.yaml",
      NOTIFICATIONS_CONFIGMAP: "notification-routes",
      KUBERNETES_SERVICE_HOST: "fd00::1",
    };

    expect(loadConfig(env).notifications.configMap).toEqual({
      name: "notification-routes",
      key: "notifications.yaml",
      apiUrl: "https://[fd00::1]:443",
    });
    expect(
      loadConfig({ ...env, NOTIFICATIONS_CONFIGMAP: undefined }).notifications.configMap,
    ).toBeNull();
    expect(() => loadConfig({ ...env, NOTIFICATIONS_FILE: undefined })).toThrow(
      /NOTIFICATIONS_CONFIGMAP/,
    );
    expect(() => loadConfig({ ...env, KUBERNETES_SERVICE_HOST: undefined })).toThrow(
      /KUBERNETES_SERVICE_HOST/,
    );
    expect(() => loadConfig({ ...env, NOTIFICATIONS_CONFIGMAP: "Not A Name" })).toThrow(
      /NOTIFICATIONS_CONFIGMAP/,
    );
  });

  it("never quotes a webhook URL in an error", () => {
    const message = failure(
      { routes: [] },
      JSON.stringify({
        a: { kind: "teams-webhook", url: "ftp://example.com/hook?sig=secret-signature" },
        b: { kind: "teams-webhook", url: "https://user:secret-signature@example.com/hook" },
        c: { kind: "slack", url: webhook },
      }),
    );

    expect(message).toMatch(/NOTIFICATION_DESTINATIONS/);
    expect(message).not.toContain("secret-signature");
  });
});
