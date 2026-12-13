import { describe, expect, it } from "vitest";
import { notificationsYaml, parseNotificationsFile } from "../../src/config/notifications.ts";

const destinations = new Set(["team"]);

function routing(text: string) {
  const parsed = parseNotificationsFile(text, destinations);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.value;
}

function failure(text: string): string {
  const parsed = parseNotificationsFile(text, destinations);
  if (parsed.ok) {
    throw new Error("the file parsed");
  }
  return parsed.error;
}

describe("parseNotificationsFile (ADR 0031)", () => {
  it("reads YAML, with a route's name and whether it is on", () => {
    const value = routing(`
formats:
  short:
    title: "{{labels.alertname}} on {{labels.pod}}"
routes:
  - name: Payments criticals
    destination: team
    format: short
    severity: critical
    match:
      namespace: [payments, checkout]
  - destination: team
    enabled: false
`);

    expect(value.formats).toEqual({ short: { title: "{{labels.alertname}} on {{labels.pod}}" } });
    expect(value.routes).toEqual([
      {
        name: "Payments criticals",
        enabled: true,
        destination: "team",
        format: "short",
        severity: ["critical"],
        match: { namespace: ["payments", "checkout"] },
        resolved: true,
        resent: false,
      },
      {
        enabled: false,
        destination: "team",
        format: "default",
        match: {},
        resolved: true,
        resent: false,
      },
    ]);
  });

  it("reads the JSON that NOTIFICATIONS holds, and an empty file as no routes", () => {
    expect(routing('{"routes": [{"destination": "team"}]}').routes).toHaveLength(1);
    expect(routing("")).toEqual({ formats: {}, routes: [] });
  });

  it("says what is wrong and where", () => {
    expect(failure("routes: [")).toMatch(/^not valid YAML/);
    // The reason reaches every client, so it never quotes the file.
    const quoted = failure("routes: [\n  - url: https://hook.example.com/secret");
    expect(quoted).toBe("not valid YAML: BLOCK_IN_FLOW at line 2, column 3");
    expect(failure("routes:\n  - destination: nowhere\n")).toMatch(
      /no destination "nowhere" in NOTIFICATION_DESTINATIONS \(at routes\.0\.destination\)/,
    );
    expect(failure("routes:\n  - destination: team\n    format: fancy\n")).toMatch(
      /no format "fancy" in formats \(at routes\.0\.format\)/,
    );
    expect(failure("routes:\n  - destination: team\n    enabled: maybe\n")).toMatch(
      /routes\[0\]\.enabled/,
    );
    expect(failure("formats:\n  a:\n    title: '{{node}}'\n")).toMatch(/formats\.a\.title/);
    expect(failure("color: red\n")).toMatch(/color/);
  });

  it("refuses a file too large or with too many aliases before it takes memory", () => {
    expect(failure(`# ${"x".repeat(1024 * 1024)}`)).toMatch(/larger than/);
    const laughs = [
      "a: &a [x, x, x, x, x, x, x, x, x, x]",
      ...Array.from(
        { length: 8 },
        (_, index) =>
          `${"bcdefghi"[index]}: &${"bcdefghi"[index]} [${Array(10).fill(`*${"abcdefgh"[index]}`).join(", ")}]`,
      ),
    ].join("\n");
    expect(failure(laughs)).toMatch(/not valid YAML/);
  });
});

describe("notificationsYaml (ADR 0031)", () => {
  const file = `
formats:
  short:
    title: "{{labels.alertname}}"
    links: [runbook]
routes:
  - name: Payments criticals
    destination: team
    format: short
    severity: [critical]
    instance: [lab, prod]
    match:
      namespace: [payments]
      alertname: { not: [Watchdog] }
      pod: { regex: "api-.*" }
      node: { present: false }
    resent: true
  - destination: team
    enabled: false
    resolved: false
`;

  it("writes what reads back to the same routing", () => {
    const value = routing(file);
    expect(routing(notificationsYaml(value))).toEqual(value);
  });

  it("leaves defaults out and writes a list of one as its value", () => {
    expect(notificationsYaml(routing(file))).toBe(`formats:
  short:
    title: "{{labels.alertname}}"
    links:
      - runbook
routes:
  - name: Payments criticals
    destination: team
    format: short
    severity: critical
    instance:
      - lab
      - prod
    match:
      namespace: payments
      alertname:
        not: Watchdog
      pod:
        regex: api-.*
      node:
        present: false
    resent: true
  - enabled: false
    destination: team
    resolved: false
`);
    expect(notificationsYaml(routing(""))).toBe("routes: []\n");
  });
});
