/**
 * A frame's view takes the host's search and stage filter, NARROWED and never
 * replaced (frame contract 54, plan dedcc7ab). Driven through the REAL Hub
 * route `POST /frame/read`, the REAL `frameRead` and the REAL `views.execute`
 * on PGlite.
 *
 *   W  a shared space: A owns it, B is a member.  WC  C's alone.
 *   The view in W stores `status in [todo, review]` and scopes the task kind.
 *   W holds (title, status):
 *     "Acme 50% deal" todo, "Acme 500 units" todo, "Acme review" review,
 *     "Acme closed" done, "Plain todo" todo.
 *   WC holds "Acme secret" todo (C's, in a space A does not read).
 *
 * Rows, each ruling out a wrong outcome:
 *  - no narrow answers the stored view: the three todo/review "Acme" rows and
 *    "Plain todo" (the harness is honest);
 *  - `statuses: [done, todo]` answers the INTERSECTION with the stored filter
 *    (todo rows only): a REPLACE would add "Acme closed" (done), a drop would
 *    add nothing but also lose review;
 *  - a search for "50%" matches that one title literally ("500" is not it:
 *    rules out an unescaped wildcard);
 *  - search and statuses together AND;
 *  - a search for "Acme" never returns C's "Acme secret" (rules out a
 *    narrow that widens past the view's scope and the viewer's floor).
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

const A = randomUUID(); // owns W
const B = randomUUID(); // a member of W
const C = randomUUID(); // owns WC
const W = randomUUID();
const WC = randomUUID();
const TASK = randomUUID();
const VIEW = randomUUID();

const SURFACE = { kind: "cell", typeKey: "cell:pkg:rows" };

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

/** The titles `views.execute` answers, through the frame door. */
async function titles(
  params: Record<string, unknown>,
  asUser = A,
  ws = W
): Promise<string[]> {
  const res = await read("views.execute", { id: VIEW, ...params }, asUser, ws);
  const body = (await res.json()) as Record<string, unknown>;
  expect(res.status, JSON.stringify(body)).toBe(200);
  const data = (body.data ?? body) as { entities: Array<{ title: string }> };
  return data.entities.map((e) => e.title).sort();
}

const STORED = ["Acme 50% deal", "Acme 500 units", "Acme review", "Plain todo"];

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into users (id, email, user_type) values ($1,$2,'human'), ($3,$4,'human'), ($5,$6,'human')`,
    [A, `${A}@x.test`, B, `${B}@x.test`, C, `${C}@x.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Shared',$3,'{}'::jsonb), ($2,'C alone',$4,'{}'::jsonb)`,
    [W, WC, A, C]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $3, 'owner'), (gen_random_uuid(), $1, $4, 'member'),
       (gen_random_uuid(), $2, $5, 'owner')`,
    [W, WC, A, B, C]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'task','Task','kind','system','workspace',true,'{}'::jsonb,null)`,
    [TASK]
  );
  const rows: Array<[string, string, string, string]> = [
    [A, W, "Acme 50% deal", "todo"],
    [A, W, "Acme 500 units", "todo"],
    [A, W, "Acme review", "review"],
    [A, W, "Acme closed", "done"],
    [A, W, "Plain todo", "todo"],
    [C, WC, "Acme secret", "todo"],
  ];
  for (const [user, ws, title, status] of rows) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, status)
       values (gen_random_uuid(),$1,$2,$3,'task',$4,'{}'::jsonb,'{}'::jsonb,$5)`,
      [user, ws, TASK, title, status]
    );
  }
  await q(
    `insert into views (id, workspace_id, user_id, name, type, scope_profile_ids, query, config, metadata)
     values ($1,$2,$3,'Open tasks','table',$4::uuid[],$5::jsonb,'{}'::jsonb,'{}'::jsonb)`,
    [
      VIEW,
      W,
      A,
      `{${TASK}}`,
      JSON.stringify({
        filters: [
          { field: "status", operator: "in", value: ["todo", "review"] },
        ],
      }),
    ]
  );
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads)
     values ('cell:pkg:rows', null, 'Rows', 'frame', 'export default () => null', 'cell', true, $1::jsonb)`,
    [JSON.stringify([{ op: "views.execute" }])]
  );
});

describe("a frame's view is narrowed by the host, never replaced", () => {
  it("no narrow answers the saved view as stored", async () => {
    expect(await titles({})).toEqual([...STORED].sort());
  });

  it("statuses AND the stored filter: the intersection, where a replace would bring the done row", async () => {
    expect(await titles({ statuses: ["done", "todo"] })).toEqual([
      "Acme 50% deal",
      "Acme 500 units",
      "Plain todo",
    ]);
    // A status the stored filter excludes narrows to nothing, never widens.
    expect(await titles({ statuses: "done" })).toEqual([]);
  });

  it("a search is a literal text match: 50% finds the 50% title only", async () => {
    expect(await titles({ search: "50%" })).toEqual(["Acme 50% deal"]);
    expect(await titles({ search: "acme" })).toEqual([
      "Acme 50% deal",
      "Acme 500 units",
      "Acme review",
    ]);
  });

  it("search and statuses together AND, with the stored filter", async () => {
    expect(await titles({ search: "acme", statuses: "review" })).toEqual([
      "Acme review",
    ]);
  });

  it("another user's row never returns, whatever the search", async () => {
    expect(await titles({ search: "secret" })).toEqual([]);
    expect(await titles({ search: "acme" })).not.toContain("Acme secret");
    // The viewer's own floor: B reads W, never C's space.
    expect(await titles({ search: "acme" }, B, W)).not.toContain("Acme secret");
  });
});
