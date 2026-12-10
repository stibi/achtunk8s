import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { identityFor } from "../src/services/identity.ts";
import { createTestDatabase } from "./database.ts";

// The server's command line for sign-in (ADR 0028), run as an operator would.

const run = promisify(execFile);

async function admin(url: string, ...args: string[]) {
  try {
    const { stdout, stderr } = await run(process.execPath, ["src/admin.ts", ...args], {
      env: { DATABASE_URL: url },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
  }
}

describe("node src/admin.ts", () => {
  it("makes an invite code someone can enrol with, lists them, and revokes their device", async () => {
    const { db, url } = await createTestDatabase();
    const identity = identityFor(db);

    const invite = await admin(url, "invite");
    const code = invite.stdout.split("\n")[0] ?? "";
    const enrolled = await identity.enrol({ code, name: "Ada Example", deviceName: "Ada's Mac" });
    const list = await admin(url, "list");
    const deviceId = enrolled.kind === "enrolled" ? enrolled.signedIn.deviceId : 0;
    const revoke = await admin(url, "revoke", String(deviceId));

    expect(code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    expect(enrolled.kind).toBe("enrolled");
    expect(list.stdout).toContain("Ada Example");
    expect(list.stdout).toContain(`device ${deviceId}  Ada's Mac`);
    expect(revoke.stdout).toBe(`Device ${deviceId} is signed out.\n`);
    expect(await identity.isDeviceValid(deviceId)).toBe(false);
    // Each command starts Node.
  }, 30_000);

  it("explains itself when the command is unknown", async () => {
    const { url } = await createTestDatabase();

    const result = await admin(url, "make-me-admin");

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Usage: node src/admin.ts invite | list | revoke");
  });
});
