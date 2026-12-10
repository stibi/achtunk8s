import type { Database } from "../db/client.ts";
import { listEvents } from "../db/events.ts";
import {
  findChannelId,
  findInstancesWithChannel,
  findOccurrence,
  listOccurrences,
  listOtherOccurrences,
} from "../db/queries.ts";
import { listChannelOverviews } from "../db/viewer.ts";
import type { AlertState } from "../domain/alert.ts";
import { type ChannelAddress, resolveChannel } from "../domain/channel.ts";
import type { Viewer } from "../domain/identity.ts";
import type { MetricPanelId } from "../domain/metrics.ts";
import type { OccurrenceEvent } from "../domain/occurrence.ts";
import type { OccurrenceSearch } from "../domain/search.ts";
import type { SilencedOccurrence } from "../domain/silence.ts";
import type { Metrics } from "./metrics.ts";
import type { Silences } from "./silences.ts";

/** A place in a channel's list, newest change first. The next page starts after it. */
export interface ListPosition {
  readonly lastEventAt: Date;
  readonly id: number;
}

export interface OccurrenceFilter {
  readonly status: AlertState["status"] | null;
  readonly after: ListPosition | null;
  readonly limit: number;
  /** What the list is narrowed to (ADR 0017); empty parts match everything. */
  readonly search: OccurrenceSearch;
}

export interface ChannelOverview {
  readonly instance: string;
  readonly slug: string;
  /** Occurrences in this channel that are firing now. */
  readonly firing: number;
  /** Latest event in the channel; null for a channel without occurrences. */
  readonly lastEventAt: Date | null;
}

export interface OccurrencePage {
  readonly occurrences: readonly SilencedOccurrence[];
  /** Where the next page starts; null when this is the last page. */
  readonly next: ListPosition | null;
}

export type ChannelOccurrencePage =
  | ({ readonly found: true } & OccurrencePage)
  | { readonly found: false };

export interface OccurrenceDetail {
  readonly occurrence: SilencedOccurrence;
  /** Oldest first. */
  readonly events: readonly OccurrenceEvent[];
  /** Earlier and later occurrences of the same alert, newest first. */
  readonly otherOccurrences: readonly SilencedOccurrence[];
  /** The graphs the occurrence has, from its instance's metrics backend (ADR 0026). */
  readonly metricPanels: readonly MetricPanelId[];
}

const otherOccurrencesShown = 20;

// Reads are as the viewer sees them: their reminders, and the occurrences their reminders
// lifted (ADR 0028).

export function listChannels(db: Database, viewer: Viewer): Promise<ChannelOverview[]> {
  return listChannelOverviews(db, viewerIdOf(viewer));
}

const viewerIdOf = (viewer: Viewer) => viewer?.actor.id ?? null;

export async function listChannelOccurrences(
  db: Database,
  silences: Silences,
  viewer: Viewer,
  address: ChannelAddress,
  filter: OccurrenceFilter,
): Promise<ChannelOccurrencePage> {
  const instances =
    address.instance === null ? await findInstancesWithChannel(db, address.slug) : [];
  const channelId = await findChannelId(db, resolveChannel(address, instances));
  if (channelId === null) {
    return { found: false };
  }
  return { found: true, ...(await pageOf(db, silences, viewer, channelId, filter)) };
}

/** Every channel's occurrences in one list, in the same order as a channel's. */
export function listAllOccurrences(
  db: Database,
  silences: Silences,
  viewer: Viewer,
  filter: OccurrenceFilter,
): Promise<OccurrencePage> {
  return pageOf(db, silences, viewer, null, filter);
}

async function pageOf(
  db: Database,
  silences: Silences,
  viewer: Viewer,
  channelId: number | null,
  filter: OccurrenceFilter,
): Promise<OccurrencePage> {
  // One extra row tells whether another page follows, without a count query.
  const rows = await listOccurrences(
    db,
    channelId,
    { ...filter, limit: filter.limit + 1 },
    viewerIdOf(viewer),
  );
  const page = rows.slice(0, filter.limit);
  const last = page.at(-1);
  const next =
    rows.length > filter.limit && last !== undefined
      ? { lastEventAt: last.lastEventAt, id: last.id }
      : null;
  return { occurrences: await silences.annotate(page), next };
}

export async function getOccurrence(
  db: Database,
  silences: Silences,
  metrics: Pick<Metrics, "panelsOf">,
  viewer: Viewer,
  id: number,
): Promise<OccurrenceDetail | null> {
  const occurrence = await findOccurrence(db, id, viewerIdOf(viewer));
  if (occurrence === null) {
    return null;
  }
  const [events, otherOccurrences] = await Promise.all([
    listEvents(db, id),
    listOtherOccurrences(db, occurrence, otherOccurrencesShown, viewerIdOf(viewer)),
  ]);
  const [shown, ...others] = await silences.annotate([occurrence, ...otherOccurrences]);
  return shown === undefined
    ? null
    : {
        occurrence: shown,
        events,
        otherOccurrences: others,
        metricPanels: metrics.panelsOf(occurrence),
      };
}
