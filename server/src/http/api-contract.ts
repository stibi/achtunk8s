import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { ChannelAddress } from "../domain/channel.ts";
import type { Viewer } from "../domain/identity.ts";
import type { MetricPanelId } from "../domain/metrics.ts";
import type {
  AlertmanagerSilenceRequest,
  AlertmanagerSilenceResult,
} from "../services/alertmanager-silences.ts";
import type { AlertmanagerAlertList, Home } from "../services/home.ts";
import type {
  ChannelOccurrencePage,
  ChannelOverview,
  OccurrenceDetail,
  OccurrenceFilter,
  OccurrencePage,
} from "../services/inbox.ts";
import type { OccurrenceGraphResult } from "../services/metrics.ts";
import type { ReminderResult } from "../services/reminders.ts";
import type { SilenceResult } from "../services/silences.ts";

/** The inbox's use cases, as the client API needs them. */
export interface Inbox {
  // Reads are as `viewer` sees them: their reminders, and the occurrences their reminders
  // lifted (ADR 0028).
  listChannels(viewer: Viewer): Promise<ChannelOverview[]>;
  listChannelOccurrences(
    viewer: Viewer,
    channel: ChannelAddress,
    filter: OccurrenceFilter,
  ): Promise<ChannelOccurrencePage>;
  listOccurrences(viewer: Viewer, filter: OccurrenceFilter): Promise<OccurrencePage>;
  getOccurrence(viewer: Viewer, id: number): Promise<OccurrenceDetail | null>;
  /** A graph of what the occurrence's alert is about (ADR 0026). */
  getOccurrenceGraph(id: number, panel: MetricPanelId): Promise<OccurrenceGraphResult>;
  // Changes record who made them (`viewer`, ADR 0028).
  silenceOccurrence(viewer: Viewer, id: number, durationSeconds: number): Promise<SilenceResult>;
  unsilenceOccurrence(viewer: Viewer, id: number): Promise<SilenceResult>;
  /** Sets or replaces the occurrence's reminder (ADR 0025). */
  setOccurrenceReminder(viewer: Viewer, id: number, remindAt: Date): Promise<ReminderResult>;
  cancelOccurrenceReminder(viewer: Viewer, id: number): Promise<ReminderResult>;
  silenceAlertmanagerAlerts(
    viewer: Viewer,
    request: AlertmanagerSilenceRequest,
  ): Promise<AlertmanagerSilenceResult>;
  getHome(viewer: Viewer): Promise<Home>;
  /** The alerts behind an Alertmanager's tile; null when the instance has none. */
  listAlertmanagerAlerts(instance: string): Promise<AlertmanagerAlertList | null>;
  /** The alert names the Home views leave out, sorted (ADR 0011). */
  getIgnoredAlertNames(): Promise<string[]>;
  /** Replaces them with `names` and returns them as stored, sorted. */
  setIgnoredAlertNames(names: readonly string[]): Promise<string[]>;
}

/** The app with Zod schemas typing each route's request and reply. */
export type Api = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  ZodTypeProvider
>;
