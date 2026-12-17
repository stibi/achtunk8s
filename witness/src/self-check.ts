import { cannotDeliver } from "./check-state.ts";
import { canary, loadConfig } from "./config.ts";
import type { Env } from "./env.ts";
import { sendHeartbeat } from "./irm.ts";

/**
 * The cron's work, every minute: prove that the Durable Objects answer, make sure every
 * configured check is watched (also when its alarm didn't run), and only then send the
 * witness's own heartbeat to Grafana IRM. Anything that fails throws, and so does an
 * alert IRM hasn't accepted for minutes: the heartbeat stops, and IRM reports the witness.
 */
export async function watchItself(env: Env): Promise<void> {
  const config = loadConfig(env);
  const canaryObject = env.CHECK_OBJECTS.getByName(canary.id);
  const beaten = await canaryObject.beat(canary.id, null);
  const stored = await canaryObject.status();
  if (stored?.lastBeat?.receivedAt !== beaten.lastBeat?.receivedAt) {
    throw new Error("The canary check did not store its beat");
  }
  const watched = await Promise.all(
    config.checks.map((check) => env.CHECK_OBJECTS.getByName(check.id).arm(check.id)),
  );
  const stuck = [beaten, ...watched].filter((state) => cannotDeliver(state, Date.now()));
  if (stuck.length > 0) {
    const ids = stuck.map((state) => state.checkId).join(", ");
    throw new Error(`Grafana IRM does not accept the alerts of: ${ids}`);
  }
  const heartbeat = await sendHeartbeat(config.irmHeartbeatUrl);
  if (!heartbeat.ok) {
    throw new Error(`The witness's heartbeat was not delivered: ${heartbeat.error}`);
  }
}
