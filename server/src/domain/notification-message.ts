import type { AlertLink, Severity } from "./alert.ts";
import { ownValue } from "./notification-route.ts";
import type { ChangeKind } from "./occurrence.ts";

/**
 * How a notification reads (ADR 0030): which words and facts, never how the card is built.
 * Templates are text with `{{…}}` placeholders, checked by the config: `labels.<name>`,
 * `annotations.<name>`, `alert.title`, `alert.summary`, `alert.severity`, `alert.instance`,
 * `alert.channel`, and `a | b` for the first of them that isn't empty.
 */
export interface NotificationFormat {
  readonly title: string;
  /** Joined with " · ", empty parts left out: what the alert is about, e.g. the pod. */
  readonly subject: readonly string[];
  readonly summary: string;
  readonly text: string;
  readonly facts: readonly { readonly name: string; readonly value: string }[];
  /** The alert's links that become buttons, in this order. */
  readonly links: readonly AlertLink["kind"][];
  /** Whether every label can be unfolded at the bottom. */
  readonly labels: boolean;
}

/** The format a route without one uses, and what a format's missing fields come from. */
export const defaultFormat: NotificationFormat = {
  title: "{{alert.title}}",
  subject: [
    "{{alert.instance}}",
    "{{labels.namespace}}",
    "{{labels.pod|labels.deployment|labels.statefulset|labels.daemonset|labels.job_name|labels.service|labels.node|labels.instance|labels.job}}",
  ],
  summary: "{{alert.summary}}",
  text: "{{annotations.description}}",
  facts: [
    { name: "Reason", value: "{{labels.reason}}" },
    { name: "Container", value: "{{labels.container}}" },
  ],
  links: ["runbook", "dashboard", "source"],
  labels: true,
};

/** A format as configured: each field it leaves out comes from the default. */
export type FormatOverrides = {
  readonly [Field in keyof NotificationFormat]?: NotificationFormat[Field] | undefined;
};

export function formatOf(overrides: FormatOverrides): NotificationFormat {
  return {
    title: overrides.title ?? defaultFormat.title,
    subject: overrides.subject ?? defaultFormat.subject,
    summary: overrides.summary ?? defaultFormat.summary,
    text: overrides.text ?? defaultFormat.text,
    facts: overrides.facts ?? defaultFormat.facts,
    links: overrides.links ?? defaultFormat.links,
    labels: overrides.labels ?? defaultFormat.labels,
  };
}

/**
 * The occurrence and the event a notification is about, as the sweep reads them. The state
 * is the event's, not the occurrence's now: a card sent late still says what happened.
 */
export interface NotifiedOccurrence {
  readonly kind: Exclude<ChangeKind, "reminded">;
  readonly severity: Severity;
  readonly title: string;
  readonly summary: string | null;
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations: Readonly<Record<string, string>>;
  readonly links: readonly AlertLink[];
  readonly instance: string;
  readonly channel: string;
  readonly startsAt: Date;
  /** When it ended, for a resolve; null for any other event. */
  readonly endsAt: Date | null;
  /** When the event happened, e.g. the resend. */
  readonly eventAt: Date;
  /**
   * The alert's `fired` and `reopened` events in the 24 hours up to this one, over all its
   * occurrences (its identity, ADR 0007), this one included.
   */
  readonly firedInDay: number;
}

/** A notification, ready to be drawn by a destination. Every string is plain text. */
export interface NotificationMessage {
  readonly state: "firing" | "firing-again" | "still-firing" | "resolved";
  readonly severity: Severity;
  readonly title: string;
  readonly subject: string;
  readonly summary: string | null;
  readonly text: string | null;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly eventAt: Date;
  readonly firedInDay: number;
  readonly where: string;
  readonly facts: readonly { readonly name: string; readonly value: string }[];
  readonly links: readonly { readonly title: string; readonly url: string }[];
  /** Sorted by name; empty when the format leaves them out. */
  readonly labels: readonly { readonly name: string; readonly value: string }[];
}

const limits = { title: 200, subject: 200, summary: 1000, text: 1500, fact: 500, label: 300 };
const maxLabels = 60;
const linkTitles: Record<AlertLink["kind"], string> = {
  runbook: "Runbook",
  dashboard: "Dashboard",
  source: "Source",
};

export function messageOf(
  format: NotificationFormat,
  occurrence: NotifiedOccurrence,
): NotificationMessage {
  const fill = (template: string, limit: number) =>
    capped(withoutLabelDump(render(template, occurrence)).trim(), limit);
  const summary = fill(format.summary, limits.summary);
  const text = fill(format.text, limits.text);
  return {
    state: states[occurrence.kind],
    severity: occurrence.severity,
    title: fill(format.title, limits.title) || capped(occurrence.title, limits.title),
    subject: capped(
      format.subject
        .map((part) => render(part, occurrence).trim())
        .filter((part) => part !== "")
        .join(" · "),
      limits.subject,
    ),
    summary: summary || null,
    text: text === "" || text === summary ? null : text,
    startsAt: occurrence.startsAt,
    endsAt: occurrence.endsAt,
    eventAt: occurrence.eventAt,
    firedInDay: occurrence.firedInDay,
    where: `${occurrence.instance} / ${occurrence.channel}`,
    facts: format.facts
      .map(({ name, value }) => ({ name, value: fill(value, limits.fact) }))
      .filter(({ value }) => value !== ""),
    links: format.links.flatMap((kind) =>
      occurrence.links
        .filter((link) => link.kind === kind && isWebURL(link.url))
        .slice(0, 1)
        .map((link) => ({ title: linkTitles[kind], url: link.url })),
    ),
    labels: format.labels
      ? Object.keys(occurrence.labels)
          .toSorted()
          .slice(0, maxLabels)
          .map((name) => ({
            name,
            value: capped(ownValue(occurrence.labels, name) ?? "", limits.label),
          }))
      : [],
  };
}

const states = {
  fired: "firing",
  reopened: "firing-again",
  resent: "still-firing",
  resolved: "resolved",
} as const satisfies Record<NotifiedOccurrence["kind"], NotificationMessage["state"]>;

const placeholder = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** The template with each placeholder replaced by its first value that isn't empty. */
function render(template: string, occurrence: NotifiedOccurrence): string {
  return template.replaceAll(placeholder, (_, expression: string) => {
    for (const choice of expression.split("|")) {
      const value = referenced(choice.trim(), occurrence);
      if (value !== undefined && value !== "") {
        return value;
      }
    }
    return "";
  });
}

function referenced(reference: string, occurrence: NotifiedOccurrence): string | undefined {
  const dot = reference.indexOf(".");
  const [scope, name] = [reference.slice(0, dot), reference.slice(dot + 1)];
  if (scope === "labels" || scope === "annotations") {
    return ownValue(occurrence[scope], name);
  }
  const { title, summary, severity, instance, channel } = occurrence;
  return ownValue({ title, summary: summary ?? "", severity, instance, channel }, name);
}

/**
 * The text without the lines that print an alert's value or all its labels, as in
 * `VALUE = {{ $value }}` and `LABELS = {{ $labels }}`, a common rule template: the card shows
 * the labels already, and a Go map is unreadable.
 */
function withoutLabelDump(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*(?:(?:VALUE|LABELS)\s*=|map\[.*\]\s*$)/.test(line))
    .join("\n");
}

function capped(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function isWebURL(url: string): boolean {
  return /^https?:\/\//i.test(url) && URL.canParse(url);
}
