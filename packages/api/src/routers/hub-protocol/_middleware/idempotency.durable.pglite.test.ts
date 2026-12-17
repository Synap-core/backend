/**
 * A retried Hub write returns the first: the `Idempotency-Key` receipt is
 * durable and claimed BEFORE the handler runs (findings 6e63ad4a, 71358e8e,
 * 3cbfd0fa, d2f8e2bf, 7c00a6d3, 26aa479c).
 *
 * The defect: the answer lived in an in-memory per-process LRU written only
 * AFTER the first request finished. A client that timed out while a slow door
 * was still writing retried into a store that did not know the first request
 * yet, and the write ran twice; a redeploy lost every answer.
 *
 * Driven through the REAL middleware on a tiny Hono app, over the REAL
 * `write_receipts` table (migration 0531) on PGlite.
 *
 * Negative controls (each turns a test red):
 *  - in `idempotency.ts`, skip the claim (treat every request as `unguarded`):
 *    the twin runs the handler a second time and gets no 409;
 *  - in `write-receipts.ts`, make `completeWriteReceipt` a no-op: no replay;
 *  - in `idempotency.ts`, store a non-2xx (complete instead of release): the
 *    retry after a 503 is not run again;
 *  - in `write-receipts.ts`, drop the `expired` takeover: a dead claim stays
 *    "in progress" forever.
 */

import { Hono } from "hono";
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
  // 0531 makes the table; 0543 adds the operation columns the store reads.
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

import { idempotencyMiddleware } from "./idempotency.js";

const KEY = "durable-key-0001";
const BODY = JSON.stringify({ title: "one write" });

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeEach(async () => {
  // The PGlite client (and its table) is made by the `@synap/database` mock
  // factory, which runs on the module's first import: never rely on the code
  // under test to import it first (the old middleware never does).
  await import("@synap/database");
  await h.client!.exec(`DELETE FROM "write_receipts"`);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** A fresh app (a fresh middleware instance: no state shared in process). */
function buildApp(
  handler: (c: { json: (v: unknown, s?: number) => Response }) => unknown
) {
  const app = new Hono<{ Variables: { userId: string } }>();
  app.use("*", async (c, next) => {
    c.set("userId", "user-1");
    await next();
  });
  app.use("*", idempotencyMiddleware({ skipPaths: [], inFlightWaitMs: 50 }));
  app.post("/api/hub/entities", handler as never);
  return app;
}

function post(app: ReturnType<typeof buildApp>) {
  return app.request("/api/hub/entities", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": KEY },
    body: BODY,
  });
}

describe("hub write receipts — durable, claimed before the write", () => {
  it("a twin sent while the first runs gets 409 IN_PROGRESS; after it, a retry replays the first answer", async () => {
    let runs = 0;
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const handler = async (c: { json: (v: unknown) => Response }) => {
      runs += 1;
      started();
      await gate;
      return c.json({ id: `entity-${runs}` });
    };

    const app = buildApp(handler);
    const firstP = post(app);
    await startedP; // the claim exists and the handler is writing

    const twin = await post(app);
    expect(twin.status).toBe(409);
    expect(twin.headers.get("Retry-After")).toBe("5");
    expect(await twin.json()).toEqual({
      error: "IN_PROGRESS",
      outcome: "in_progress",
      idempotencyKey: KEY,
      message:
        "The first request with this Idempotency-Key is still running; ask again with the same key.",
    });
    expect(runs).toBe(1);

    finish();
    const first = await firstP;
    expect(first.status).toBe(200);
    expect(first.headers.get("X-Idempotent-Replay")).toBeNull();
    const firstBody = await first.json();

    // A NEW app instance: nothing in process carries the first answer.
    const retry = await post(buildApp(handler));
    expect(retry.status).toBe(200);
    expect(retry.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(await retry.json()).toEqual(firstBody);
    expect(runs).toBe(1);
  });

  it("the replay is served from the TABLE", async () => {
    let runs = 0;
    const handler = (c: { json: (v: unknown) => Response }) => {
      runs += 1;
      return c.json({ id: "entity-1" });
    };
    await post(buildApp(handler));

    const { rows } = await q<{ status: string; response_body: string }>(
      `SELECT status, response_body FROM write_receipts`
    );
    expect(rows).toEqual([
      { status: "written", response_body: JSON.stringify({ id: "entity-1" }) },
    ]);

    // Change the stored answer: the replay must be what the table says.
    await q(`UPDATE write_receipts SET response_body = $1`, [
      JSON.stringify({ id: "from-the-table" }),
    ]);
    const retry = await post(buildApp(handler));
    expect(retry.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(await retry.json()).toEqual({ id: "from-the-table" });
    expect(runs).toBe(1);
  });

  it("a non-2xx first answer is not stored: the retry runs again", async () => {
    let runs = 0;
    const handler = (c: { json: (v: unknown, s?: number) => Response }) => {
      runs += 1;
      return runs === 1
        ? c.json({ error: "timeout" }, 503)
        : c.json({ id: "entity-2" });
    };
    const app = buildApp(handler);

    const first = await post(app);
    expect(first.status).toBe(503);
    const { rows } = await q(`SELECT id FROM write_receipts`);
    expect(rows).toHaveLength(0);

    const retry = await post(app);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(await retry.json()).toEqual({ id: "entity-2" });
    expect(runs).toBe(2);
  });

  it("a claim whose request died (running past the stale bound) is taken over", async () => {
    let runs = 0;
    const handler = (c: { json: (v: unknown) => Response }) => {
      runs += 1;
      return c.json({ id: `entity-${runs}` });
    };
    const app = buildApp(handler);
    await post(app);
    // The first request "died" mid-write 20 minutes ago.
    await q(
      `UPDATE write_receipts SET status = 'writing', response_body = NULL,
         created_at = now() - interval '20 minutes'`
    );

    const retry = await post(app);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(runs).toBe(2);
    const { rows } = await q<{ status: string }>(
      `SELECT status FROM write_receipts`
    );
    expect(rows).toEqual([{ status: "written" }]);
  });

  it("a done receipt older than 24 hours answers nothing: the write runs again", async () => {
    let runs = 0;
    const handler = (c: { json: (v: unknown) => Response }) => {
      runs += 1;
      return c.json({ id: `entity-${runs}` });
    };
    const app = buildApp(handler);
    await post(app);
    await q(
      `UPDATE write_receipts SET created_at = now() - interval '25 hours'`
    );
    const again = await post(app);
    expect(again.headers.get("X-Idempotent-Replay")).toBeNull();
    expect(runs).toBe(2);
  });
});
