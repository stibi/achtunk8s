import { describe, expect, it } from "vitest";
import { crashLoop, deliver, getJson, targetDown } from "../api.ts";
import { appWithDatabase } from "../app.ts";
import { firstRouting, routingFile } from "../routing-file.ts";
import { signIn } from "../sign-in.ts";

// Saving the chat notification routing from the app, and its history (ADR 0031).

const draft = {
  routes: [
    {
      name: "Payments",
      enabled: true,
      destination: "other",
      format: "default",
      severity: ["critical"],
      instance: null,
      channel: null,
      match: [
        { label: "namespace", operator: "in", values: ["payments"] },
        { label: "alertname", operator: "notIn", values: ["Watchdog"] },
        { label: "pod", operator: "regex", values: ["api-.*"] },
        { label: "node", operator: "absent", values: [] },
      ],
      resolved: true,
      resent: false,
    },
  ],
  formats: [
    {
      id: "short",
      title: "{{labels.pod}}",
      subject: null,
      summary: null,
      text: null,
      facts: null,
      links: ["runbook"],
      labels: null,
    },
  ],
};

/** The app with its routing file in a stub ConfigMap, and someone signed in. */
async function setUp({ store = true } = {}) {
  const file = await routingFile({ store });
  const { app, identity, services } = await appWithDatabase({
    notifications: {
      config: file.config,
      destinations: [
        { id: "team", kind: "teams-webhook" },
        { id: "other", kind: "teams-webhook" },
      ],
      heldUntil: () => null,
    },
    notificationEditing: file.editingFor,
  });
  const ada = await signIn(app, identity, "Ada Example");
  const save = (body: object) =>
    app.inject({ method: "PUT", url: "/api/notifications/config", headers: ada.headers, body });
  return { app, services, save, ...file };
}

describe("PUT /api/notifications/config (ADR 0031)", () => {
  it("saves the routing in the shape GET returns, uses it at once and records who saved it", async () => {
    const { app, save, kubernetes } = await setUp();
    const before = await getJson(app, "/api/notifications/config");
    expect(before.body.editing).toEqual({ editable: true, version: "100", reason: null });
    expect(before.body.yaml).toBe(firstRouting);

    const response = await save({ baseVersion: "100", routing: draft });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ version: "101" });
    expect(kubernetes.data["notifications.yaml"]).toBe(`formats:
  short:
    title: "{{labels.pod}}"
    links:
      - runbook
routes:
  - name: Payments
    destination: other
    severity: critical
    match:
      namespace: payments
      alertname:
        not: Watchdog
      pod:
        regex: api-.*
      node:
        present: false
`);
    const after = await getJson(app, "/api/notifications/config");
    expect(after.body.routes).toEqual(draft.routes);
    expect(after.body.formats).toEqual(draft.formats);
    expect(after.body.editing.version).toBe("101");
    expect(after.body.yaml).toBe(kubernetes.data["notifications.yaml"]);

    const history = await getJson(app, "/api/notifications/config/versions");
    expect(history.body.versions).toEqual([
      {
        id: expect.any(Number),
        savedAt: expect.any(String),
        origin: "app",
        savedBy: "Ada Example",
      },
    ]);
    const version = await getJson(
      app,
      `/api/notifications/config/versions/${history.body.versions[0].id}`,
    );
    expect(version.body.yaml).toBe(kubernetes.data["notifications.yaml"]);
    expect((await getJson(app, "/api/notifications/config/versions/999")).status).toBe(404);
  });

  it("takes the file's text as well", async () => {
    const { save, config } = await setUp();

    const response = await save({ baseVersion: "100", yaml: "routes:\n  - destination: other\n" });

    expect(response.statusCode).toBe(200);
    expect(config.current().routes.map(({ destination }) => destination)).toEqual(["other"]);
  });

  it("answers 422 for a routing that wouldn't load, 409 for a stale base and 403 without the ConfigMap", async () => {
    const { save, kubernetes } = await setUp();
    const unknown = { ...draft, routes: [{ ...draft.routes[0], destination: "nowhere" }] };
    const repeated = {
      ...draft,
      routes: [
        { ...draft.routes[0], match: [draft.routes[0]?.match[0], draft.routes[0]?.match[0]] },
      ],
    };

    const invalid = await save({ baseVersion: "100", routing: unknown });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().error).toContain("nowhere");
    const twice = await save({ baseVersion: "100", routing: repeated });
    expect(twice.statusCode).toBe(422);
    expect(twice.json().error).toBe("routes.0.match: label namespace twice");
    const regex = { label: "pod", operator: "regex", values: [] };
    const present = { label: "node", operator: "present", values: ["x"] };
    const conditions = await save({
      baseVersion: "100",
      routing: {
        routes: [{ ...draft.routes[0], match: [regex, present] }],
        formats: [...draft.formats, ...draft.formats],
      },
    });
    expect(conditions.statusCode).toBe(422);
    expect(conditions.json().error).toBe(
      "routes.0.match: pod's regex needs exactly one pattern; " +
        "routes.0.match: node is present, with no values; formats: short twice",
    );
    expect((await save({ baseVersion: "100" })).statusCode).toBe(400);

    kubernetes.edit("routes: []\n");
    expect((await save({ baseVersion: "100", routing: draft })).statusCode).toBe(409);

    const readOnly = await setUp({ store: false });
    const config = await getJson(readOnly.app, "/api/notifications/config");
    expect(config.body.editing).toMatchObject({ editable: false, version: null });
    expect((await readOnly.save({ baseVersion: "100", routing: draft })).statusCode).toBe(403);
  });

  it("answers 502 without the ConfigMap's content when Kubernetes refuses", async () => {
    const { save, kubernetes } = await setUp();
    kubernetes.fail(200);
    kubernetes.fail(403);

    const response = await save({ baseVersion: "100", routing: draft });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({ error: "Kubernetes didn't take it: HTTP 403" });
  });
});

describe("POST /api/notifications/check with a draft (ADR 0031)", () => {
  it("takes a draft that leaves out its empty fields, as the app sends it", async () => {
    const { app, save } = await setUp();
    const { severity, instance, channel, ...route } = draft.routes[0] ?? {};
    const sparse = { routes: [{ ...route, name: undefined }], formats: [{ id: "short" }] };

    const check = await app.inject({
      method: "POST",
      url: "/api/notifications/check",
      body: { routing: sparse },
    });

    expect(check.statusCode).toBe(200);
    expect(check.json().yaml).toContain("destination: other");
    expect((await save({ baseVersion: "100", routing: sparse })).statusCode).toBe(200);
    const after = await getJson(app, "/api/notifications/config");
    expect(after.body.routes[0]).toMatchObject({ name: null, severity: null, instance: null });
    expect(after.body.formats).toEqual([expect.objectContaining({ id: "short", title: null })]);
  });

  it("replays the draft instead of the routes in use, and refuses one that wouldn't load", async () => {
    const { app, services } = await setUp();
    await deliver(services, [crashLoop, targetDown], new Date().toISOString(), "ops", "lab");
    const check = (body: object) =>
      app.inject({ method: "POST", url: "/api/notifications/check", body });

    const inUse = (await check({})).json();
    const none = (await check({ yaml: "routes: []" })).json();
    // What a save would write, to compare; none for the routing in use.
    expect(none.yaml).toBe("routes: []\n");
    expect(inUse.yaml).toBeNull();
    const drafted = (
      await check({ routing: { ...draft, routes: [{ ...draft.routes[0], match: [] }] } })
    ).json();

    expect(inUse.routes).toEqual([expect.objectContaining({ sends: 2 })]);
    expect(none.routes).toEqual([]);
    // The draft sends the critical one to other, and nothing to team.
    expect(drafted.destinations).toEqual([
      { id: "team", sends: 0 },
      { id: "other", sends: 1 },
    ]);
    expect((await check({ yaml: "routes: [" })).statusCode).toBe(422);
  });
});

describe("GET /api/notifications/labels (ADR 0031)", () => {
  it("lists the labels of recent alerts with their most frequent values", async () => {
    const { app, services } = await setUp();
    await deliver(services, [crashLoop, targetDown], new Date().toISOString(), "ops", "lab");

    const { body } = await getJson(app, "/api/notifications/labels");

    expect(body.labels).toContainEqual({
      name: "alertname",
      values: [
        { value: "KubePodCrashLooping", count: 1 },
        { value: "TargetDown", count: 1 },
      ],
    });
  });
});
