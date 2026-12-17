/**
 * The Hub REST half of the guarded write doors (`guarded-write.ts`), driven
 * through the REAL request guard and the REAL `GET /operations/:id` route on a
 * small Hono app, over the REAL `write_receipts` table (0531 + 0543) on
 * PGlite. Plan 7684aee5 section A, decision A2 893fe259.
 *
 * Negative controls (each turns a test red; `negctl/feat/idempotent-write-requests`):
 *  - in `hub-request-guard.ts`, ignore the caller's deadline: no 202, the
 *    request waits for the handler;
 *  - in `write-requests.ts`, drop the running marker: the twin runs the
 *    handler a second time;
 *  - skip the pending record: the retry after the 202 runs the write again.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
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
  for (const m of ["0531_write_receipts.sql", "0543_write_receipts_operations.sql"])
    await client.exec(
      readFileSync(
        new URL(
          `../../../../../database/migrations/${m}`,
          import.meta.url
        ),
        "utf8"
      )
    );
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

import { guardedHubWrite } from "./guarded-write.js";
import { idempotencyMiddleware } from "./idempotency.js";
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
  const state = { runs: 0 };
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    (c.set as (k: string, v: unknown) => void)("userId", "user-1");
    await next();
  });
  app.use("/api/hub/*", hubRequestGuardMiddleware);
  app.use("/api/hub/*", idempotencyMiddleware({ skipPaths: [] }));
  const hub = new OpenAPIHono();
  hub.post(
    "/capture/graph",
    guardedHubWrite("/capture/graph", async (c) => {
      state.runs += 1;
      const run = state.runs;
      await held.opened;
      return c.json({ status: "applied", entityIds: [`entity-${run}`] });
    })
  );
  registerOperationsRoutes(hub as never);
  app.route("/api/hub", hub);
  return { app, state };
}

const BODY = JSON.stringify({ entities: [{ profileSlug: "note", title: "x" }] });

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
