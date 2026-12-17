import { loadConfig } from "./config.ts";
import type { Env } from "./env.ts";
import { listChecks, notFound, receiveBeat } from "./http.ts";
import { watchItself } from "./self-check.ts";

export { CheckObject } from "./check-object.ts";

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    const beat = /^\/beat\/([^/]+)$/.exec(pathname)?.[1];
    if (beat !== undefined && request.method === "POST") {
      return receiveBeat(request, env, loadConfig(env), beat);
    }
    if (pathname === "/checks" && request.method === "GET") {
      return listChecks(request, env, loadConfig(env));
    }
    return notFound();
  },

  async scheduled(_controller, env): Promise<void> {
    await watchItself(env);
  },
} satisfies ExportedHandler<Env>;
