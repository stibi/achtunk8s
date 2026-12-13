import { describe, expect, it } from "vitest";
import type { NotificationRoute } from "../../src/domain/notification-route.ts";
import {
  type NotificationRouting,
  notificationConfigFrom,
} from "../../src/services/notification-config.ts";

const route = (destination: string): NotificationRoute => ({
  destination,
  format: "default",
  match: {},
  resolved: true,
  resent: false,
});

/** A file whose content the test sets; "missing" makes reading it fail. */
function fakeFile(initial: string) {
  let content: string | "missing" = initial;
  return {
    set: (text: string | "missing") => {
      content = text;
    },
    read: async (path: string) => {
      if (content === "missing") {
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      }
      return content;
    },
  };
}

// The real parser is tested in test/config; here a line is a route's destination, "bad" isn't.
function parse(text: string) {
  if (text.includes("bad")) {
    return { ok: false as const, error: "routes.0.destination: bad" };
  }
  const routes = text.split("\n").filter(Boolean).map(route);
  return { ok: true as const, value: { routes, formats: new Map() } };
}

const destinations = (config: { current: () => NotificationRouting }) =>
  config.current().routes.map(({ destination }) => destination);

describe("notificationConfigFrom (ADR 0031)", () => {
  it("keeps the routing it was given when there is no file", async () => {
    const fixed = { routes: [route("team")], formats: new Map() };
    const config = notificationConfigFrom(null, fixed, { parse });

    expect(await config.reload()).toBeNull();
    expect(config.current()).toBe(fixed);
  });

  it("applies the file, and a change to it, but not the same content twice", async () => {
    const file = fakeFile("a\nb");
    const config = notificationConfigFrom(
      "/etc/n.yaml",
      { routes: [], formats: new Map() },
      {
        parse,
        read: file.read,
      },
    );

    expect(await config.reload()).toEqual({
      status: "loaded",
      routes: 2,
      formats: 0,
      text: "a\nb",
    });
    expect(destinations(config)).toEqual(["a", "b"]);
    expect(await config.reload()).toBeNull();

    file.set("c");
    expect(await config.reload()).toEqual({ status: "loaded", routes: 1, formats: 0, text: "c" });
    expect(destinations(config)).toEqual(["c"]);
  });

  it("keeps a save while the file still holds what it replaced, for a while", async () => {
    const file = fakeFile("a");
    let clock = 0;
    const config = notificationConfigFrom(
      "/etc/n.yaml",
      { routes: [], formats: new Map() },
      { parse, read: file.read, now: () => clock },
    );
    await config.reload();

    config.apply("b", parse("b").value as NotificationRouting);

    // The kubelet hasn't brought the new file yet.
    expect(await config.reload()).toBeNull();
    expect(destinations(config)).toEqual(["b"]);
    expect(config.text()).toBe("b");
    // Then it does: no news either.
    file.set("b");
    expect(await config.reload()).toBeNull();
    // The old content coming back later is a change made outside.
    file.set("a");
    expect(await config.reload()).toMatchObject({ status: "loaded", text: "a" });

    // A file that never follows a save is read again after five minutes.
    config.apply("c", parse("c").value as NotificationRouting);
    expect(await config.reload()).toBeNull();
    clock += 5 * 60_000 + 1;
    expect(await config.reload()).toMatchObject({ status: "loaded", text: "a" });
  });

  it("keeps a save that fixed an invalid file, without the old error", async () => {
    const file = fakeFile("a");
    const config = notificationConfigFrom(
      "/etc/n.yaml",
      { routes: [], formats: new Map() },
      { parse, read: file.read },
    );
    await config.reload();
    file.set("bad");
    await config.reload();

    config.apply("b", parse("b").value as NotificationRouting);

    expect(await config.reload()).toBeNull();
    expect(config.status().error).toBeNull();
    expect(destinations(config)).toEqual(["b"]);
  });

  it("keeps the last good routing when the file turns invalid, and says so once", async () => {
    const file = fakeFile("a");
    const config = notificationConfigFrom(
      "/etc/n.yaml",
      { routes: [], formats: new Map() },
      {
        parse,
        read: file.read,
      },
    );
    await config.reload();

    file.set("bad");
    expect(await config.reload()).toEqual({
      status: "invalid",
      error: "routes.0.destination: bad",
      keeping: "last",
    });
    expect(await config.reload()).toBeNull();
    expect(destinations(config)).toEqual(["a"]);
  });

  it("sends nothing while the file is invalid from the start, instead of stopping", async () => {
    const file = fakeFile("bad");
    const fromEnv = { routes: [route("ignored")], formats: new Map() };
    const config = notificationConfigFrom("/etc/n.yaml", fromEnv, { parse, read: file.read });

    expect(await config.reload()).toMatchObject({ status: "invalid", keeping: "none" });
    expect(destinations(config)).toEqual([]);

    file.set("a");
    expect(await config.reload()).toMatchObject({ status: "loaded" });
    expect(destinations(config)).toEqual(["a"]);
  });

  it("reports a file it can't read once, and loads it again when it is back", async () => {
    const file = fakeFile("a");
    const config = notificationConfigFrom(
      "/etc/n.yaml",
      { routes: [], formats: new Map() },
      {
        parse,
        read: file.read,
      },
    );
    await config.reload();

    file.set("missing");
    expect(await config.reload()).toEqual({
      status: "invalid",
      error: "cannot read /etc/n.yaml: ENOENT",
      keeping: "last",
    });
    expect(await config.reload()).toBeNull();
    expect(destinations(config)).toEqual(["a"]);

    file.set("a");
    expect(await config.reload()).toMatchObject({ status: "loaded", routes: 1 });
  });

  it("tells where the routing comes from, and the file's current problem", async () => {
    const empty = { routes: [], formats: new Map() };
    expect(notificationConfigFrom(null, empty, { parse }).status()).toEqual({
      source: "none",
      error: null,
    });
    const fromEnv = { routes: [route("team")], formats: new Map() };
    expect(notificationConfigFrom(null, fromEnv, { parse }).status().source).toBe("env");

    const file = fakeFile("bad");
    const config = notificationConfigFrom("/etc/n.yaml", empty, { parse, read: file.read });
    await config.reload();
    expect(config.status()).toEqual({ source: "file", error: "routes.0.destination: bad" });
    file.set("a");
    await config.reload();
    expect(config.status()).toEqual({ source: "file", error: null });
  });
});
