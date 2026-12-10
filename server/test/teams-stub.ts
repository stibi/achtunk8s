import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { onTestFinished } from "vitest";

/** How the stub answers a post. */
type StubAnswer =
  /** What a Workflows webhook answers once the flow accepted the request. */
  | { readonly kind: "accepted" }
  | { readonly kind: "status"; readonly status: number; readonly headers?: Record<string, string> }
  /** The old connectors' throttle: a 200 whose body says 429. */
  | { readonly kind: "throttled-in-body" }
  /** Never answers, until the test ends. */
  | { readonly kind: "hang" };

/**
 * A stand-in for a Teams Workflows webhook, so tests never reach Teams. It records each
 * post's body and answers with the next queued answer, then with 202.
 */
export interface TeamsStub {
  /** The webhook URL, with a made-up path like a real one's. */
  readonly url: string;
  readonly posts: unknown[];
  answer(...answers: StubAnswer[]): void;
}

const path = "/powerautomate/automations/direct/workflows/0123abcd/triggers/manual/paths/invoke";

export async function startTeamsStub(): Promise<TeamsStub> {
  const posts: unknown[] = [];
  const queued: StubAnswer[] = [];
  const server = createServer((request, response) => {
    // The port may be reused by another test file's stub: only our path is ours.
    if (request.method !== "POST" || !request.url?.startsWith(path)) {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      posts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      const answer = queued.shift() ?? { kind: "accepted" };
      switch (answer.kind) {
        case "accepted":
          response.writeHead(202).end();
          break;
        case "status":
          response.writeHead(answer.status, answer.headers).end("error");
          break;
        case "throttled-in-body":
          response
            .writeHead(200)
            .end(
              "Webhook message delivery failed with error: Microsoft Teams endpoint returned HTTP error 429",
            );
          break;
        case "hang":
          break;
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}${path}?sig=not-a-real-signature`,
    posts,
    answer: (...answers) => {
      queued.push(...answers);
    },
  };
}
