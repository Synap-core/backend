/**
 * A number a frame draws is TRUE (frame contract 29, ranked report 1eb818d9
 * #13): a stat card in pod admin counted 100 of 440 tasks, because it counted
 * the rows of one page of `entities.list`, which a frame may ask at most 100
 * of. `entities.count` is the count door (the list's own WHERE, counted, no
 * row read). Driven through the REAL Hub route `POST /frame/read`, the REAL
 * `frameRead` and the REAL `entities.count` / `entities.list` procedures, on
 * PGlite.
 *
 *   W   a shared space: A owns it, B is a member.  WA  A's alone.
 *   W holds 130 tasks: the 100 NEWEST are open, the 30 oldest are done
 *   (status `done`, category `done`), 12 of them made in the last week.
 *   WA holds 7 tasks.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the list a frame reads stops at 100 rows (a frame asking 500 gets 100),
 *    while the count door answers 130, the number the list's `total` says
 *    (rules out "a count read as the length of a page");
 *  - done over all, read through the door, is 30 / 130 (23%), where the same
 *    ratio over the first page is 0 / 100 (rules out "a completion card
 *    divides inside one page");
 *  - `statuses`, `statusCategories` and `createdAfter` narrow the count
 *    (`createdAfter` that is not an instant is a 400, never a count of all);
 *  - B never counts WA's tasks; A naming WA counts its 7 (rules out "the
 *    count reads past the viewer's floor").
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const A = randomUUID(); // owns W and WA
const B = randomUUID(); // a member of W
const W = randomUUID();
const WA = randomUUID();
const TASK = randomUUID();

const IN_W = 130;
const DONE_IN_W = 30;
const DONE_THIS_WEEK = 12;
const IN_WA = 7;
/** The most rows one frame list read answers (`frame-read-ops.ts`). */
const FRAME_LIST_CAP = 100;

const SURFACE = { kind: "cell", typeKey: "cell:pkg:stat" };

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(
  op: string,
  params: Record<string, unknown>,
  asUser: string,
  workspaceId: string
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", asUser);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surface: SURFACE, op, params, workspaceId }),
  });
}

async function answer(
  op: string,
  params: Record<string, unknown>,
  asUser: string,
  workspaceId: string
): Promise<Record<string, unknown>> {
  const res = await read(op, params, asUser, workspaceId);
  const body = (await res.json()) as Record<string, unknown>;
  expect(res.status, JSON.stringify(body)).toBe(200);
  return (body.data ?? body) as Record<string, unknown>;
}

const count = async (
  params: Record<string, unknown>,
  asUser = B,
  ws = W
): Promise<number> =>
  (
    await answer(
      "entities.count",
      { profileSlug: "task", ...params },
      asUser,
      ws
    )
  ).total as number;

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into users (id, email, user_type) values ($1, $2, 'human'), ($3, $4, 'human')`,
    [A, `${A}@x.test`, B, `${B}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Shared',$3,'{}'::jsonb), ($2,'A alone',$3,'{}'::jsonb)`,
    [W, WA, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $3, 'owner'), (gen_random_uuid(), $1, $4, 'member'),
       (gen_random_uuid(), $2, $3, 'owner')`,
    [W, WA, A, B]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'task','Task','kind','system','workspace',true,'{}'::jsonb,null)`,
    [TASK]
  );
  // W: task i was made i hours ago. The 100 newest are open; the 30 oldest
  // (100..129 hours ago) are done, the first 12 of those inside the week.
  for (let i = 0; i < IN_W; i++) {
    const done = i >= IN_W - DONE_IN_W;
    const hoursAgo = done
      ? i - (IN_W - DONE_IN_W) < DONE_THIS_WEEK
        ? 100 + (i - (IN_W - DONE_IN_W))
        : 24 * 30 + i
      : i;
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, status, status_category, created_at, updated_at)
       values (gen_random_uuid(),$1,$2,$3,'task',$4,'{}'::jsonb,'{}'::jsonb,$5,$6, now() - $7::interval, now() - $7::interval)`,
      [
        A,
        W,
        TASK,
        `Task ${i}`,
        done ? "done" : "todo",
        done ? "done" : "open",
        `${hoursAgo} hours`,
      ]
    );
  }
  for (let i = 0; i < IN_WA; i++) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, status, status_category)
       values (gen_random_uuid(),$1,$2,$3,'task','Alone','{}'::jsonb,'{}'::jsonb,'done','done')`,
      [A, WA, TASK]
    );
  }
  // A pod-wide stat cell that declares the ops this file reads.
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads)
     values ('cell:pkg:stat', null, 'Stat', 'frame', 'export default () => null', 'cell', true, $1::jsonb)`,
    [JSON.stringify(["entities.count", "entities.list"].map((op) => ({ op })))]
  );
});

describe("a frame counts through the count door, never by a capped page", () => {
  it("the list stops at 100 rows; the count door answers every one the list pages through", async () => {
    const page = await answer(
      "entities.list",
      { profileSlug: "task", limit: 500 },
      B,
      W
    );
    expect((page.items as unknown[]).length).toBe(FRAME_LIST_CAP);
    expect(page.total).toBe(IN_W);
    expect(await count({})).toBe(IN_W);
    expect(await count({})).toBe(page.total);
  });

  it("a completion is done over all through the door, where one page would say 0%", async () => {
    const page = await answer(
      "entities.list",
      { profileSlug: "task", limit: 100 },
      B,
      W
    );
    const rows = page.items as Array<{ status?: string | null }>;
    const doneOnPage = rows.filter((r) => r.status === "done").length;
    // The fixture discriminates: one page holds no done task.
    expect(Math.round((doneOnPage / rows.length) * 100)).toBe(0);
    const done = await count({ statusCategories: ["done"] });
    const all = await count({});
    expect(done).toBe(DONE_IN_W);
    expect(Math.round((done / all) * 100)).toBe(23);
  });

  it("statuses, statusCategories and createdAfter narrow the count", async () => {
    expect(await count({ statuses: "done" })).toBe(DONE_IN_W);
    expect(await count({ statuses: ["todo", "done"] })).toBe(IN_W);
    expect(await count({ statusCategories: "open" })).toBe(IN_W - DONE_IN_W);
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    expect(
      await count({ createdAfter: weekAgo, statusCategories: ["done"] })
    ).toBe(DONE_THIS_WEEK);
    const res = await read(
      "entities.count",
      { profileSlug: "task", createdAfter: "last week" },
      B,
      W
    );
    expect(res.status).toBe(400);
  });

  it("the count stays on the viewer's floor", async () => {
    expect(await count({}, A, WA)).toBe(IN_WA);
    const res = await read("entities.count", { profileSlug: "task" }, B, WA);
    expect(res.status).toBe(403);
  });
});
