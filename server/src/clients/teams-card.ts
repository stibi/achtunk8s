import type { NotificationMessage } from "../domain/notification-message.ts";

// An Adaptive Card for a Teams channel, as a Workflows webhook takes it (ADR 0030):
// https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/cards-reference
// Every value from an alert goes into a TextRun, which renders neither markdown nor date
// functions. TextBlocks carry only the server's own words, e.g. the times.

type Element = Readonly<Record<string, unknown>>;

/** Teams refuses messages over about 28 KB; the envelope and some margin take the rest. */
const maxCardBytes = 24_000;

const bandStyles = {
  critical: "attention",
  warning: "warning",
  info: "accent",
  unknown: "emphasis",
} as const;
const textColors = {
  critical: "attention",
  warning: "warning",
  info: "accent",
  unknown: "default",
} as const;

/** The webhook's request body: the card in a `message` envelope. */
export function teamsMessageOf(message: NotificationMessage): Element {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: teamsCardOf(message),
      },
    ],
  };
}

/**
 * The card. One too large loses the labels, then the text, then the format's facts, and
 * says it was shortened.
 */
export function teamsCardOf(message: NotificationMessage): Element {
  const attempts: NotificationMessage[] = [
    message,
    { ...message, labels: [] },
    { ...message, labels: [], text: null },
    { ...message, labels: [], text: null, facts: [] },
  ];
  for (const [index, attempt] of attempts.entries()) {
    const card = cardOf(attempt, index > 0);
    if (new TextEncoder().encode(JSON.stringify(card)).length <= maxCardBytes) {
      return card;
    }
  }
  return cardOf({ ...message, labels: [], text: null, facts: [], summary: null }, true);
}

function cardOf(message: NotificationMessage, shortened: boolean): Element {
  const actions: Element[] = message.links.map(({ title, url }) => ({
    type: "Action.OpenUrl",
    title,
    url,
  }));
  if (message.labels.length > 0) {
    actions.push({ type: "Action.ToggleVisibility", title: "Labels", targetElements: ["labels"] });
  }
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.3",
    msteams: { width: "Full" },
    body: [
      header(message),
      ...optional(message.summary, (summary) => plain(summary, { spacing: "Medium" })),
      ...optional(message.text, (text) => plain(text, {}, { isSubtle: true })),
      { type: "Container", spacing: "Medium", items: facts(message) },
      ...(message.labels.length === 0
        ? []
        : [
            {
              type: "Container",
              id: "labels",
              isVisible: false,
              separator: true,
              items: message.labels.map(({ name, value }) => row(name, plain(value))),
            },
          ]),
      ...(shortened
        ? [words("Shortened to fit Teams' size limit.", { isSubtle: true, size: "Small" })]
        : []),
    ],
    ...(actions.length === 0 ? {} : { actions }),
  };
}

function header(message: NotificationMessage): Element {
  const resolved = message.state === "resolved";
  return {
    type: "Container",
    style: resolved ? "good" : bandStyles[message.severity],
    bleed: true,
    items: [
      words(statusOf(message), {
        weight: "Bolder",
        size: "Small",
        color: resolved ? "good" : textColors[message.severity],
      }),
      plain(message.title, { spacing: "Small" }, { size: "Large", weight: "Bolder" }),
      ...(message.subject === ""
        ? []
        : [plain(message.subject, { spacing: "None" }, { isSubtle: true })]),
    ],
  };
}

function statusOf({ state, severity, startsAt, eventAt, endsAt }: NotificationMessage): string {
  switch (state) {
    case "firing":
      return `🔴 FIRING · ${severity}`;
    case "firing-again":
      return `🔴 FIRING AGAIN · ${severity}`;
    case "still-firing":
      return `🔁 STILL FIRING · ${severity} · for ${durationOf(startsAt, eventAt)}`;
    case "resolved":
      return `✅ RESOLVED · was ${severity} · after ${durationOf(startsAt, endsAt ?? eventAt)}`;
  }
}

function facts(message: NotificationMessage): Element[] {
  const rows = [row("Started", words(timeOf(message.startsAt)))];
  if (message.state === "resolved" && message.endsAt !== null) {
    rows.push(row("Ended", words(timeOf(message.endsAt))));
  }
  if (message.firedInDay >= 2) {
    rows.push(row("Fired", words(`${message.firedInDay}× in 24 h`)));
  }
  rows.push(row("Where", plain(message.where)));
  return [...rows, ...message.facts.map(({ name, value }) => row(name, plain(value)))];
}

/** A name and its value side by side; the name is the operator's or the server's. */
function row(name: string, value: Element): Element {
  return {
    type: "ColumnSet",
    spacing: "None",
    columns: [
      { type: "Column", width: "110px", items: [plain(name, {}, { weight: "Bolder" })] },
      { type: "Column", width: "stretch", items: [value] },
    ],
  };
}

/** Untrusted text, shown as it is. */
function plain(text: string, block: Element = {}, run: Element = {}): Element {
  return { type: "RichTextBlock", ...block, inlines: [{ type: "TextRun", text, ...run }] };
}

/** The server's own words; may use Teams' date functions. */
function words(text: string, block: Element = {}): Element {
  return { type: "TextBlock", text, wrap: true, ...block };
}

function optional<T>(value: T | null, element: (value: T) => Element): Element[] {
  return value === null ? [] : [element(value)];
}

/** Shown in each reader's own time zone and locale. */
function timeOf(time: Date): string {
  const iso = time.toISOString().replace(/\.\d{3}Z$/, "Z");
  return `{{DATE(${iso}, SHORT)}} {{TIME(${iso})}}`;
}

/** "42 min", "3 h 5 min", "2 d 4 h"; under a minute is "1 min". */
function durationOf(from: Date, to: Date): string {
  const minutes = Math.max(1, Math.round((to.getTime() - from.getTime()) / 60_000));
  const [days, hours, rest] = [
    Math.floor(minutes / 1440),
    Math.floor(minutes / 60) % 24,
    minutes % 60,
  ];
  if (days > 0) {
    return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  }
  if (hours > 0) {
    return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`;
  }
  return `${rest} min`;
}
