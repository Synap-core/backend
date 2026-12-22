/**
 * What a board places, read through the frame read door (frame contract 57):
 * `cellInstances.get` (one placed cell) and `page.read` (one read of an HTML
 * page the board draws, answered AS that page). Driven through the REAL Hub
 * route, the REAL `frameRead` and the REAL procedures, on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - A's own placed cell is answered lean: no owner, no trust;
 *  - B's placed cell, in a space A is not in: 404 and none of its config
 *    (rules out "a board shows whatever cell its shapes name");
 *  - a third-party pack's cell, and an HTML page, that ask for either op: 403
 *    `FRAME_READ_SYNAP_ONLY` (rules out "a page reads as another page");
 *  - a page's DECLARED read through the board: answered, logged once more as
 *    the page (`document`); an undeclared one: 403 `FRAME_READ_UNDECLARED`
 *    (rules out "a page on a board reads what the board may");
 *  - it reads in the PAGE's space, not the board's;
 *  - B's page: 404; a page asked to read as a page: 403; no `params`, or not
 *    an object: 400 (rules out "a dropped param reads everything").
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
// Only what the HTML page door writes with (a page made through
// `createHtmlPage` below); no read of stored bytes is stubbed.
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => ({
      url: key,
      path: key,
      size: Buffer.byteLength(body),
      checksum: "sha256:test",
    }),
  },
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

const A = randomUUID(); // the reader
const B = randomUUID(); // another person
const WA = randomUUID(); // A's space, the board's
const WC = randomUUID(); // A's second space, the page's
const WB = randomUUID(); // B's space, A is not a member
const DEAL = randomUUID();
const D_A = randomUUID(); // a deal in the board's space
const D_C = randomUUID(); // a deal in the page's space
const CELL_A = randomUUID();
const CELL_B = randomUUID();
const PAGE = randomUUID(); // A's page, in WC, declares the deals list
const B_PAGE = randomUUID();

const BOARD = "cell:synap-renderers:whiteboard";
const ACME = "cell:acme-pack:board";
const BOTH = [{ op: "cellInstances.get" }, { op: "page.read" }];

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(surface: Record<string, unknown>, op: string, params: unknown) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", A);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surface, op, params, workspaceId: WA }),
  });
}
const board = { kind: "cell", typeKey: BOARD };
const pageRead = (documentId: string, op: string, params: unknown = {}) =>
  read(board, "page.read", { documentId, op, params: JSON.stringify(params) });
const codeOf = async (res: Response) =>
  ((await res.json()) as { code?: string }).code;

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
  for (const [ws, owner] of [
    [WA, A],
    [WC, A],
    [WB, B],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, `Space ${ws}`, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
      [ws, owner]
    );
  }
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,null)`,
    [DEAL]
  );
  for (const [id, ws] of [
    [D_A, WA],
    [D_C, WC],
  ]) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,'deal','Row','{}'::jsonb,'{}'::jsonb)`,
      [id, A, ws, DEAL]
    );
  }
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by)
     values ('synap-renderers','1.0.0','a','19','synap',$1), ('acme-pack','1.0.0','b','19','acme',$1)`,
    [A]
  );
  for (const key of [BOARD, ACME]) {
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads, trust_level)
       values ($1, null, 'Board', 'frame', 'export default () => null', true, $2::jsonb, 'installed')`,
      [key, JSON.stringify(BOTH)]
    );
  }
  for (const [id, owner, ws, reads] of [
    [
      PAGE,
      A,
      WC,
      [{ op: "entities.list", params: { profileSlug: "deal" } }, ...BOTH],
    ],
    [B_PAGE, B, WB, []],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
       values ($1,$2,$3,'Page','html','','',0,'text/html',$4::jsonb)`,
      [id, owner, ws, JSON.stringify({ reads })]
    );
  }
  for (const [id, owner, ws, secret] of [
    [CELL_A, A, WA, "mine"],
    [CELL_B, B, WB, "bobs-secret"],
  ]) {
    await q(
      `insert into cell_instances (id, workspace_id, user_id, cell_type, config, name)
       values ($1,$2,$3,'stat-card',$4::jsonb,'Numbers')`,
      [id, ws, owner, JSON.stringify({ label: secret })]
    );
  }
}, 120_000);

describe("one placed cell (cellInstances.get)", () => {
  it("answers the reader's own, lean: what draws it, not who made it", async () => {
    const res = await read(board, "cellInstances.get", { id: CELL_A });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({
      id: CELL_A,
      cellType: "stat-card",
      config: { label: "mine" },
      name: "Numbers",
      sourceDocumentId: null,
    });
  });

  it("refuses another person's cell instance, and says nothing of it", async () => {
    const res = await read(board, "cellInstances.get", { id: CELL_B });
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).not.toContain("bobs-secret");
    expect(text).not.toContain("stat-card");
  });

  it("an id that is not one is a bad call, not a server error", async () => {
    const res = await read(board, "cellInstances.get", { id: "nope" });
    expect(res.status).toBe(400);
  });
});

describe("a page's own reads on a board (page.read)", () => {
  it("answers what the PAGE declares, in the page's own space, logged as the page", async () => {
    const res = await pageRead(PAGE, "entities.list", { profileSlug: "deal" });
    expect(res.status, await res.clone().text()).toBe(200);
    const text = await res.text();
    expect(text).toContain(D_C);
    expect(text).not.toContain(D_A);
    const { rows } = await q<{ surface_kind: string; surface_key: string }>(
      `select surface_kind, surface_key from frame_read_log where op = 'entities.list'`
    );
    expect(rows).toEqual([{ surface_kind: "document", surface_key: PAGE }]);
  });

  it("refuses what the page does not declare, whatever the board may read", async () => {
    for (const [op, params] of [
      ["entities.get", { id: D_A }],
      ["entities.list", { profileSlug: "person" }],
    ] as const) {
      const res = await pageRead(PAGE, op, params);
      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe("FRAME_READ_UNDECLARED");
    }
  });

  it("another person's page is not found", async () => {
    const res = await pageRead(B_PAGE, "entities.list", {});
    expect(res.status).toBe(404);
  });

  it("a page never reads as a page, nor a placed cell, even when it declares them", async () => {
    for (const [op, params] of [
      ["page.read", { documentId: PAGE, op: "entities.list", params: "{}" }],
      ["cellInstances.get", { id: CELL_A }],
    ] as const) {
      for (const res of [
        await pageRead(PAGE, op, params),
        await read({ kind: "document", id: PAGE }, op, params),
      ]) {
        expect(res.status).toBe(403);
        expect(await codeOf(res)).toBe("FRAME_READ_SYNAP_ONLY");
      }
    }
  });

  it("no params, or params that are not an object: refused, never a wider read", async () => {
    for (const params of [undefined, "not json", "[]", "x".repeat(4_001)]) {
      const res = await read(board, "page.read", {
        documentId: PAGE,
        op: "entities.list",
        ...(params === undefined ? {} : { params }),
      });
      expect(res.status, String(params).slice(0, 20)).toBe(400);
    }
  });
});

describe("a third-party pack", () => {
  it("reads neither, even when it declares them", async () => {
    for (const [op, params] of [
      ["cellInstances.get", { id: CELL_A }],
      ["page.read", { documentId: PAGE, op: "entities.list", params: "{}" }],
    ] as const) {
      const res = await read({ kind: "cell", typeKey: ACME }, op, params);
      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe("FRAME_READ_SYNAP_ONLY");
    }
  });
});
