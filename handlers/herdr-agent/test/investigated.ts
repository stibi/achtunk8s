import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHandler } from "@achtung/handover-sdk";
import { startFakeServer } from "@achtung/handover-sdk/fake-server";
import { onTestFinished } from "vitest";
import { loadConfig } from "../src/config.ts";
import { type AgentStatus, type Herdr, HerdrError } from "../src/herdr.ts";
import { investigateAction } from "../src/investigate.ts";

// Shared by the handler's tests: the handler end to end against the SDK's fake Achtung server, with herdr played by a
// script: what the agent's status is at each look, and what it writes.

const pace = { waitMs: 1, pauseMs: 1, startLooks: 5 };

export interface Script {
  /** The agent's status at each look; the last one repeats. */
  statuses: AgentStatus[];
  /** What the agent writes to its result file, when its status first is this. */
  writes?: { at: AgentStatus; text: string };
  /** Whether starting the agent stops at a question first. */
  asksFirst?: boolean;
  /** Why starting the agent fails outright, e.g. its name is taken. */
  startFails?: string;
}

export async function investigated(
  script: Script,
  env: Record<string, string> = {},
  extra = "Use the lab context.",
  note?: string,
) {
  const workDir = await mkdtemp(join(tmpdir(), "achtung-herdr-"));
  // A short lease, so a cancel reaches the handler within a second, not half a minute.
  const achtung = await startFakeServer({ leaseSeconds: 2 });
  const config = loadConfig({ ACHTUNG_URL: achtung.url, WORK_DIR: workDir, ...env });
  const calls: string[] = [];
  let looks = 0;
  const herdr: Herdr = {
    createWorkspace: async (cwd, label) => {
      calls.push(`workspace "${label}" in ${cwd === workDir ? "WORK_DIR" : cwd}`);
      return { workspace: "w7", pane: "w7:p1" };
    },
    closeWorkspace: async (workspace) => {
      calls.push(`close ${workspace}`);
    },
    startAgent: async (name, kind, pane, args) => {
      calls.push(`start ${name} ${kind} ${pane} ${JSON.stringify(args)}`);
      if (script.startFails !== undefined) {
        throw new HerdrError("failed", script.startFails);
      }
      if (script.asksFirst) {
        throw new HerdrError("agent_not_ready", "blocked during startup");
      }
    },
    prompt: async (name, text) => {
      calls.push(`prompt ${name}: ${text}`);
    },
    status: async () => {
      const status = script.statuses[Math.min(looks, script.statuses.length - 1)] ?? "unknown";
      looks += 1;
      if (script.writes?.at === status) {
        await writeFile(join(workDir, "handovers/1/result.md"), script.writes.text);
      }
      return status;
    },
    wait: async () => {},
    interrupt: async (name) => {
      calls.push(`interrupt ${name}`);
    },
  };
  const stop = new AbortController();
  const done = runHandler({
    server: config.server,
    id: config.id,
    name: "herdr agent",
    version: "0.1.0",
    waitSeconds: 1,
    signal: stop.signal,
    onEvent: () => {},
    actions: [investigateAction(config, herdr, extra, pace)],
  });
  onTestFinished(async () => {
    stop.abort();
    await done;
    await achtung.close();
    await rm(workDir, { recursive: true });
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${achtung.url}${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    return {
      status: response.status,
      body: (await response.json()) as {
        id: number;
        state: string;
        summary: string | null;
        body: string | null;
        error: string | null;
        progress: { message: string }[];
      },
    };
  };
  const asked = { handler: "herdr-agent", action: "investigate", ...(note ? { note } : {}) };
  let created = await call("POST", "/api/occurrences/1/handovers", asked);
  for (let tries = 0; created.status !== 201 && tries < 100; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    created = await call("POST", "/api/occurrences/1/handovers", asked);
  }
  const read = async () => (await call("GET", "/api/handovers/1")).body;
  const ended = async () => {
    let handover = await read();
    for (let tries = 0; ["requested", "running"].includes(handover.state) && tries < 300; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      handover = await read();
    }
    return handover;
  };
  return { workDir, calls, read, ended, cancel: () => call("POST", "/api/handovers/1/cancel") };
}
