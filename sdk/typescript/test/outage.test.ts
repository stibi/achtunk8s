import { spawn } from "node:child_process";
import { expect, test } from "vitest";

// A process of its own: inside the test runner something else always keeps Node alive, so
// only a real process shows whether the loop survives a server that is away.
const script = `
  import { runHandler } from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
  await runHandler({
    server: "http://127.0.0.1:9",
    id: "outage",
    token: "t",
    name: "Outage",
    version: "0",
    actions: [],
    onEvent: (event) => process.stdout.write(event.kind + "\\n"),
  });
`;

test("a handler keeps trying while the server is away, instead of exiting", async () => {
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script]);
  let errors = 0;
  const outcome = await new Promise<string>((resolve) => {
    child.on("exit", (code) => resolve(`exited with ${code}`));
    child.stdout.on("data", (chunk: Buffer) => {
      errors += chunk.toString().split("error").length - 1;
      // The second error comes after the first pause: the process outlived it.
      if (errors >= 2) {
        resolve("still trying");
      }
    });
  });
  child.kill();

  expect(outcome).toBe("still trying");
}, 15_000);
