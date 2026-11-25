import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

describe("loadConfig", () => {
  const databaseUrl = "postgres://achtung:secret@db.example.com:5432/achtung";

  it("uses defaults for everything but the database", () => {
    expect(loadConfig({ DATABASE_URL: databaseUrl })).toEqual({
      host: "0.0.0.0",
      port: 8080,
      logLevel: "info",
      databaseUrl,
      alertmanagers: new Map(),
      irm: null,
      metrics: new Map(),
      notifications: { destinations: new Map(), formats: new Map(), routes: [] },
      authRequired: true,
      handlerTokens: null,
    });
  });

  it("requires a Postgres database URL", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: "mysql://db.example.com/achtung" })).toThrow(
      /DATABASE_URL/,
    );
  });

  it("fails fast on invalid values", () => {
    expect(() => loadConfig({ DATABASE_URL: databaseUrl, PORT: "not-a-port" })).toThrow(/PORT/);
  });

  it("reads each instance's Alertmanager, with optional basic auth", () => {
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      ALERTMANAGERS: JSON.stringify({
        onprem: { url: "http://alertmanager.monitoring.svc:9093", irmIntegrationId: "CABC123" },
        edge: { url: "https://alertmanager.example.com/", username: "achtung", password: "pw" },
      }),
    });

    expect(config.alertmanagers).toEqual(
      new Map([
        [
          "onprem",
          {
            url: "http://alertmanager.monitoring.svc:9093",
            basicAuth: null,
            irmIntegrationId: "CABC123",
          },
        ],
        [
          "edge",
          {
            url: "https://alertmanager.example.com/",
            basicAuth: { username: "achtung", password: "pw" },
            irmIntegrationId: null,
          },
        ],
      ]),
    );
  });

  it.each([
    ["not JSON", "{onprem"],
    ["an invalid instance name", JSON.stringify({ Onprem: { url: "http://am:9093" } })],
    ["a URL that is not HTTP", JSON.stringify({ onprem: { url: "ftp://am" } })],
    [
      "a username without a password",
      JSON.stringify({ onprem: { url: "http://am", username: "a" } }),
    ],
    ["an unknown field", JSON.stringify({ onprem: { url: "http://am", token: "t" } })],
    ["credentials in the URL", JSON.stringify({ onprem: { url: "http://a:s3cret@am:9093" } })],
    ["a URL that is not a URL", JSON.stringify({ onprem: { url: "not a url" } })],
    [
      "an IRM integration ID that is not one",
      JSON.stringify({ onprem: { url: "http://am", irmIntegrationId: "C1&perpage=100" } }),
    ],
    [
      "an empty IRM integration ID",
      JSON.stringify({ onprem: { url: "http://am", irmIntegrationId: "" } }),
    ],
  ])("rejects ALERTMANAGERS with %s", (_, value) => {
    expect(() => loadConfig({ DATABASE_URL: databaseUrl, ALERTMANAGERS: value })).toThrow(
      /ALERTMANAGERS/,
    );
  });

  it("never puts a password in its error", () => {
    const value = JSON.stringify({
      onprem: { url: "ftp://am", username: "a", password: "s3cret" },
    });
    expect(() => loadConfig({ DATABASE_URL: databaseUrl, ALERTMANAGERS: value })).toThrow(
      expect.not.objectContaining({ message: expect.stringContaining("s3cret") }),
    );
  });

  const irmUrl = "https://oncall.example.com/oncall";

  it("reads Grafana IRM's API URL and token", () => {
    expect(
      loadConfig({ DATABASE_URL: databaseUrl, IRM_API_URL: irmUrl, IRM_API_TOKEN: "t0ken" }).irm,
    ).toEqual({ url: irmUrl, token: "t0ken" });
  });

  it.each([
    ["a URL without a token", { IRM_API_URL: irmUrl }, /IRM_API_TOKEN/],
    ["a token without a URL", { IRM_API_TOKEN: "t0ken" }, /IRM_API_TOKEN/],
    ["an empty token", { IRM_API_URL: irmUrl, IRM_API_TOKEN: "" }, /IRM_API_TOKEN/],
    ["a URL that is not HTTP", { IRM_API_URL: "ftp://oncall", IRM_API_TOKEN: "t" }, /IRM_API_URL/],
    [
      "credentials in the URL",
      { IRM_API_URL: "https://user:s3cret@oncall.example.com/oncall", IRM_API_TOKEN: "t" },
      /IRM_API_URL/,
    ],
  ])("rejects IRM with %s", (_, env, field) => {
    expect(() => loadConfig({ DATABASE_URL: databaseUrl, ...env })).toThrow(field);
  });

  it("never puts the IRM token or URL credentials in its error", () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: databaseUrl,
        IRM_API_URL: "https://user:s3cret@oncall.example.com/oncall",
        IRM_API_TOKEN: "t0ken-s3cret",
      }),
    ).toThrow(expect.not.objectContaining({ message: expect.stringMatching(/s3cret/) }));
  });

  it("reads each instance's metrics backend, with optional auth, headers and matchers", () => {
    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      METRICS: JSON.stringify({
        "eu-prod": { url: "http://prometheus.monitoring.svc:9090" },
        edge: {
          url: "https://mimir.example.com/prometheus",
          bearerToken: "t0ken",
          headers: { "X-Scope-OrgID": "tenant-1" },
          matchers: { cluster: "edge" },
        },
        lab: { url: "https://metrics.example.com/", username: "achtung", password: "pw" },
      }),
    });

    expect(config.metrics).toEqual(
      new Map([
        [
          "eu-prod",
          { url: "http://prometheus.monitoring.svc:9090", auth: null, headers: {}, matchers: {} },
        ],
        [
          "edge",
          {
            url: "https://mimir.example.com/prometheus",
            auth: { kind: "bearer", token: "t0ken" },
            headers: { "X-Scope-OrgID": "tenant-1" },
            matchers: { cluster: "edge" },
          },
        ],
        [
          "lab",
          {
            url: "https://metrics.example.com/",
            auth: { kind: "basic", username: "achtung", password: "pw" },
            headers: {},
            matchers: {},
          },
        ],
      ]),
    );
  });

  it.each([
    ["not JSON", "{eu-prod"],
    ["an invalid instance name", { Onprem: { url: "http://p:9090" } }],
    ["a URL that is not HTTP", { "eu-prod": { url: "ftp://p" } }],
    ["credentials in the URL", { "eu-prod": { url: "http://a:s3cret@p:9090" } }],
    ["a password without a username", { "eu-prod": { url: "http://p", password: "pw" } }],
    [
      "basic auth and a bearer token",
      { "eu-prod": { url: "http://p", username: "a", password: "pw", bearerToken: "t" } },
    ],
    [
      "an Authorization header",
      { "eu-prod": { url: "http://p", headers: { Authorization: "t" } } },
    ],
    [
      "a header value over lines",
      { "eu-prod": { url: "http://p", headers: { "X-A": "a\r\nB: c" } } },
    ],
    [
      "a matcher that is not a label name",
      { "eu-prod": { url: "http://p", matchers: { "a-b": "c" } } },
    ],
    ["an unknown field", { "eu-prod": { url: "http://p", query: "up" } }],
  ])("rejects METRICS with %s", (_, value) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    expect(() => loadConfig({ DATABASE_URL: databaseUrl, METRICS: text })).toThrow(/METRICS/);
  });

  it("never puts a metrics backend's secrets in its error", () => {
    const value = JSON.stringify({
      "eu-prod": { url: "ftp://p", username: "a", password: "s3cret", bearerToken: "t0ken-s3cret" },
    });
    expect(() => loadConfig({ DATABASE_URL: databaseUrl, METRICS: value })).toThrow(
      expect.not.objectContaining({ message: expect.stringContaining("s3cret") }),
    );
  });

  describe("notifications (ADR 0030)", () => {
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
});
