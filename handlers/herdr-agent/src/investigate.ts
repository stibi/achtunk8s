import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Action,
  agentReport,
  type ClaimedHandover,
  type HandleContext,
  type HandoverResult,
} from "@achtung/handover-sdk";
import type { Config } from "./config.ts";
import { type Herdr, HerdrError } from "./herdr.ts";
import { type HandoverFiles, instructions } from "./instructions.ts";

/** How the investigation waits between looks at the agent; tests make it instant. */
export interface Pace {
  /** How long one `herdr agent wait` may take. */
  readonly waitMs: number;
  /** A pause after each look, so an agent that is settled already isn't asked in a loop. */
  readonly pauseMs: number;
  /** Looks at an agent that never began working before giving up on it. */
  readonly startLooks: number;
}

const defaultPace: Pace = { waitMs: 15_000, pauseMs: 2000, startLooks: 30 };

/** Findings longer than this aren't read: the server takes 64 KiB, and an agent can write anything. */
const maxFindingsBytes = 256 * 1024;

/**
 * The findings file as a result: its first line, as plain text, is the summary, and the
 * whole file the body, so nothing the agent wrote is lost to the summary's length.
 */
function resultFrom(findings: string): HandoverResult | null {
  const text = findings.trim();
  const first = text.split("\n").find((line) => line.trim() !== "");
  if (first === undefined) {
    return null;
  }
  const summary = first
    .replace(/^[#>*\-\s]+/, "")
    .replaceAll(/[*_`]/g, "")
    .trim();
  return { outcome: "succeeded", summary: summary || "The agent finished", body: text, links: [] };
}

/** What is in the findings file; nothing when it isn't there, or is too big to be findings. */
async function findingsIn(path: string): Promise<string> {
  const size = await stat(path).then(
    (file) => file.size,
    () => 0,
  );
  return size === 0 || size > maxFindingsBytes ? "" : readFile(path, "utf8");
}

/** One investigation: its agent in herdr, and the files the two sides exchange. */
interface Investigation {
  readonly agent: string;
  readonly workspace: string;
  readonly resultPath: string;
}

/**
 * What a settled agent wrote; null when it wrote nothing but may not have begun yet. Once
 * it `hadItsChance`, nothing written is a failure.
 */
async function written(
  { workspace, resultPath }: Investigation,
  hadItsChance: boolean,
): Promise<HandoverResult | null> {
  const result = resultFrom(await findingsIn(resultPath));
  if (result === null && hadItsChance) {
    throw new Error(
      `The agent stopped without writing its findings. Open herdr workspace ${workspace} to see why.`,
    );
  }
  return result;
}

/** When the work should stop: interrupts the agent, as Esc does, and throws why. */
async function stopIfAsked(herdr: Herdr, agent: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    await herdr.interrupt(agent).catch(() => {});
    throw signal.reason;
  }
}

/**
 * Follows the agent until it has written its findings. Says when the agent waits for a
 * person, which herdr shows; they answer it there, the reason an agent runs in herdr. Stops
 * the agent when the work should stop.
 */
async function findings(
  herdr: Herdr,
  investigation: Investigation,
  { progress, signal }: HandleContext,
  pace: Pace,
): Promise<HandoverResult> {
  const { agent, workspace } = investigation;
  let worked = false;
  let asking = false;
  for (let looks = 0; ; looks++) {
    await stopIfAsked(herdr, agent, signal);
    await herdr.wait(agent, pace.waitMs);
    const status = await herdr.status(agent);
    worked ||= status === "working";
    if (status === "blocked" && !asking) {
      await progress(`The agent is waiting for your input in herdr, workspace ${workspace}`);
    }
    asking = status === "blocked";
    if (status === "idle" || status === "done") {
      const result = await written(investigation, worked || looks >= pace.startLooks);
      if (result !== null) {
        return result;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pace.pauseMs));
  }
}

/** Starts the agent; when it asks something first, says so and waits for the answer. */
async function started(
  herdr: Herdr,
  config: Config,
  agent: string,
  pane: string,
  workspace: string,
  { progress, signal }: HandleContext,
  pace: Pace,
): Promise<void> {
  try {
    await herdr.startAgent(agent, config.agentKind, pane, config.agentArgs);
  } catch (error) {
    if (!(error instanceof HerdrError) || error.code !== "agent_not_ready") {
      throw error;
    }
    await progress(`The agent asks something before it starts: see herdr, workspace ${workspace}`);
    // Until it is ready for its prompt: not while it asks, nor while herdr can't tell yet.
    while (["blocked", "unknown"].includes(await herdr.status(agent))) {
      signal.throwIfAborted();
      await herdr.wait(agent, pace.waitMs);
      await new Promise((resolve) => setTimeout(resolve, pace.pauseMs));
    }
  }
}

/**
 * Writes what the agent reads, the alert and the note if there is one, into the handover's
 * own folder, and says where its findings go.
 */
async function prepared(workDir: string, handover: ClaimedHandover): Promise<HandoverFiles> {
  const folder = join(workDir, "handovers", String(handover.id));
  const files = {
    alert: join(folder, "alert.md"),
    result: join(folder, "result.md"),
    note: handover.note === null ? null : join(folder, "note.md"),
  };
  await mkdir(folder, { recursive: true });
  await writeFile(files.alert, agentReport(handover));
  // Files left by an earlier run of this id, e.g. on a fake server, aren't this one's.
  await rm(files.result, { force: true });
  await rm(join(folder, "note.md"), { force: true });
  if (files.note !== null && handover.note !== null) {
    await writeFile(files.note, `${handover.note}\n`);
  }
  return files;
}

/**
 * The workspace's name in herdr: the alert's title and where it fires, so a person finds
 * it among others, and the handover's number, which makes it unique. Only letters, digits
 * and plain punctuation of the title are kept: other systems wrote it, and it is an
 * argument to herdr.
 */
export function workspaceLabel({ id, occurrence }: ClaimedHandover): string {
  const plain = (text: string) =>
    text
      .replaceAll(/[^\p{L}\p{N} ._:/()-]+/gu, " ")
      .replaceAll(/\s+/g, " ")
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .trim();
  // Cut by character, not by UTF-16 unit: half a character isn't text the server takes.
  const cut = (text: string, length: number) => [...text].slice(0, length).join("").trim();
  const title = cut(plain(occurrence.title), 48);
  const instance = cut(plain(occurrence.instance), 20);
  const name = [title, instance === "" ? "" : `(${instance})`].filter((part) => part !== "");
  return name.length === 0 ? `achtung-${id}` : `${name.join(" ")} #${id}`;
}

/**
 * The action this handler offers: an agent in a herdr workspace of its own investigates the
 * alert and writes its findings to a file, which the handler posts. The agent gets the
 * alert as a file and fixed instructions; it never holds the handover's claim token and has
 * no reason to reach the Achtung server.
 */
export function investigateAction(
  config: Config,
  herdr: Herdr,
  extraInstructions: string,
  pace: Pace = defaultPace,
): Action {
  return {
    id: "investigate",
    title: config.title,
    description:
      `Starts a ${config.agentKind} agent in herdr that looks into the alert, read-only, and ` +
      "reports what it found. You can open its workspace and steer it. A note reaches the agent.",
    timeoutSeconds: config.timeoutSeconds,
    acceptsNote: true,
    handle: async (handover, context) => {
      // The id names a folder and an agent: a number, whatever a server claims to send.
      if (!Number.isSafeInteger(handover.id) || handover.id < 1) {
        throw new Error("The server sent a handover without a usable id");
      }
      const files = await prepared(config.workDir, handover);
      const agent = `inv-${handover.id}`;
      const label = workspaceLabel(handover);
      const { workspace, pane } = await herdr.createWorkspace(config.agentDir, label);
      let agentStarted = false;
      try {
        await started(herdr, config, agent, pane, label, context, pace);
        agentStarted = true;
        // Cancelled or out of time while it started: nothing is typed into it.
        context.signal.throwIfAborted();
        await herdr.prompt(agent, instructions(files, extraInstructions));
        await context.progress(`Agent ${agent} started in herdr, workspace ${label}`);
        const investigation = { agent, workspace: label, resultPath: files.result };
        return await findings(herdr, investigation, context, pace);
      } finally {
        // A workspace whose agent never started has nothing to read or go on in.
        if (!config.keepWorkspace || !agentStarted) {
          await herdr.closeWorkspace(workspace).catch(() => {});
        }
      }
    },
  };
}
