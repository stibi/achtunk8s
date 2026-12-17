// The bindings tests get from `cloudflare:workers`: the Worker's own (vitest.config.ts).
declare namespace Cloudflare {
  interface Env extends WitnessEnv {}
}
type WitnessEnv = import("../src/env.ts").Env;
