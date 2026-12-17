import { reset } from "cloudflare:test";
import { afterEach, beforeEach, vi } from "vitest";
import { start } from "./clock.ts";

// Every test starts at `start` with empty Durable Objects, and moves the clock itself.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await reset();
});
