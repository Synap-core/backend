/**
 * What a board places, read through the frame read door (frame contract 59):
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
 *    an object: 400 (rules out "a dropped param reads everything");
 *  - a page that declares NOTHING: 403 on a board, in plain words, logged
 *    refused; the same page on its own is still answered (rules out "a page
 *    nobody opened reads whatever the viewer can");
 *  - THE PAGE PAYS: past a page's budget its next read is 429, with no log
 *    row, while the board's own reads and another page are answered (rules
 *    out "one looping page empties the board"); the pages of one board also
 *    share a ceiling (rules out "a new page id is a new budget");
 *  - a key bound to one space reads neither a cell nor a page of another
 *    space its person reads; a key limited to a project reads no cell, and
 *    no page outside the project;
 *  - no write op passes as a page's read (rules out "a page writes through
 *    the read it is given").
 */
import {
  describe,
  it,
  expect,
  afterEach,
  beforeAll,
  beforeEach,
  vi,
} from "vitest";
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
import { CELL_BRIDGE_WRITE_OP_NAMES } from "@synap-core/types/cell-bridge";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
// Registers the grant read provider the floors call, as the API does at load:
// otherwise a limited key reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import {
  FRAME_PAGES_READ_LIMIT,
  FRAME_READ_LIMIT,
  FrameReadError,
  frameRead,
} from "../../../services/surfaces/frame-read.js";
import { grantOfScope, runWithGrant } from "@synap/database";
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
const SILENT = randomUUID(); // A's page, declares nothing (stored before declarations)
const BUSY = randomUUID(); // A's page in a loop
const CELL_C = randomUUID(); // A's cell in A's second space

const BOARD = "cell:synap-renderers:whiteboard";
const ACME = "cell:acme-pack:board";
const BOTH = [{ op: "cellInstances.get" }, { op: "page.read" }];

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function read(
  surface: Record<string, unknown>,
  op: string,
  params: unknown,
  as: { user?: string; keyWorkspaceId?: string } = {}
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", as.user ?? A);
    c.set("scopes", ["hub-protocol.read"]);
    if (as.keyWorkspaceId) c.set("keyWorkspaceId", as.keyWorkspaceId);
    await next();
  });
  registerFrameReadRoutes(app);
  return app.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      surface,
      op,
      params,
      workspaceId: as.user && as.user !== A ? WB : WA,
    }),
  });
}
const board = { kind: "cell", typeKey: BOARD };
const pageRead = (
  documentId: string,
  op: string,
  params: unknown = {},
  as: { user?: string; keyWorkspaceId?: string } = {}
) =>
  read(
    board,
    "page.read",
    { documentId, op, params: JSON.stringify(params) },
    as
  );
const logCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from frame_read_log`))
    .rows[0]!.n;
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
    [SILENT, A, WA, null],
    [BUSY, A, WA, [{ op: "entities.list" }]],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
       values ($1,$2,$3,'Page','html','','',0,'text/html',$4::jsonb)`,
      [id, owner, ws, JSON.stringify(reads === null ? {} : { reads })]
    );
  }
  for (const [id, owner, ws, secret] of [
    [CELL_A, A, WA, "mine"],
    [CELL_B, B, WB, "bobs-secret"],
    [CELL_C, A, WC, "other-space"],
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

describe("a page that declares nothing", () => {
  it("reads nothing on a board, and says why; on its own page it is still answered", async () => {
    const asked = ["entities.list", { profileSlug: "deal" }] as const;
    const res = await pageRead(SILENT, ...asked);
    expect(res.status).toBe(403);
    const refusal = (await res.json()) as { code?: string; error?: string };
    expect(refusal.code).toBe("FRAME_READ_UNDECLARED");
    expect(refusal.error).toMatch(/does not say what it reads/);
    const { rows } = await q<{ allowed: boolean }>(
      `select allowed from frame_read_log where surface_key = $1`,
      [SILENT]
    );
    expect(rows).toEqual([{ allowed: false }]);
    const own = await read({ kind: "document", id: SILENT }, ...asked);
    expect(own.status).toBe(200);
    expect(await own.text()).toContain(D_A);
  });
});

describe("a page in a loop pays for itself", () => {
  // The budgets count within a minute, and these reads can take longer on a
  // busy machine: the clock stands still, or the count starts again midway.
  beforeEach(() => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
  });
  afterEach(() => void vi.mocked(Date.now).mockRestore());

  it("past its budget it is refused with no log row; the board and its other pages still read", async () => {
    // An op outside the ceiling: the page's budget is spent, nothing is read.
    for (let i = 0; i < FRAME_READ_LIMIT.max; i += 1) {
      const res = await pageRead(BUSY, "nope");
      expect(res.status, `read ${i}`).toBe(400);
    }
    const rows = await logCount();
    const refused = await pageRead(BUSY, "nope");
    expect(refused.status).toBe(429);
    expect(await codeOf(refused)).toBe("FRAME_READ_RATE_LIMITED");
    expect(await logCount()).toBe(rows);

    const own = await read(board, "cellInstances.get", { id: CELL_A });
    expect(own.status).toBe(200);
    const other = await pageRead(PAGE, "entities.list", {
      profileSlug: "deal",
    });
    expect(other.status).toBe(200);
  }, 60_000);

  it("a new page id is not a new budget: the pages of one board share a ceiling", async () => {
    let answered = 0;
    let last = 0;
    for (let i = 0; i <= FRAME_PAGES_READ_LIMIT.max; i += 1) {
      last = (await pageRead(randomUUID(), "entities.list", {}, { user: B }))
        .status;
      if (last === 404) answered += 1;
      else break;
    }
    expect(last).toBe(429);
    expect(answered).toBe(FRAME_PAGES_READ_LIMIT.max);
    // The board itself still reads.
    const own = await read(
      board,
      "cellInstances.get",
      { id: CELL_B },
      { user: B }
    );
    expect(own.status).toBe(200);
  }, 120_000);
});

describe("a limited key", () => {
  it("bound to one space: neither a cell nor a page of another space its person reads", async () => {
    const bound = { keyWorkspaceId: WA };
    const mine = await read(board, "cellInstances.get", { id: CELL_A }, bound);
    expect(mine.status).toBe(200);
    // The person reads it: only the key's binding stands in the way.
    expect(
      (await read(board, "cellInstances.get", { id: CELL_C })).status
    ).toBe(200);
    const cell = await read(board, "cellInstances.get", { id: CELL_C }, bound);
    expect(cell.status).toBe(404);
    expect(await cell.text()).not.toContain("other-space");
    const page = await pageRead(
      PAGE,
      "entities.list",
      { profileSlug: "deal" },
      bound
    );
    expect(page.status).toBe(403);
    expect(await codeOf(page)).toBe("FRAME_SPACE_FORBIDDEN");
  });

  it("limited to a project: no cell, and no page outside the project", async () => {
    const grant = (projectIds: string[] | null) =>
      grantOfScope({
        permissions: ["*"],
        workspaceIds: null,
        projectIds,
      } as never);
    const as = (
      op: string,
      params: Record<string, unknown>,
      projectIds: string[] | null = [randomUUID()]
    ) =>
      runWithGrant(grant(projectIds), () =>
        frameRead(
          { userId: A, authenticated: true, keyWorkspaceId: null } as never,
          {
            surface: board as { kind: "cell"; typeKey: string },
            op,
            params,
            workspaceId: null,
          }
        )
      ).then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error })
      );
    // The same key with no project limit reads it: only the limit refuses.
    expect(await as("cellInstances.get", { id: CELL_A }, null)).toHaveProperty(
      "answer.id",
      CELL_A
    );
    const cell = await as("cellInstances.get", { id: CELL_A });
    expect(cell).toHaveProperty("error");
    expect(JSON.stringify(cell)).not.toContain("mine");
    const page = (await as("page.read", {
      documentId: PAGE,
      op: "entities.list",
      params: '{"profileSlug":"deal"}',
    })) as { error?: unknown };
    expect(page.error).toBeInstanceOf(FrameReadError);
    expect((page.error as FrameReadError).code).toBe("FRAME_SURFACE_NOT_FOUND");
  });
});

describe("a page never writes", () => {
  it("no write op is answered as a page's read, and nothing is stored", async () => {
    const stored = async () =>
      (
        await q<{ entities: number; proposals: number }>(
          `select (select count(*) from entities)::int as entities,
                  (select count(*) from proposals)::int as proposals`
        )
      ).rows[0];
    const before = await stored();
    expect(CELL_BRIDGE_WRITE_OP_NAMES.length).toBeGreaterThan(5);
    for (const op of CELL_BRIDGE_WRITE_OP_NAMES) {
      const res = await pageRead(PAGE, op, { profileSlug: "note", title: "x" });
      expect(res.status, op).toBe(400);
      expect(await codeOf(res), op).toBe("FRAME_READ_UNKNOWN_OP");
    }
    expect(await stored()).toEqual(before);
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
