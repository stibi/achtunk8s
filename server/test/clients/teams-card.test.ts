import { describe, expect, it } from "vitest";
import { teamsCardOf, teamsMessageOf } from "../../src/clients/teams-card.ts";
import {
  defaultFormat,
  messageOf,
  type NotifiedOccurrence,
} from "../../src/domain/notification-message.ts";

// Made-up alert. The golden files are the default card: paste one into the Adaptive Cards
// Designer (https://adaptivecards.microsoft.com/designer, host app Microsoft Teams) to see it.
const firing: NotifiedOccurrence = {
  kind: "fired",
  severity: "critical",
  title: "KubePodCrashLooping",
  summary: "Pod is crash looping.",
  labels: {
    alertname: "KubePodCrashLooping",
    container: "api",
    namespace: "payments",
    pod: "api-7c9d8b6f5-x2k4q",
    severity: "critical",
  },
  annotations: {
    description:
      'Pod payments/api-7c9d8b6f5-x2k4q (api) is in waiting state (reason: "CrashLoopBackOff").',
    runbook_url: "https://runbooks.example.com/kubepodcrashlooping",
    summary: "Pod is crash looping.",
  },
  links: [
    { kind: "source", url: "https://prometheus.example.com/graph?g0.expr=up" },
    { kind: "runbook", url: "https://runbooks.example.com/kubepodcrashlooping" },
  ],
  instance: "prod",
  channel: "platform",
  startsAt: new Date("2026-12-10T08:12:00Z"),
  endsAt: null,
  eventAt: new Date("2026-12-10T08:12:30Z"),
  firedInDay: 3,
};

const resolved: NotifiedOccurrence = {
  ...firing,
  kind: "resolved",
  endsAt: new Date("2026-12-10T08:54:00Z"),
  eventAt: new Date("2026-12-10T08:54:30Z"),
};

const card = (occurrence: NotifiedOccurrence) => teamsCardOf(messageOf(defaultFormat, occurrence));
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Every TextBlock's text: the server's own words, where markdown and date functions work. */
function textBlocks(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(textBlocks);
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const own =
    (value as { type?: unknown }).type === "TextBlock" ? [(value as { text: string }).text] : [];
  return [...own, ...Object.values(value).flatMap(textBlocks)];
}

describe("the Teams card", () => {
  it("draws a firing alert", async () => {
    await expect(json(card(firing))).toMatchFileSnapshot("../fixtures/teams/default-firing.json");
  });

  it("draws a resolved alert", async () => {
    await expect(json(card(resolved))).toMatchFileSnapshot(
      "../fixtures/teams/default-resolved.json",
    );
  });

  it("wraps the card in the message envelope a Workflows webhook takes", () => {
    expect(teamsMessageOf(messageOf(defaultFormat, firing))).toEqual({
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          contentUrl: null,
          content: card(firing),
        },
      ],
    });
  });

  it("keeps values from the alert out of markdown and date functions", () => {
    const hostile =
      "**urgent** [click](https://phish.example.com) {{DATE(2026-12-10T08:12:00Z, LONG)}}";
    const drawn = card({
      ...firing,
      title: hostile,
      summary: hostile,
      labels: { ...firing.labels, note: hostile },
      annotations: { description: hostile },
    });

    expect(JSON.stringify(drawn)).toContain("phish.example.com");
    expect(textBlocks(drawn).some((text) => text.includes("phish") || text.includes("LONG"))).toBe(
      false,
    );
  });

  it("drops the labels and then more to stay under Teams' size limit, and says so", () => {
    const labels = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [`label_${index}`, "v".repeat(290)]),
    );

    const drawn = card({ ...firing, labels });
    const size = new TextEncoder().encode(JSON.stringify(drawn)).length;

    expect(size).toBeLessThanOrEqual(24_000);
    expect(JSON.stringify(drawn)).not.toContain("label_0");
    expect(textBlocks(drawn)).toContain("Shortened to fit Teams' size limit.");
  });
});
