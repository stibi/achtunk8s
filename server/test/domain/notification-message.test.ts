import { describe, expect, it } from "vitest";
import {
  defaultFormat,
  messageOf,
  type NotifiedOccurrence,
} from "../../src/domain/notification-message.ts";

const occurrence: NotifiedOccurrence = {
  kind: "fired",
  severity: "critical",
  title: "KubeDeploymentReplicasMismatch",
  summary: "Deployment has not matched the expected number of replicas.",
  labels: { namespace: "payments", deployment: "api", job: "kube-state-metrics", team: "pay" },
  annotations: {
    description:
      "Deployment payments/api has not matched the expected number of replicas for 15 minutes.",
  },
  links: [
    { kind: "source", url: "https://prometheus.example.com/graph" },
    { kind: "runbook", url: "javascript:alert(1)" },
  ],
  instance: "prod",
  channel: "platform",
  startsAt: new Date("2026-12-10T08:12:00Z"),
  endsAt: null,
  eventAt: new Date("2026-12-10T08:12:30Z"),
  firedInDay: 1,
};

describe("messageOf", () => {
  it("reads well with the default format: the affected thing first, no label dump", () => {
    const message = messageOf({ ...defaultFormat, labels: false }, occurrence);

    expect(message).toMatchObject({
      state: "firing",
      title: "KubeDeploymentReplicasMismatch",
      // The first workload label wins over the exporter's job.
      subject: "prod · payments · api",
      summary: "Deployment has not matched the expected number of replicas.",
      text: "Deployment payments/api has not matched the expected number of replicas for 15 minutes.",
      where: "prod / platform",
      facts: [],
      labels: [],
    });
  });

  it("fills placeholders, takes the first alternative that is set and drops empty facts", () => {
    const message = messageOf(
      {
        ...defaultFormat,
        title: "{{ labels.missing | annotations.headline | alert.title }} ({{alert.severity}})",
        subject: ["{{labels.missing}}", "{{alert.channel}}"],
        text: "{{alert.summary}}",
        facts: [
          { name: "Team", value: "{{labels.team}}" },
          { name: "Owner", value: "{{labels.owner}}" },
        ],
      },
      occurrence,
    );

    expect(message.title).toBe("KubeDeploymentReplicasMismatch (critical)");
    expect(message.subject).toBe("platform");
    // The same words as the summary aren't repeated.
    expect(message.text).toBeNull();
    expect(message.facts).toEqual([{ name: "Team", value: "pay" }]);
  });

  it("makes buttons only of web links, in the format's order", () => {
    const message = messageOf(defaultFormat, occurrence);

    expect(message.links).toEqual([
      { title: "Source", url: "https://prometheus.example.com/graph" },
    ]);
  });

  it("caps long values", () => {
    const message = messageOf(defaultFormat, { ...occurrence, summary: "x".repeat(5000) });

    expect(message.summary).toHaveLength(1000);
    expect(message.summary?.endsWith("…")).toBe(true);
  });

  it("says what happened by the event, not by the occurrence's state now", () => {
    expect(messageOf(defaultFormat, { ...occurrence, kind: "reopened" }).state).toBe(
      "firing-again",
    );
    expect(messageOf(defaultFormat, { ...occurrence, kind: "resent" }).state).toBe("still-firing");
    expect(messageOf(defaultFormat, { ...occurrence, kind: "resolved" }).state).toBe("resolved");
  });
});
