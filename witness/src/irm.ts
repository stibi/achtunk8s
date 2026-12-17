import type { Notification } from "./check-state.ts";

const timeoutMs = 5000;

export type Delivery = { readonly ok: true } | { readonly ok: false; readonly error: string };

/**
 * Sends an alert or its resolve to a Grafana IRM webhook integration ("formatted webhook").
 * IRM groups alerts by `alert_uid` and resolves the group on `state: "ok"`:
 * https://grafana.com/docs/grafana-cloud/alerting-and-irm/irm/configure/integrations/webhooks/incoming-webhooks/oncall-webhooks/
 * A second channel, independent of IRM, would be sent from where this is called.
 */
export function sendAlert(webhookUrl: string, notification: Notification): Promise<Delivery> {
  return post(webhookUrl, {
    alert_uid: notification.alertId,
    title: notification.title,
    state: notification.state,
    message: notification.message,
  });
}

/** The witness's own heartbeat, to the heartbeat URL of an IRM integration. */
export function sendHeartbeat(heartbeatUrl: string): Promise<Delivery> {
  return post(heartbeatUrl, {});
}

// The URL holds the integration's token, so a failure names only a status or an error class.
async function post(url: string, body: unknown): Promise<Delivery> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return response.ok ? { ok: true } : { ok: false, error: `IRM answered ${response.status}` };
  } catch (error) {
    return {
      ok: false,
      error: `IRM unreachable (${error instanceof Error ? error.name : "error"})`,
    };
  }
}
