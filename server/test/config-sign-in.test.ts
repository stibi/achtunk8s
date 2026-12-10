import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

describe("loadConfig AUTH_REQUIRED", () => {
  const databaseUrl = "postgres://achtung:secret@db.example.com:5432/achtung";

  it("makes sign-in optional only when told to (ADR 0028)", () => {
    expect(loadConfig({ DATABASE_URL: databaseUrl, AUTH_REQUIRED: "false" }).authRequired).toBe(
      false,
    );
    expect(loadConfig({ DATABASE_URL: databaseUrl, AUTH_REQUIRED: "true" }).authRequired).toBe(
      true,
    );
    expect(() => loadConfig({ DATABASE_URL: databaseUrl, AUTH_REQUIRED: "maybe" })).toThrow(
      /AUTH_REQUIRED/,
    );
  });
});
