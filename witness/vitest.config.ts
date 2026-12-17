import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import checks from "./checks.example.json" with { type: "json" };

// Tests run inside workerd, with the Durable Object and its alarms. The secrets are
// made up; the IRM URLs are never reached, because tests replace fetch (test/irm.ts).
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          CHECKS: JSON.stringify(checks),
          SENDER_SECRETS: JSON.stringify({
            inbox: [
              "current-secret-of-the-inbox-sender-0001",
              "previous-secret-of-the-inbox-sender-01",
            ],
            "prod-eu": ["current-secret-of-the-prod-eu-sender-01"],
          }),
          READ_TOKEN: "made-up-read-token-of-the-witness-tests",
          IRM_WEBHOOK_URL: "https://irm.example.com/integrations/v1/formatted_webhook/made-up/",
          IRM_HEARTBEAT_URL:
            "https://irm.example.com/integrations/v1/formatted_webhook/made-up/heartbeat/",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/setup.ts"],
  },
});
