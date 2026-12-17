import { createScheduledController, runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import worker from "../src/index.ts";

/**
 * When every test starts. In the future of the real clock, so the runtime never runs an
 * alarm on its own: a test moves the clock and runs the alarm itself.
 */
export const start = Date.parse("2100-01-01T10:00:00Z");

/** Moves the clock to this many minutes after `start`. */
export function atMinute(minutes: number): void {
  vi.setSystemTime(start + minutes * 60_000);
}

/** ISO time of this many minutes after `start`. */
export function minute(minutes: number): string {
  return new Date(start + minutes * 60_000).toISOString();
}

/** Runs the check's alarm, as the platform does when its time comes. False without one. */
export function runAlarm(checkId: string): Promise<boolean> {
  return runDurableObjectAlarm(env.CHECK_OBJECTS.getByName(checkId));
}

/** Runs the cron trigger once. */
export async function runCron(bindings: Cloudflare.Env = env): Promise<void> {
  await worker.scheduled(createScheduledController(), bindings);
}
