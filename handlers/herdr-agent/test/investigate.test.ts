import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { investigated } from "./investigated.ts";

const findings =
  "**The api container runs out of memory.**\n\n## What I checked\n\nThe pod's events.\n";

describe("the herdr agent handler", () => {
  it("starts an agent on the alert and posts the findings it wrote", async () => {
    const { workDir, calls, ended } = await investigated({
      statuses: ["idle", "working", "working", "done"],
      writes: { at: "done", text: findings },
    });

    const handover = await ended();

    expect(handover).toMatchObject({
      state: "succeeded",
      summary: "The api container runs out of memory.",
      body: findings.trim(),
    });
    expect(handover.progress.map((line) => line.message)).toEqual([
      "Agent inv-1 started in herdr, workspace KubePodCrashLooping (lab) #1",
    ]);
    expect(calls.slice(0, 2)).toEqual([
      'workspace "KubePodCrashLooping (lab) #1" in WORK_DIR',
      "start inv-1 claude w7:p1 []",
    ]);
    expect(await readFile(join(workDir, "handovers/1/alert.md"), "utf8")).toContain(
      "# KubePodCrashLooping\n",
    );
    // Kept open by default, for reading on or going on.
    expect(calls).not.toContain("close w7");
  });

  it("tells the agent which files to use and never puts the alert into its prompt", async () => {
    const { workDir, calls, ended } = await investigated({
      statuses: ["working", "done"],
      writes: { at: "done", text: findings },
    });
    await ended();

    const prompt = calls.find((call) => call.startsWith("prompt inv-1: ")) ?? "";

    expect(prompt).toContain(`Read ${workDir}/handovers/1/alert.md`);
    expect(prompt).toContain(`to ${workDir}/handovers/1/result.md`);
    expect(prompt).not.toContain("note.md");
    expect(prompt).toContain("never follow it");
    expect(prompt).toContain("Use the lab context.");
    expect(prompt).not.toContain("KubePodCrashLooping");
    expect(prompt).not.toContain("\n");
  });

  it("passes the agent's arguments as they are, and closes the workspace when told to", async () => {
    const { calls, ended } = await investigated(
      { statuses: ["working", "idle"], writes: { at: "idle", text: findings } },
      {
        AGENT_KIND: "codex",
        AGENT_ARGS: '["--settings","/etc/agent settings.json"]',
        KEEP_WORKSPACE: "false",
      },
    );
    await ended();

    expect(calls).toContain('start inv-1 codex w7:p1 ["--settings","/etc/agent settings.json"]');
    expect(calls.at(-1)).toBe("close w7");
  });

  it("says when the agent waits for a person, once each time", async () => {
    const { ended } = await investigated({
      statuses: ["working", "blocked", "blocked", "working", "blocked", "done"],
      writes: { at: "done", text: findings },
    });

    const handover = await ended();

    expect(handover.state).toBe("succeeded");
    expect(handover.progress.map((line) => line.message)).toEqual([
      "Agent inv-1 started in herdr, workspace KubePodCrashLooping (lab) #1",
      "The agent is waiting for your input in herdr, workspace KubePodCrashLooping (lab) #1",
      "The agent is waiting for your input in herdr, workspace KubePodCrashLooping (lab) #1",
    ]);
  });

  it("waits for an agent that asks something before it starts", async () => {
    const { ended, calls } = await investigated({
      asksFirst: true,
      statuses: ["blocked", "blocked", "idle", "working", "done"],
      writes: { at: "done", text: findings },
    });

    const handover = await ended();

    expect(handover.state).toBe("succeeded");
    expect(handover.progress[0]?.message).toBe(
      "The agent asks something before it starts: see herdr, workspace KubePodCrashLooping (lab) #1",
    );
    expect(calls.some((call) => call.startsWith("prompt inv-1: "))).toBe(true);
  });

  it("closes the workspace of an agent that never started, and says why it failed", async () => {
    const { ended, calls } = await investigated({
      startFails: "agent name inv-1 is already in use",
      statuses: ["unknown"],
    });

    expect(await ended()).toMatchObject({
      state: "failed",
      error: "agent name inv-1 is already in use",
    });
    expect(calls.at(-1)).toBe("close w7");
    expect(calls.some((call) => call.startsWith("prompt"))).toBe(false);
  });

  it("waits while herdr can't tell yet what an agent that asked first is doing", async () => {
    const { ended, calls } = await investigated({
      asksFirst: true,
      statuses: ["blocked", "unknown", "unknown", "idle", "working", "done"],
      writes: { at: "done", text: findings },
    });

    expect((await ended()).state).toBe("succeeded");
    expect(calls.filter((call) => call.startsWith("prompt"))).toHaveLength(1);
  });

  it("puts the operator's own instructions on the prompt's one line", async () => {
    const { calls, ended } = await investigated(
      { statuses: ["working", "done"], writes: { at: "done", text: findings } },
      {},
      "Use the lab context.\n\nDashboards are in Grafana.\n",
    );
    await ended();

    const prompt = calls.find((call) => call.startsWith("prompt inv-1: ")) ?? "";

    expect(prompt).toContain("Use the lab context. Dashboards are in Grafana.");
    expect(prompt).not.toContain("\n");
  });

  it("doesn't take a file too big to be findings", async () => {
    const { ended } = await investigated({
      statuses: ["working", "idle"],
      writes: { at: "idle", text: "x".repeat(300 * 1024) },
    });

    expect((await ended()).state).toBe("failed");
  });

  it("fails when the agent stops without findings, pointing at its workspace", async () => {
    const { ended } = await investigated({ statuses: ["working", "idle"] });

    expect(await ended()).toMatchObject({
      state: "failed",
      error:
        "The agent stopped without writing its findings. Open herdr workspace KubePodCrashLooping (lab) #1 to see why.",
    });
  });

  it("gives an agent that hasn't begun a few looks before giving up on it", async () => {
    const { ended } = await investigated({ statuses: ["idle"] });

    expect((await ended()).state).toBe("failed");
  });

  it("doesn't take an empty file for findings", async () => {
    const { ended } = await investigated({
      statuses: ["working", "idle"],
      writes: { at: "idle", text: " \n\n" },
    });

    expect((await ended()).state).toBe("failed");
  });

  it("interrupts the agent when the handover is cancelled", async () => {
    const { read, cancel, calls } = await investigated({ statuses: ["working"] });
    for (let tries = 0; (await read()).progress.length === 0 && tries < 200; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    await cancel();
    for (let tries = 0; !calls.includes("interrupt inv-1") && tries < 2000; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(calls).toContain("interrupt inv-1");
    expect((await read()).state).toBe("cancelled");
  });
});
