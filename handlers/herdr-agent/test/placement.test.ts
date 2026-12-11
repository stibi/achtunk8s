import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClaimedHandover } from "@achtung/handover-sdk";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { herdrCommand } from "../src/herdr.ts";
import { workspaceLabel } from "../src/investigate.ts";
import { investigated, type Script } from "./investigated.ts";

// Where an investigation runs and what the person who asked adds to it: the herdr session,
// the agent's directory, the workspace's name, and the note.

const findings = "The api container runs out of memory.\n";
const script = (): Script => ({
  statuses: ["working", "done"],
  writes: { at: "done", text: findings },
});

const env = { ACHTUNG_URL: "http://achtung.example", WORK_DIR: "/srv/achtung-agent" };

describe("where the agent runs", () => {
  it("starts the agent in AGENT_DIR and keeps the handover's files in WORK_DIR", async () => {
    const { workDir, calls, ended } = await investigated(script(), {
      AGENT_DIR: "/srv/repos/infrastructure/",
    });

    expect((await ended()).state).toBe("succeeded");
    expect(calls[0]).toBe('workspace "KubePodCrashLooping (lab) #1" in /srv/repos/infrastructure');
    const prompt = calls.find((call) => call.startsWith("prompt inv-1: ")) ?? "";
    expect(prompt).toContain(`Read ${workDir}/handovers/1/alert.md`);
    expect(prompt).toContain(`to ${workDir}/handovers/1/result.md`);
  });

  it("names the herdr session in every call when one is set, and none otherwise", async () => {
    const config = loadConfig({ ...env, AGENT_SESSION: "alert-investigation" });
    expect(config.session).toBe("alert-investigation");

    // `echo` stands in for herdr: it prints the arguments it was called with.
    const inSession = await herdrCommand("echo", config.session)(["workspace", "list"]);
    const picked = await herdrCommand("echo")(["workspace", "list"]);

    expect(inSession.trim()).toBe("--session alert-investigation workspace list");
    expect(picked.trim()).toBe("workspace list");
  });
});

describe("the workspace's name", () => {
  const handover = (title: string, instance = "lab", id = 7) =>
    ({ id, occurrence: { title, instance } }) as ClaimedHandover;

  it.each([
    ["KubePodCrashLooping", "KubePodCrashLooping (lab) #7"],
    // What an argument parser or a terminal could read as something else is dropped.
    ["--focus\u001b[31m `rm` $(x)\n\tDisk full", "focus 31m rm (x) Disk full (lab) #7"],
    ["Příliš žluťoučký kůň", "Příliš žluťoučký kůň (lab) #7"],
    ["x".repeat(80), `${"x".repeat(48)} (lab) #7`],
    // Cut between characters, never inside one that takes two UTF-16 units.
    [`${"x".repeat(47)}\u{1D400}\u{1D400}`, `${"x".repeat(47)}\u{1D400} (lab) #7`],
  ])("is the alert's title, where it fires and the handover's number: %j", (title, label) => {
    expect(workspaceLabel(handover(title))).toBe(label);
  });

  it("falls back to the handover's number when nothing of the alert can be shown", () => {
    expect(workspaceLabel(handover("\u0000--", "--"))).toBe("achtung-7");
    expect(workspaceLabel(handover("TargetDown", ""))).toBe("TargetDown #7");
  });
});

describe("a note with the handover", () => {
  it("offers to take one, writes it to a file and tells the agent to read it", async () => {
    const note = "The api was deployed an hour ago.\nStart with its rollout.";
    const { workDir, calls, ended } = await investigated(script(), {}, "", note);

    expect((await ended()).state).toBe("succeeded");
    expect(await readFile(join(workDir, "handovers/1/note.md"), "utf8")).toBe(`${note}\n`);
    const prompt = calls.find((call) => call.startsWith("prompt inv-1: ")) ?? "";
    expect(prompt).toContain(`Then read ${workDir}/handovers/1/note.md`);
    // Named, never typed in: the prompt stays one line of fixed text.
    expect(prompt).not.toContain("deployed an hour ago");
    expect(prompt).not.toContain("\n");
    // After the alert, before the rules it stays within.
    expect(prompt.indexOf("note.md")).toBeGreaterThan(prompt.indexOf("alert.md"));
    expect(prompt.indexOf("note.md")).toBeLessThan(prompt.indexOf("Investigate read-only"));
  });
});
