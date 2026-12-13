import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { ChannelAddress } from "../domain/channel.ts";
import type { Handover, HandoverResult } from "../domain/handover.ts";
import type { Viewer } from "../domain/identity.ts";
import type { MetricPanelId } from "../domain/metrics.ts";
import type { Occurrence } from "../domain/occurrence.ts";
import type {
  AlertmanagerSilenceRequest,
  AlertmanagerSilenceResult,
} from "../services/alertmanager-silences.ts";
import type {
  Claimant,
  ClaimResult,
  HandlerRegistration,
  ProgressResult,
  RegisterHandlerResult,
  ResultResult,
} from "../services/handover-claims.ts";
import type {
  ActionOffer,
  CancelHandoverResult,
  CreateHandoverResult,
  HandoverFilter,
  HandoverPage,
  HandoverRequest,
} from "../services/handovers.ts";
import type { AlertmanagerAlertList, Home } from "../services/home.ts";
import type {
  ChannelOccurrencePage,
  ChannelOverview,
  OccurrenceDetail,
  OccurrenceFilter,
  OccurrencePage,
} from "../services/inbox.ts";
import type { OccurrenceGraphResult } from "../services/metrics.ts";
import type { NotificationEditing } from "../services/notification-editing.ts";
import type { NotificationServices } from "../services/notifications.ts";
import type { ReminderResult } from "../services/reminders.ts";
import type { SilenceResult } from "../services/silences.ts";

/** Handing alerts over to plugins (ADR 0022): what clients and handlers do. */
export interface Handovers {
  /** The actions offered for an occurrence and its handovers, newest first. */
  of(occurrence: Occurrence): Promise<{
    readonly actions: readonly ActionOffer[];
    readonly handovers: readonly Handover[];
  }>;
  create(
    viewer: Viewer,
    occurrenceId: number,
    request: HandoverRequest,
  ): Promise<CreateHandoverResult>;
  cancel(viewer: Viewer, id: number): Promise<CancelHandoverResult>;
  get(id: number): Promise<Handover | null>;
  list(filter: HandoverFilter): Promise<HandoverPage>;
  register(handler: string, registration: HandlerRegistration): Promise<RegisterHandlerResult>;
  remove(handler: string): Promise<void>;
  /** The handler's oldest waiting handover, now its to run; `none` when nothing waits. */
  claim(handler: string): Promise<ClaimResult>;
  progress(id: number, claimant: Claimant, message: string | null): Promise<ProgressResult>;
  answer(id: number, claimant: Claimant, result: HandoverResult): Promise<ResultResult>;
}

/** The inbox's use cases, as the client API needs them. */
export interface Inbox {
  readonly handovers: Handovers;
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
  /** The chat notification routing, its destinations' health and its recent activity (ADR 0031). */
  readonly notifications: NotificationServices;
  /** Saving the routing and its history (ADR 0031). */
  readonly notificationEditing: NotificationEditing;
}

/** The app with Zod schemas typing each route's request and reply. */
export type Api = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  ZodTypeProvider
>;
