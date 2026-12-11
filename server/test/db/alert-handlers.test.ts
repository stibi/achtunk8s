import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listHandlers } from "../../src/db/alert-handlers.ts";
import { createTestDatabase } from "../database.ts";

describe("a stored handler", () => {
  it("takes no notes when it registered before actions could say so", async () => {
    const { db } = await createTestDatabase();
    const action = {
      id: "investigate",
      title: "Investigate with Agent",
      description: "",
      timeoutSeconds: 600,
      appliesTo: { instances: [], severities: [], labels: {} },
    };
    await db.execute(
      sql`insert into alert_handlers (id, name, version, actions, registered_at, last_seen_at)
          values ('herdr-agent', 'herdr agent', '0.1.0', ${JSON.stringify([action])}::jsonb, now(), now())`,
    );

    const [handler] = await listHandlers(db);

    expect(handler?.actions).toEqual([{ ...action, acceptsNote: false }]);
  });
});
