/**
 * The host-stamped POD-WIDE lens on the frame read door (frame contract 39,
 * the palette brain: the browser's "Elsewhere in your pod"). A frame never
 * picks its lens; the command bar's HOST may stamp `podWide: true` on the
 * find and the record search, for the command bar slot's cell alone. Driven
 * through the REAL Hub route `POST /frame/read` and the REAL `frameRead`
 * (surface load, the cell check, the log), on PGlite.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the bar cell's `search.records` with `podWide` reads with NO space (the
 *    viewer's whole floor), and the same read without it reads in the
 *    page's space (rules out "the flag is ignored" and "every bar read is
 *    pod-wide");
 *  - the default pack's bar installed before `command-bar` was a content
 *    kind (its row says `widget`) is still the bar, and so is a bar a space
 *    binds (its own row, resolved in the page's space) (rules out "a real
 *    pod's bar is refused");
 *  - any other cell, a page, an op outside the two searches, or `podWide`
 *    with a project filter: refused `FRAME_POD_LENS_REFUSED`, nothing read
 *    (rules out "any frame widens itself to the pod");
 *  - the cells Synap's pack edits a page and slides in read the palette
 *    search pod-wide, and nothing else (frame contract 77); the same
 *    declaration on another pack's cell, on a cell a space made, or on a row
 *    written over since its install is refused (rules out "whoever says it
 *    saves pages reads the pod");
 *  - a key bound to one space: refused `FRAME_SPACE_FORBIDDEN`, nothing read
 *    (rules out "a space key reads the whole pod through the bar").
 *
 * Stood in: the op itself (`runFrameReadOp`, the searches have their own
 * floor tests): what is proven here is the lens the door hands it.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    ran: [] as Array<{
      op: string;
      workspaceId: string | null;
      commandBar?: boolean;
    }>,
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
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock(
  "../../../services/surfaces/frame-read-ops.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runFrameReadOp: vi.fn(
      async (
        _ctx: unknown,
        op: string,
        _p: unknown,
        ws: string | null,
        _projectFilter?: string | null,
        surface?: { commandBar?: boolean }
      ) => {
        h.ran.push({
          op,
          workspaceId: ws,
          ...(surface?.commandBar ? { commandBar: true } : {}),
        });
        return { ran: op };
      }
    ),
  })
);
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

const ME = randomUUID();
const WA = randomUUID();
const PROJECT = randomUUID();
const BAR = "cell:acme-pack:bar";
const LEGACY_BAR = "cell:synap-renderers:command-bar";
const NOT_BAR = "cell:acme-pack:notes";
/** The editors of Synap's pack, and who only looks like one. */
const PAGE_EDITOR = "cell:synap-renderers:page";
const SLIDES_EDITOR = "cell:synap-renderers:slides";
const NO_EDITOR = "cell:synap-renderers:document";
const FOREIGN_EDITOR = "cell:acme-pack:page";
const CHANGED_EDITOR = "cell:synap-renderers:changed";
const SPACE_EDITOR = "cell:synap-renderers:space-page";
/** A bar a space binds: that space's own row. */
const SPACE_BAR = "cell:acme-pack:space-bar";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function read(
  body: Record<string, unknown>,
  keyWorkspaceId?: string
): Promise<Response> {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", ME);
    c.set("scopes", ["hub-protocol.read"]);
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

const cell = (typeKey: string) => ({ kind: "cell", typeKey });
const search = (typeKey: string, extra: Record<string, unknown> = {}) => ({
  surface: cell(typeKey),
  op: "search.records",
  params: { query: "acme" },
  workspaceId: WA,
  ...extra,
});

async function codeOf(res: Response): Promise<string | undefined> {
  return ((await res.json()) as { code?: string }).code;
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));

  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    ME,
    `${ME}@x.test`,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'A space',$2,'{}'::jsonb)`,
    [WA, ME]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [WA, ME]
  );
  // The one pack names its bar by its bundle key (`defaults["command-bar"]`).
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by, defaults)
     values ('synap-renderers','1.0.0','a','19','synap',$1,'{"command-bar":"command-bar"}'::jsonb)`,
    [ME]
  );
  const reads = JSON.stringify([
    { op: "search.records" },
    { op: "find.things" },
    { op: "entities.recent" },
    { op: "palette.search" },
  ]);
  for (const [key, kind] of [
    [BAR, "command-bar"],
    // Installed before `command-bar` was a content kind (16 Dec 2026).
    [LEGACY_BAR, "widget"],
    [NOT_BAR, "widget"],
  ] as const) {
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
       values ($1, null, 'Cell', 'frame', 'export default () => null', $2, true, $3::jsonb, 'installed')`,
      [key, kind, reads]
    );
  }
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
     values ($1, $2, 'Bar', 'frame', 'export default () => null', 'command-bar', true, $3::jsonb, 'installed')`,
    [SPACE_BAR, WA, reads]
  );
});

beforeAll(async () => {
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by, defaults)
     values ('acme-pack','1.0.0','b','19','marketplace',$1,'{}'::jsonb)`,
    [ME]
  );
  const reads = JSON.stringify([
    { op: "palette.search" },
    { op: "search.records" },
  ]);
  for (const [key, op, trust, space] of [
    [PAGE_EDITOR, "save_page", "installed", null],
    [SLIDES_EDITOR, "save_slides", "installed", null],
    [NO_EDITOR, "act", "installed", null],
    [FOREIGN_EDITOR, "save_page", "installed", null],
    [CHANGED_EDITOR, "save_page", "generated", null],
    [SPACE_EDITOR, "save_page", "installed", WA],
  ] as const)
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, writes, trust_level)
       values ($1, $2, 'Editor', 'frame', 'export default () => null', 'document', true, $3::jsonb, $4::jsonb, $5)`,
      [key, space, reads, JSON.stringify([{ op }]), trust]
    );
});

beforeEach(() => {
  h.ran.length = 0;
});

describe("the pod-wide search lent to the page and slides editors", () => {
  const find = (typeKey: string, extra: Record<string, unknown> = {}) =>
    search(typeKey, { op: "palette.search", podWide: true, ...extra });

  it.each([PAGE_EDITOR, SLIDES_EDITOR])(
    "%s searches the viewer's whole floor when its host asks, else the page's space",
    async (key) => {
      const wide = await read(find(key));
      expect(wide.status, JSON.stringify(await wide.clone().json())).toBe(200);
      expect((await read(find(key, { podWide: false }))).status).toBe(200);
      expect(h.ran).toEqual([
        { op: "palette.search", workspaceId: null },
        { op: "palette.search", workspaceId: WA },
      ]);
    }
  );

  it.each([
    ["a cell of Synap's pack that edits nothing by hand", NO_EDITOR],
    ["another pack's cell that says it saves pages", FOREIGN_EDITOR],
    ["a cell written over since it was installed", CHANGED_EDITOR],
    ["a row a space keeps", SPACE_EDITOR],
  ])("%s is refused, nothing read", async (_who, key) => {
    const res = await read(find(key));
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FRAME_POD_LENS_REFUSED");
    expect(h.ran).toEqual([]);
  });

  it("an editor's other search stays the command bar's", async () => {
    const res = await read(search(PAGE_EDITOR, { podWide: true }));
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FRAME_POD_LENS_REFUSED");
    expect(h.ran).toEqual([]);
  });

  it("a key bound to one space reads no pod-wide floor through it", async () => {
    const res = await read(find(PAGE_EDITOR), WA);
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FRAME_SPACE_FORBIDDEN");
    expect(h.ran).toEqual([]);
  });
});

describe("the pod-wide lens: the command bar's host stamps it, the pod checks it", () => {
  it("the bar's record search reads the viewer's whole floor; without the flag, the page's space", async () => {
    const wide = await read(search(BAR, { podWide: true }));
    expect(wide.status, JSON.stringify(await wide.clone().json())).toBe(200);
    const narrow = await read(search(BAR));
    expect(narrow.status).toBe(200);
    expect(h.ran).toEqual([
      { op: "search.records", workspaceId: null },
      { op: "search.records", workspaceId: WA },
    ]);
  });

  it("the find reads pod-wide too", async () => {
    const res = await read({
      surface: cell(BAR),
      op: "find.things",
      params: { query: "acme" },
      workspaceId: WA,
      podWide: true,
    });
    expect(res.status).toBe(200);
    expect(h.ran).toEqual([{ op: "find.things", workspaceId: null }]);
  });

  it("the default pack's bar listed as a widget is still the bar", async () => {
    const res = await read(search(LEGACY_BAR, { podWide: true }));
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(h.ran).toEqual([{ op: "search.records", workspaceId: null }]);
  });

  it("a bar the page's space binds (its own row) reads pod-wide too", async () => {
    const res = await read(search(SPACE_BAR, { podWide: true }));
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(h.ran).toEqual([{ op: "search.records", workspaceId: null }]);
  });

  it("any other cell is refused, nothing read", async () => {
    const res = await read(search(NOT_BAR, { podWide: true }));
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FRAME_POD_LENS_REFUSED");
    expect(h.ran).toEqual([]);
  });

  it("a page is refused, nothing read", async () => {
    const res = await read({
      surface: { kind: "document", id: randomUUID() },
      op: "search.records",
      params: { query: "acme" },
      podWide: true,
    });
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FRAME_POD_LENS_REFUSED");
    expect(h.ran).toEqual([]);
  });

  it("an op outside the two searches is refused, even for the bar", async () => {
    const res = await read({
      surface: cell(BAR),
      op: "entities.recent",
      params: {},
      workspaceId: WA,
      podWide: true,
    });
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe("FRAME_POD_LENS_REFUSED");
    expect(h.ran).toEqual([]);
  });

  it("with a project filter it is refused", async () => {
    const res = await read(
      search(BAR, { podWide: true, projectFilter: PROJECT })
    );
    expect(res.status).toBe(400);
    expect(await codeOf(res)).toBe("FRAME_POD_LENS_REFUSED");
    expect(h.ran).toEqual([]);
  });

  it("a key bound to one space reads no pod-wide floor", async () => {
    const res = await read(search(BAR, { podWide: true }), WA);
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FRAME_SPACE_FORBIDDEN");
    expect(h.ran).toEqual([]);
  });
});

describe("the spaces ⌘K names inside a space", () => {
  const palette = (typeKey: string) =>
    read({
      surface: cell(typeKey),
      op: "palette.search",
      params: { query: "acme" },
      workspaceId: WA,
    });

  it("the command bar is told to name every space; any other cell is not", async () => {
    for (const key of [BAR, LEGACY_BAR, NOT_BAR]) {
      const res = await palette(key);
      expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    }
    expect(h.ran).toEqual([
      { op: "palette.search", workspaceId: WA, commandBar: true },
      { op: "palette.search", workspaceId: WA, commandBar: true },
      { op: "palette.search", workspaceId: WA },
    ]);
  });
});
