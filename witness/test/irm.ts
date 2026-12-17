import { env } from "cloudflare:workers";
import { vi } from "vitest";

/** What the witness posted to the IRM webhook integration. */
export interface PostedAlert {
  readonly alert_uid: string;
  readonly title: string;
  readonly state: "alerting" | "ok";
  readonly message: string;
}

/** A stand-in for Grafana IRM: it replaces fetch, so no test reaches a real endpoint. */
export interface IrmFake {
  /** The alerts and resolves IRM accepted, in order. */
  readonly alerts: PostedAlert[];
  /** How many of the witness's own heartbeats IRM accepted. */
  heartbeats: number;
  /** Answer everything with this status until told otherwise; 200 accepts again. */
  status: number;
  /** The same, for the webhook integration only: the heartbeat is still accepted. */
  webhookStatus: number;
  /** While set, IRM answers nothing until it settles. */
  busy: Promise<void> | null;
}

export function fakeIrm(): IrmFake {
  const irm: IrmFake = { alerts: [], heartbeats: 0, status: 200, webhookStatus: 200, busy: null };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    await irm.busy;
    const status =
      request.url === env.IRM_WEBHOOK_URL && irm.status === 200 ? irm.webhookStatus : irm.status;
    if (status !== 200) {
      return new Response("IRM is having a bad day", { status });
    }
    if (request.url === env.IRM_WEBHOOK_URL) {
      irm.alerts.push(await request.json<PostedAlert>());
    } else if (request.url === env.IRM_HEARTBEAT_URL) {
      irm.heartbeats += 1;
    } else {
      throw new Error(`Unexpected request to ${request.url}`);
    }
    return new Response("ok");
  });
  return irm;
}
