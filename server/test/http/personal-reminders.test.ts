import type { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { crashLoop, deliver, getJson, targetDown } from "../api.ts";
import { appWithDatabase } from "../app.ts";
import { signIn, type TestDevice } from "../sign-in.ts";

// Reminders are personal (ADR 0028): each belongs to whoever set it, and coming due
// resurfaces the occurrence for them only. Reminders set anonymously, or before people
// existed, stay everyone's (ADR 0025).

function clock(start: string) {
  let current = new Date(start);
  return {
    now: () => current,
    set: (at: string) => {
      current = new Date(at);
    },
  };
}

async function twoPeople() {
  const time = clock("2026-10-13T09:00:00Z");
  const { app, services, identity, remindDue } = await appWithDatabase({ now: time.now });
  await deliver(services, [crashLoop], "2026-10-13T08:30:00Z", "ops", "lab");
  await deliver(services, [targetDown], "2026-10-13T08:40:00Z", "ops", "lab");
  const ada = await signIn(app, identity, "Ada Example");
  const grace = await signIn(app, identity, "Grace Example");
  const { body } = await getJson(app, "/api/occurrences");
  const idOf = (title: string): number =>
    body.occurrences.find((occurrence: { title: string }) => occurrence.title === title).id;
  return {
    app,
    time,
    remindDue,
    ada,
    grace,
    crashLoopId: idOf("KubePodCrashLooping"),
    targetDownId: idOf("TargetDown"),
  };
}

const remind = (app: FastifyInstance, id: number, at: string, who?: TestDevice) =>
  app.inject({
    method: "PUT",
    url: `/api/occurrences/${id}/reminder`,
    body: { remindAt: at },
    ...(who === undefined ? {} : { headers: who.headers }),
  });

async function list(app: FastifyInstance, who?: TestDevice, query = "") {
  const response = await app.inject({
    method: "GET",
    url: `/api/occurrences${query}`,
    ...(who === undefined ? {} : { headers: who.headers }),
  });
  return response.json() as {
    occurrences: {
      id: number;
      title: string;
      lastEventAt: string;
      lastEventKind: string;
      remindAt: string | null;
    }[];
    nextCursor: string | null;
  };
}

describe("personal reminders", () => {
  it("shows a reminder to the person who set it only", async () => {
    const { app, ada, grace, crashLoopId } = await twoPeople();

    await remind(app, crashLoopId, "2026-10-14T08:00:00Z", ada);

    const remindAt = async (who?: TestDevice) =>
      (await list(app, who)).occurrences.find((o) => o.id === crashLoopId)?.remindAt;
    expect(await remindAt(ada)).toBe("2026-10-14T08:00:00.000Z");
    expect(await remindAt(grace)).toBeNull();
    expect(await remindAt()).toBeNull();
  });

  it("resurfaces the occurrence for its owner only when it comes due", async () => {
    const { app, time, remindDue, ada, grace, crashLoopId } = await twoPeople();
    await remind(app, crashLoopId, "2026-10-13T10:00:00Z", ada);

    time.set("2026-10-13T10:00:05Z");
    await remindDue();

    const [adasFirst] = (await list(app, ada)).occurrences;
    expect(adasFirst).toMatchObject({
      id: crashLoopId,
      lastEventKind: "reminded",
      lastEventAt: "2026-10-13T10:00:05.000Z",
      remindAt: null,
    });
    const gracesView = (await list(app, grace)).occurrences.map((o) => [o.title, o.lastEventKind]);
    expect(gracesView).toEqual([
      ["TargetDown", "fired"],
      ["KubePodCrashLooping", "fired"],
    ]);
  });

  it("pages the owner's list in their order, each occurrence once", async () => {
    const { app, time, remindDue, ada, crashLoopId } = await twoPeople();
    await remind(app, crashLoopId, "2026-10-13T10:00:00Z", ada);
    time.set("2026-10-13T10:00:05Z");
    await remindDue();

    const first = await list(app, ada, "?limit=1");
    const second = await list(app, ada, `?limit=1&cursor=${first.nextCursor}`);

    expect(first.occurrences.map((o) => o.title)).toEqual(["KubePodCrashLooping"]);
    expect(second.occurrences.map((o) => o.title)).toEqual(["TargetDown"]);
    expect(second.nextCursor).toBeNull();
  });

  it("lifts the channel's latest event for the owner only", async () => {
    const { app, time, remindDue, ada, grace, crashLoopId } = await twoPeople();
    await remind(app, crashLoopId, "2026-10-13T10:00:00Z", ada);
    time.set("2026-10-13T10:00:05Z");
    await remindDue();

    const lastEventAt = async (who: TestDevice) =>
      (await app.inject({ method: "GET", url: "/api/channels", headers: who.headers })).json()
        .channels[0].lastEventAt;
    expect(await lastEventAt(ada)).toBe("2026-10-13T10:00:05.000Z");
    expect(await lastEventAt(grace)).toBe("2026-10-13T08:40:00.000Z");
  });

  it("shows the owner the lifted occurrence in its detail too", async () => {
    const { app, time, remindDue, ada, crashLoopId } = await twoPeople();
    await remind(app, crashLoopId, "2026-10-13T10:00:00Z", ada);
    time.set("2026-10-13T10:00:05Z");
    await remindDue();

    const detail = await app.inject({
      method: "GET",
      url: `/api/occurrences/${crashLoopId}`,
      headers: ada.headers,
    });

    expect(detail.json().occurrence).toMatchObject({ lastEventKind: "reminded" });
    expect(detail.json().events.at(-1)).toMatchObject({
      kind: "reminded",
      actor: { id: ada.actorId, name: "Ada Example" },
    });
  });

  it("keeps each person's reminder apart on one occurrence", async () => {
    const { app, ada, grace, crashLoopId } = await twoPeople();
    await remind(app, crashLoopId, "2026-10-14T08:00:00Z", ada);
    await remind(app, crashLoopId, "2026-10-15T08:00:00Z", grace);

    await app.inject({
      method: "DELETE",
      url: `/api/occurrences/${crashLoopId}/reminder`,
      headers: ada.headers,
    });

    const remindAt = async (who: TestDevice) =>
      (await list(app, who)).occurrences.find((o) => o.id === crashLoopId)?.remindAt;
    expect(await remindAt(ada)).toBeNull();
    expect(await remindAt(grace)).toBe("2026-10-15T08:00:00.000Z");
  });
});

describe("everyone's reminders", () => {
  it("are set anonymously while sign-in is optional, and resurface for everyone", async () => {
    const { app, time, remindDue, ada, grace, crashLoopId } = await twoPeople();
    await remind(app, crashLoopId, "2026-10-13T10:00:00Z");

    expect((await list(app, ada)).occurrences.find((o) => o.id === crashLoopId)?.remindAt).toBe(
      "2026-10-13T10:00:00.000Z",
    );
    time.set("2026-10-13T10:00:05Z");
    await remindDue();

    for (const who of [ada, grace, undefined]) {
      expect((await list(app, who)).occurrences[0]).toMatchObject({
        id: crashLoopId,
        lastEventKind: "reminded",
      });
    }
  });

  it("become the reminder of whoever changes one", async () => {
    const { app, ada, grace, crashLoopId } = await twoPeople();
    await remind(app, crashLoopId, "2026-10-14T08:00:00Z");

    await remind(app, crashLoopId, "2026-10-14T09:00:00Z", ada);

    const remindAt = async (who: TestDevice) =>
      (await list(app, who)).occurrences.find((o) => o.id === crashLoopId)?.remindAt;
    expect(await remindAt(ada)).toBe("2026-10-14T09:00:00.000Z");
    expect(await remindAt(grace)).toBeNull();
  });
});

describe("paging a list with a lifted occurrence", () => {
  it("lists every occurrence once, in the owner's order, when the lifted one sat inside a later page", async () => {
    const time = clock("2026-10-13T12:00:00Z");
    const { app, services, identity, remindDue } = await appWithDatabase({ now: time.now });
    const alerts = ["a", "b", "c", "d"].map((key) => ({
      ...crashLoop,
      sourceKey: key,
      title: key,
    }));
    // d is the oldest, a the newest.
    for (const [n, alert] of [...alerts].reverse().entries()) {
      await deliver(
        services,
        [alert],
        `2026-10-13T${String(8 + n).padStart(2, "0")}:00:00Z`,
        "ops",
        "lab",
      );
    }
    const ada = await signIn(app, identity);
    const b = (await list(app, ada)).occurrences.find((o) => o.title === "b")?.id ?? 0;
    await remind(app, b, "2026-10-13T12:30:00Z", ada);
    time.set("2026-10-13T12:30:05Z");
    await remindDue();

    const titles: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list(app, ada, `?limit=1${cursor === null ? "" : `&cursor=${cursor}`}`);
      titles.push(...page.occurrences.map((o) => o.title));
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(titles).toEqual(["b", "a", "c", "d"]);
  });
});
