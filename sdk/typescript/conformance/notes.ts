import { strict as assert } from "node:assert";
import type { Scenario } from "./clock.ts";
import { claim, detail, handOver, read, register, registration, type Target } from "./target.ts";

const noteTaking = {
  ...registration,
  actions: [{ id: "look", title: "Look at It", acceptsNote: true }],
};
const note = "The api was deployed an hour ago. Start with its rollout.";

const registered = async (target: Target, body: unknown = noteTaking) =>
  assert.equal((await register(target, body)).status, 200);

/** A note with a handover: what the person who asked wrote for the handler. */
export const noteScenarios: readonly Scenario[] = [
  {
    name: "a note is kept with the handover and handed over with the claim, trimmed",
    run: async (target) => {
      await registered(target);
      assert.equal((await detail(target)).body.actions[0]?.acceptsNote, true);

      const created = await handOver(target, "look", `  ${note}\n`);

      assert.equal(created.status, 201);
      assert.equal(created.body.note, note);
      assert.equal((await read(target, created.body.id)).body.note, note);
      assert.equal((await claim(target)).body.note, note);
    },
  },
  {
    name: "a handover without a note has none",
    run: async (target) => {
      await registered(target);

      assert.equal((await handOver(target)).body.note, null);
      assert.equal((await claim(target)).body.note, null);
    },
  },
  {
    name: "a note for an action that takes none is refused",
    run: async (target) => {
      await registered(target, registration);

      assert.equal((await handOver(target, "look", note)).status, 409);
      assert.equal((await claim(target)).status, 204);
    },
  },
  {
    name: "a note that is empty or over 4000 characters is refused",
    run: async (target) => {
      await registered(target);

      assert.equal((await handOver(target, "look", "  ")).status, 400);
      assert.equal((await handOver(target, "look", "a".repeat(4001))).status, 400);
      assert.equal((await handOver(target, "look", "a".repeat(4000))).status, 201);
    },
  },
  {
    name: "a note sent while a handover of the action is active is dropped",
    run: async (target) => {
      await registered(target);
      await handOver(target);

      const again = await handOver(target, "look", note);

      assert.equal(again.status, 200);
      assert.equal(again.body.note, null);
    },
  },
];
