import { describe, expect, it } from "vitest";
import { getJson } from "../api.ts";
import { agent, claim, handOver, handoverApp, register } from "../handover.ts";

// A note with a handover (ADR 0022): what the person who asked wrote for the handler, for
// an action that takes one.

const noteTaking = { ...agent, actions: [{ ...agent.actions[0], acceptsNote: true }] };
const note = "The api was deployed an hour ago. Start with its rollout.";

describe("a handover's note", () => {
  it("is kept with the handover and handed to its handler with the claim", async () => {
    const { app, crashLoopId } = await handoverApp();
    await register(app, "herdr-agent", noteTaking);
    const offered = (await getJson(app, `/api/occurrences/${crashLoopId}`)).body.actions;
    expect(offered[0].acceptsNote).toBe(true);

    const created = await handOver(app, crashLoopId, "herdr-agent", "investigate", `  ${note}\n`);

    expect(created.statusCode).toBe(201);
    expect(created.json().note).toBe(note);
    expect((await getJson(app, "/api/handovers/1")).body.note).toBe(note);
    expect((await claim(app)).json().note).toBe(note);
  });

  it("is null for a handover without one, also for an action that takes notes", async () => {
    const { app, crashLoopId } = await handoverApp();
    await register(app, "herdr-agent", noteTaking);

    expect((await handOver(app, crashLoopId)).json().note).toBeNull();
    expect((await claim(app)).json().note).toBeNull();
  });

  it("is refused for an action that takes none, and nothing is handed over", async () => {
    const { app, crashLoopId } = await handoverApp();
    await register(app);

    const response = await handOver(app, crashLoopId, "herdr-agent", "investigate", note);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "This action takes no note" });
    expect((await getJson(app, "/api/handovers")).body.handovers).toEqual([]);
  });

  it("is dropped when a handover of that action is active already", async () => {
    const { app, crashLoopId } = await handoverApp();
    await register(app, "herdr-agent", noteTaking);
    await handOver(app, crashLoopId);

    const again = await handOver(app, crashLoopId, "herdr-agent", "investigate", note);

    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: 1, note: null });
  });

  it.each([
    ["empty", "   "],
    ["over 4000 characters", "a".repeat(4001)],
    ["with a NUL", "look\0here"],
  ])("is refused when %s", async (_, bad) => {
    const { app, crashLoopId } = await handoverApp();
    await register(app, "herdr-agent", noteTaking);

    const response = await handOver(app, crashLoopId, "herdr-agent", "investigate", bad);

    expect(response.statusCode).toBe(400);
  });

  it("takes exactly 4000 characters", async () => {
    const { app, crashLoopId } = await handoverApp();
    await register(app, "herdr-agent", noteTaking);

    const response = await handOver(
      app,
      crashLoopId,
      "herdr-agent",
      "investigate",
      "a".repeat(4000),
    );

    expect(response.statusCode).toBe(201);
  });
});
