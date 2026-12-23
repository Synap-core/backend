/**
 * The POSTs the grant fence classes a read that still write
 * (`GUARDED_FENCE_READ_ROUTES`, finding 4d8b5f83): `POST /catalog/refresh`
 * and `POST /channels/linkedin-reach/:personId` are guarded like any write,
 * through the REAL `guardHubWrites` hook, request guard and `write_receipts`
 * on PGlite. A timed-out call answers 202 pending, and its retry never runs
 * the effect twice.
 *
 * Negative control (`negctl/fix/guarded-writes-fence-read-posts`): drop the
 * two routes from `GUARDED_FENCE_READ_ROUTES` and each test goes red (no 202;
 * the retry runs the effect again).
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

import {
  GUARDED_FENCE_READ_ROUTES,
  guardHubWrites,
  unguardedHubRoute,
} from "./guarded-write.js";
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
  const state = { refresh: 0, reach: 0 };
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    (c.set as (k: string, v: unknown) => void)("userId", "user-1");
    await next();
  });
  app.use("/api/hub/*", hubRequestGuardMiddleware);
  const hub = new OpenAPIHono();
  guardHubWrites(hub);
  // Stand-ins registered at the real paths: whether a route is wrapped is
  // decided by its method and path alone.
  hub.post("/catalog/refresh", async (c) => {
    state.refresh += 1;
    await held.opened;
    return c.json({ ok: true, run: state.refresh });
  });
  hub.post("/channels/linkedin-reach/:personId", async (c) => {
    state.reach += 1;
    await held.opened;
    return c.json({ reach: 42, run: state.reach });
  });
  registerOperationsRoutes(hub as never);
  app.route("/api/hub", hub);
  return { app, state };
}

const PERSON = "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8";
const CASES = [
  ["/catalog/refresh", "refresh", { ok: true, run: 1 }],
  [`/channels/linkedin-reach/${PERSON}`, "reach", { reach: 42, run: 1 }],
] as const;

beforeEach(async () => {
  await import("@synap/database");
  await h.client!.exec(`DELETE FROM "write_receipts"`);
  resetWriteRequestsForTests();
  resetHubInFlightForTests();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("fence-read POSTs that write are guarded", () => {
  it("each is a listed fence read the wrapper does not skip", () => {
    for (const door of [
      "POST /catalog/refresh",
      "POST /channels/linkedin-reach/:personId",
    ]) {
      expect(GUARDED_FENCE_READ_ROUTES).toContain(door);
      expect(unguardedHubRoute("POST", door.slice(5))).toBeNull();
    }
  });

  for (const [path, counter, answer] of CASES) {
    it(`${path}: past the deadline 202 pending, a twin 409, the retry replays and the effect ran once`, async () => {
      const held = gate();
      const { app, state } = buildApp(held);
      const send = (headers: Record<string, string> = {}) =>
        Promise.resolve(
          app.request(`/api/hub${path}`, { method: "POST", headers })
        );

      const first = await send({ [DEADLINE_HEADER]: "1600" });
      expect(first.status).toBe(202);
      const pending = (await first.json()) as { operationId: string };

      const twin = await send();
      expect(twin.status).toBe(409);
      expect(await twin.json()).toMatchObject({
        code: "IN_PROGRESS",
        operationId: pending.operationId,
      });
      expect(state[counter]).toBe(1);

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

      const retry = await send();
      expect(retry.status).toBe(200);
      expect(retry.headers.get("X-Idempotent-Replay")).toBe("true");
      expect(await retry.json()).toEqual(answer);
      expect(state[counter]).toBe(1);
    });
  }
});
