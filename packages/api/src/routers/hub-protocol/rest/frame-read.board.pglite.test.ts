/**
 * A BOARD on THE frame read door: `{kind: "board", documentId}`, what an SDK
 * app's `<SynapBoard documentId>` names when its server route forwards the
 * board's reads (`createBoardHandlers`, `@synap-core/sdk/connect`).
 *
 * Driven through the REAL Hub route `POST /frame/read`, the REAL `frameRead`
 * (board load through the view's own read rule, log) and the REAL read
 * procedure it runs (`entities.list` as the viewer), on PGlite with every
 * @synap/database table.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the viewer's board: answered in the BOARD's space whatever lens the host
 *    names, as the viewer (another person's deal is not returned), logged
 *    `surface_kind = "board"`, keyed by the board document, declared=false
 *    (rules out "a board reads in the host's lens" and "a board reads more
 *    than its viewer");
 *  - a board in a space the viewer is not in: 404, nothing logged or
 *    answered (rules out "any board document id reads", the NEGATIVE row);
 *  - another person's personal board (no space): 404;
 *  - a document that carries no whiteboard (a kanban view's document, an
 *    html page): 404 (rules out "any document is a board");
 *  - a key bound to another space of the same person: 403
 *    FRAME_SPACE_FORBIDDEN, nothing logged (rules out "the person's access is
 *    enough, whatever the key"); a key bound to the board's space reads;
 *  - an op outside the ceiling: 400.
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
vi.mock("@synap/storage", () => ({ storage: {} }));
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

const A = randomUUID(); // the viewer
const B = randomUUID(); // another person
const WA = randomUUID(); // A's space
const WB = randomUUID(); // B's space, A is not a member
const WC = randomUUID(); // A's second space
const DEAL = randomUUID(); // kind
const D_A = randomUUID(); // a deal in A's space
const D_B = randomUUID(); // a deal in B's space
const D_C = randomUUID(); // a deal in A's second space
const BOARD = randomUUID(); // A's board document, in A's space
const B_BOARD = randomUUID(); // B's board document, in B's space
const B_OWN = randomUUID(); // B's personal board (no space)
const KANBAN = randomUUID(); // the document of a kanban view in A's space
const PAGE = randomUUID(); // an html page in A's space

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(body: unknown, asUser = A, keyWorkspaceId?: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", asUser);
    c.set("scopes", ["hub-protocol.read"]);
    // What the hub auth middleware sets for a key bound to one space.
    if (keyWorkspaceId) c.set("keyWorkspaceId", keyWorkspaceId);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function lastLog() {
  const { rows } = await q<{
    surface_kind: string;
    surface_key: string;
    op: string;
    allowed: boolean;
    declared: boolean;
    user_id: string;
    workspace_id: string | null;
    project_id: string | null;
  }>(`select * from frame_read_log order by at desc, ctid desc limit 1`);
  return rows[0];
}
const logCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from frame_read_log`))
    .rows[0]!.n;

function idsOf(answer: unknown): string[] {
  const list = Array.isArray(answer)
    ? answer
    : ((answer as { items?: unknown[]; entities?: unknown[] }).items ??
      (answer as { entities?: unknown[] }).entities ??
      []);
  return (list as Array<{ id: string }>).map((r) => r.id);
}

const deals = (documentId: string) => ({
  surface: { kind: "board", documentId },
  op: "entities.list",
  params: { profileSlug: "deal" },
});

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
    `insert into workspaces (id, name, owner_id, settings) values ($1,'A space',$2,'{}'::jsonb), ($3,'B space',$4,'{}'::jsonb), ($5,'A second space',$2,'{}'::jsonb)`,
    [WA, A, WB, B, WC]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $3, $4, 'owner'),
       (gen_random_uuid(), $5, $2, 'owner')`,
    [WA, A, WB, B, WC]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,null)`,
    [DEAL]
  );
  for (const [id, owner, ws] of [
    [D_A, A, WA],
    [D_B, B, WB],
    [D_C, A, WC],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'deal','Row','{}'::jsonb,'{}'::jsonb)`,
      [id, owner, ws, DEAL]
    );
  }
  // The documents the views sit on, and an html page that is not a board.
  for (const [id, owner, ws, type] of [
    [BOARD, A, WA, "whiteboard"],
    [B_BOARD, B, WB, "whiteboard"],
    [B_OWN, B, null, "whiteboard"],
    [KANBAN, A, WA, "view"],
    [PAGE, A, WA, "html"],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
       values ($1,$2,$3,'Doc',$4,'','',0,'application/json','{}'::jsonb)`,
      [id, owner, ws, type]
    );
  }
  for (const [doc, owner, ws, type] of [
    [BOARD, A, WA, "whiteboard"],
    [B_BOARD, B, WB, "whiteboard"],
    [B_OWN, B, null, "whiteboard"],
    [KANBAN, A, WA, "kanban"],
  ] as const) {
    await q(
      `insert into views (id, workspace_id, user_id, type, category, name, document_id)
       values (gen_random_uuid(), $1, $2, $3, 'view', 'A view', $4)`,
      [ws, owner, type, doc]
    );
  }
}, 120_000);

describe("a board the viewer reads", () => {
  it("answered in the board's own space, whatever lens the host names, logged as a board", async () => {
    const res = await read({ ...deals(BOARD), workspaceId: WC });
    expect(res.status).toBe(200);
    // A's deal of the board's space only: not the host's lens (WC), not B's.
    expect(idsOf(await res.json())).toEqual([D_A]);
    expect(await lastLog()).toMatchObject({
      surface_kind: "board",
      surface_key: BOARD,
      op: "entities.list",
      allowed: true,
      declared: false,
      user_id: A,
      workspace_id: WA,
      project_id: null,
    });
  });

  it("an op outside the ceiling: 400", async () => {
    const res = await read({
      surface: { kind: "board", documentId: BOARD },
      op: "entities.delete",
      params: { id: D_A },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNKNOWN_OP" });
  });
});

describe("a board the viewer may not read (the negative rows)", () => {
  it("a board in a space the viewer is not in: 404, nothing logged or answered", async () => {
    const before = await logCount();
    const res = await read(deals(B_BOARD));
    expect(res.status).toBe(404);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_SURFACE_NOT_FOUND" });
    expect(JSON.stringify(answer)).not.toContain(D_B);
    expect(await logCount()).toBe(before);
  });

  it("the same board, read by its own person: answered (the 404 is the viewer's, not the board's)", async () => {
    const res = await read(deals(B_BOARD), B);
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_B]);
  });

  it("another person's personal board (no space): 404", async () => {
    const res = await read(deals(B_OWN));
    expect(res.status).toBe(404);
  });

  it("a document that carries no whiteboard (a kanban view's, an html page): 404", async () => {
    for (const documentId of [KANBAN, PAGE, randomUUID()]) {
      const before = await logCount();
      const res = await read(deals(documentId));
      expect(res.status, documentId).toBe(404);
      expect(await logCount()).toBe(before);
    }
  });
});

describe("a key bound to one space", () => {
  it("bound to another space of the same person: 403 FRAME_SPACE_FORBIDDEN, nothing logged or answered", async () => {
    const before = await logCount();
    const res = await read(deals(BOARD), A, WC);
    expect(res.status).toBe(403);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_SPACE_FORBIDDEN" });
    expect(JSON.stringify(answer)).not.toContain(D_A);
    expect(await logCount()).toBe(before);
  });

  it("bound to the board's space: answered", async () => {
    const res = await read(deals(BOARD), A, WA);
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_A]);
  });
});
