/**
 * The Hub REST half of the guarded write doors (`guarded-write.ts`), driven
 * through the REAL request guard, the REAL registration hook
 * (`guardHubWrites`, as `hub-protocol-rest.ts` installs it) and the REAL
 * `GET /operations/:id` route on a small Hono app, over the REAL
 * `write_receipts` table (0531 + 0543) on PGlite. Plan 7684aee5 section A,
 * decision A2 893fe259; PR 3 (every write route) and finding 31a0529b.
 *
 * Negative controls (each turns a test red; `negctl/feat/write-doors-under-wrapper`):
 *  - in `hub-request-guard.ts`, ignore the caller's deadline: no 202, the
 *    request waits for the handler;
 *  - in `write-requests.ts`, drop the running marker: the twin runs the
 *    handler a second time;
 *  - skip the pending record: the retry after the 202 runs the write again;
 *  - in `guarded-write.ts`, make `wrapLast` return the handlers unwrapped:
 *    the registration test and every collapse below go red;
 *  - read the body without cloning it: the multipart handler cannot read its
 *    form.
 */

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { readFileSync } = await import("node:fs");
  const client = new PGlite();
  for (const m of [
    "0531_write_receipts.sql",
    "0543_write_receipts_operations.sql",
  ])
    await client.exec(
      readFileSync(
        new URL(`../../../../../database/migrations/${m}`, import.meta.url),
        "utf8"
      )
    );
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { GUARDED_HUB_WRITE, guardHubWrites } from "./guarded-write.js";
import { registerOperationsRoutes } from "../rest/operations.js";
import {
  DEADLINE_HEADER,
  hubRequestGuardMiddleware,
  resetHubInFlightForTests,
} from "../../../middleware/hub-request-guard.js";
import { resetWriteRequestsForTests } from "../../../services/write-receipts/write-requests.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

function buildApp(held: { opened: Promise<void> }) {
  const state = { runs: 0, edits: 0, forms: 0, uploads: 0, other: 0 };
  const app = new OpenAPIHono();
  // Stand-in for the auth middleware: `x-test-user: none` = no principal.
  app.use("*", async (c, next) => {
    const set = c.set as (k: string, v: unknown) => void;
    const user = c.req.header("x-test-user") ?? "user-1";
    if (user !== "none") set("userId", user);
    const device = c.req.header("x-test-device");
    if (device) set("personDeviceId", device);
    const agent = c.req.header("x-test-agent");
    if (agent) set("agentUserId", agent);
    await next();
  });
  app.use("/api/hub/*", hubRequestGuardMiddleware);
  const hub = new OpenAPIHono();
  guardHubWrites(hub);
  hub.post("/capture/graph", async (c) => {
    state.runs += 1;
    const run = state.runs;
    await held.opened;
    return c.json({ status: "applied", entityIds: [`entity-${run}`] });
  });
  // A validator before the route's own handler (it parses the body first).
  hub.patch(
    "/things/:id",
    async (c, next) => {
      await c.req.json();
      await next();
    },
    async (c) => {
      state.edits += 1;
      const run = state.edits;
      await held.opened;
      const status = c.req.header("x-test-status");
      if (status) return c.json({ error: "no" }, Number(status) as 500);
      return c.json({ edit: run, ...((await c.req.json()) as object) });
    }
  );
  hub.post("/things/:id/form", async (c) => {
    state.forms += 1;
    const form = await c.req.parseBody();
    return c.json({ title: form.title, run: state.forms });
  });
  hub.post("/files", async (c) => {
    state.uploads += 1;
    await held.opened;
    return c.json({ upload: state.uploads });
  });
  hub.openapi(
    createRoute({
      method: "post",
      path: "/notes/{id}/pin",
      request: { params: z.object({ id: z.string() }) },
      responses: {
        200: {
          description: "pinned",
          content: {
            "application/json": { schema: z.object({ pinned: z.string() }) },
          },
        },
      },
    }),
    async (c) => {
      state.other += 1;
      return c.json({ pinned: c.req.valid("param").id }, 200);
    }
  );
  // Not write doors, or left out: never wrapped.
  hub.post("/entities/retrieve", (c) => c.json({ read: true }));
  hub.post("/keys/rotate-cli", (c) => c.json({ apiKey: "k" }));
  hub.post("/setup/agent/pending/:keyId/approve", (c) => c.json({ ok: 1 }));
  registerOperationsRoutes(hub as never);
  app.route("/api/hub", hub);
  return { app, hub, state };
}

const BODY = JSON.stringify({
  entities: [{ profileSlug: "note", title: "x" }],
});

function post(
  app: OpenAPIHono,
  headers: Record<string, string> = {}
): Promise<Response> {
  return Promise.resolve(
    app.request("/api/hub/capture/graph", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: BODY,
    })
  );
}

beforeEach(async () => {
  await import("@synap/database");
  await h.client!.exec(`DELETE FROM "write_receipts"`);
  resetWriteRequestsForTests();
  resetHubInFlightForTests();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("guarded Hub write: 202 pending, 409 in progress, replay", () => {
  it("past the caller's deadline: 202 pending + Location; a retry is 409 with the operation; then the retry replays the first answer", async () => {
    const held = gate();
    const { app, state } = buildApp(held);

    const first = await post(app, { [DEADLINE_HEADER]: "1600" });
    expect(first.status).toBe(202);
    const pending = (await first.json()) as {
      outcome: string;
      operationId: string;
      operation: string;
    };
    expect(pending.outcome).toBe("pending");
    expect(first.headers.get("Location")).toBe(
      `/api/hub/operations/${pending.operationId}`
    );

    const twin = await post(app);
    expect(twin.status).toBe(409);
    expect(await twin.json()).toMatchObject({
      code: "IN_PROGRESS",
      operationId: pending.operationId,
    });
    expect(state.runs).toBe(1);

    const running = await app.request(pending.operation);
    expect(await running.json()).toEqual({
      operationId: pending.operationId,
      status: "running",
    });

    held.open();
    for (let i = 0; i < 100; i++) {
      const { rows } = await h.client!.query<{ status: string }>(
        `select status from write_receipts where operation_id = $1`,
        [pending.operationId]
      );
      if (rows[0]?.status === "written") break;
      await sleep(10);
    }
    await sleep(20);

    const retry = await post(app);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(await retry.json()).toEqual({
      status: "applied",
      entityIds: ["entity-1"],
    });
    expect(state.runs).toBe(1);

    const done = await app.request(pending.operation);
    expect(await done.json()).toEqual({
      operationId: pending.operationId,
      status: "done",
      answer: {
        status: 200,
        contentType: expect.stringContaining("application/json"),
        body: { status: "applied", entityIds: ["entity-1"] },
      },
    });
  });

  it("an Idempotency-Key reused with another body is refused 422, nothing run", async () => {
    const held = gate();
    held.open();
    const { app, state } = buildApp(held);
    const key = { "Idempotency-Key": "client-key-0001" };
    expect((await post(app, key)).status).toBe(200);
    const other = await app.request("/api/hub/capture/graph", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...key },
      body: JSON.stringify({ entities: [] }),
    });
    expect(other.status).toBe(422);
    expect(await other.json()).toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED",
    });
    expect(state.runs).toBe(1);
  });

  it("another caller's operation is 404, never its answer", async () => {
    const op = "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8";
    await h.client!.query(
      `insert into write_receipts (principal, door, key, request_hash, status, operation_id, response_status, response_body, content_type)
       values ('user-2', 'hub:POST /capture/graph', 'content:h', 'h', 'written', $1, 200, '{"secret":"theirs"}', 'application/json')`,
      [op]
    );
    const held = gate();
    held.open();
    const { app } = buildApp(held);
    const res = await app.request(`/api/hub/operations/${op}`);
    expect(res.status).toBe(404);
  });
});

function send(
  app: OpenAPIHono,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> }
): Promise<Response> {
  return Promise.resolve(
    app.request(`/api/hub${path}`, {
      method: init.method ?? "POST",
      headers: { "Content-Type": "application/json", ...init.headers },
      body: JSON.stringify(init.body ?? {}),
    })
  );
}

/** Wait until the pending operation's record says it ended. */
async function settled(operationId: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const { rows } = await h.client!.query<{ status: string }>(
      `select status from write_receipts where operation_id = $1`,
      [operationId]
    );
    if (rows[0]?.status === "written" || rows[0]?.status === "failed") break;
    await sleep(10);
  }
  await sleep(20);
}

describe("every Hub write route, guarded at registration (PR 3)", () => {
  it("wraps each write route's own handler, and only those", () => {
    const { hub } = buildApp(gate());
    const marked = new Set(
      (hub.routes as Array<{ method: string; path: string; handler: unknown }>)
        .filter(
          (r) =>
            (r.handler as Record<symbol, unknown>)[GUARDED_HUB_WRITE] !==
            undefined
        )
        .map((r) => `${r.method} ${r.path}`)
    );
    expect([...marked].sort()).toEqual([
      "PATCH /things/:id",
      "POST /capture/graph",
      "POST /files",
      "POST /notes/:id/pin",
      "POST /things/:id/form",
    ]);
    // The validator before the route's own handler is not wrapped.
    const patch = (
      hub.routes as Array<{ method: string; path: string; handler: unknown }>
    ).filter((r) => r.method === "PATCH");
    expect(patch).toHaveLength(2);
    expect(
      (patch[0]!.handler as Record<symbol, unknown>)[GUARDED_HUB_WRITE]
    ).toBeUndefined();
  });

  it("finding 31a0529b: a keyed write past its budget answers pending, and its retry never runs it twice", async () => {
    const held = gate();
    const { app, state } = buildApp(held);
    const keyed = { "Idempotency-Key": "agent-key-31a0529b" };
    const first = await send(app, "/things/t1", {
      method: "PATCH",
      body: { title: "A" },
      headers: { ...keyed, [DEADLINE_HEADER]: "1600" },
    });
    expect(first.status).toBe(202);
    const { operationId } = (await first.json()) as { operationId: string };

    const during = await send(app, "/things/t1", {
      method: "PATCH",
      body: { title: "A" },
      headers: keyed,
    });
    expect(during.status).toBe(409);
    expect(state.edits).toBe(1);

    held.open();
    await settled(operationId);
    const retry = await send(app, "/things/t1", {
      method: "PATCH",
      body: { title: "A" },
      headers: keyed,
    });
    expect(retry.status).toBe(200);
    expect(retry.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(await retry.json()).toEqual({ edit: 1, title: "A" });
    expect(state.edits).toBe(1);
  });

  it("a twin sent while the first runs is 409; a delivered write repeated runs again", async () => {
    const held = gate();
    const { app, state } = buildApp(held);
    const firstP = send(app, "/things/t2", {
      method: "PATCH",
      body: { title: "B" },
    });
    await sleep(30);
    const twin = await send(app, "/things/t2", {
      method: "PATCH",
      body: { title: "B" },
    });
    expect(twin.status).toBe(409);
    expect(await twin.json()).toMatchObject({ code: "IN_PROGRESS" });
    held.open();
    expect((await firstP).status).toBe(200);
    // Another entity, another query: other doors, never collapsed into it.
    await send(app, "/things/t3", { method: "PATCH", body: { title: "B" } });
    const again = await send(app, "/things/t2", {
      method: "PATCH",
      body: { title: "B" },
    });
    expect(again.status).toBe(200);
    expect(again.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(state.edits).toBe(3);
  });

  it("an openapi route is guarded too", async () => {
    const held = gate();
    held.open();
    const { app, state } = buildApp(held);
    const key = { "Idempotency-Key": "pin-key-000001" };
    await send(app, "/notes/n1/pin", { headers: key });
    const retry = await send(app, "/notes/n1/pin", { headers: key });
    expect(retry.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(await retry.json()).toEqual({ pinned: "n1" });
    expect(state.other).toBe(1);
  });

  it("a multipart body still reaches its handler whole (the fingerprint reads a clone)", async () => {
    const held = gate();
    held.open();
    const { app, state } = buildApp(held);
    const form = () => {
      const f = new FormData();
      f.set("title", "Plan");
      f.set("file", new Blob(["hello"]), "a.txt");
      return f;
    };
    const res = await app.request("/api/hub/things/t1/form", {
      method: "POST",
      body: form(),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ title: "Plan", run: 1 });
    expect(state.forms).toBe(1);
  });

  it("an upload is never collapsed by its content: two at once both run", async () => {
    const held = gate();
    const { app, state } = buildApp(held);
    const a = send(app, "/files", { body: { name: "x" } });
    const b = send(app, "/files", { body: { name: "x" } });
    await sleep(30);
    held.open();
    expect((await a).status).toBe(200);
    expect((await b).status).toBe(200);
    expect(state.uploads).toBe(2);
  });

  it("a non-2xx answer is not kept: the keyed retry runs again", async () => {
    const held = gate();
    held.open();
    const { app, state } = buildApp(held);
    const headers = { "Idempotency-Key": "fails-key-000001" };
    const failed = await send(app, "/things/t4", {
      method: "PATCH",
      body: { title: "C" },
      headers: { ...headers, "x-test-status": "500" },
    });
    expect(failed.status).toBe(500);
    const retry = await send(app, "/things/t4", {
      method: "PATCH",
      body: { title: "C" },
      headers,
    });
    expect(retry.status).toBe(200);
    expect(state.edits).toBe(2);
  });

  it("no principal: never guarded, two callers each get their own answer", async () => {
    const held = gate();
    held.open();
    const { app, state } = buildApp(held);
    const headers = {
      "x-test-user": "none",
      "Idempotency-Key": "shared-key-123456789",
    };
    await send(app, "/things/t5", { method: "PATCH", body: {}, headers });
    const second = await send(app, "/things/t5", {
      method: "PATCH",
      body: {},
      headers,
    });
    expect(second.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(state.edits).toBe(2);
  });

  it("answers are partitioned by device and by agent: another never gets them", async () => {
    const held = gate();
    held.open();
    const { app, state } = buildApp(held);
    const at = (extra: Record<string, string>) =>
      send(app, "/things/t6", {
        method: "PATCH",
        body: { title: "D" },
        headers: { "Idempotency-Key": "device-key-12345678", ...extra },
      });
    await at({ "x-test-device": "device-a" });
    const sameDevice = await at({ "x-test-device": "device-a" });
    const otherDevice = await at({ "x-test-device": "device-b" });
    const noDevice = await at({});
    const agent = await at({ "x-test-agent": "agent-1" });
    const otherAgent = await at({ "x-test-agent": "agent-2" });
    expect(sameDevice.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(otherDevice.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(noDevice.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(agent.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(otherAgent.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(state.edits).toBe(5);
  });
});
