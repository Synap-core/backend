/**
 * THE frame read door enforces declared reads on the SERVER.
 *
 * Driven through the REAL Hub route `POST /frame/read`, the REAL `frameRead`
 * (surface load, declaration check, log), and the REAL read procedures it
 * runs (`entities.list` as the viewer), on PGlite with every @synap/database
 * table. Nothing between the request and the answer is hand-built.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a cell declaring `entities.list {profileSlug:"deal"}` asking
 *    `documents.get`: 403 FRAME_READ_UNDECLARED, logged allowed=false
 *    declared=true (rules out "the server answers whatever the host asks");
 *  - the same cell asking `entities.list` of ANOTHER kind: 403 (rules out "an
 *    op match is enough, params are ignored");
 *  - the declared read: answered, as the viewer: a deal the viewer cannot see
 *    (another person's space) is NOT returned (rules out "the door reads with
 *    more than the viewer's access"), logged allowed=true;
 *  - an html page declaring reads in `metadata.reads`: enforced the same,
 *    logged as a `document` surface; read in the page's own space;
 *  - an html-embed cell's source (a `text` document with mime `text/html`,
 *    as `createHtmlCell` stores it): read as a page, in its own space (rules
 *    out "an html-embed frame 404s"); a markdown or plain-text document is
 *    still not a page: 404 (rules out "any text document is a page");
 *  - a cell that declares nothing: answered, logged declared=false (the
 *    backward-compatible default, rules out "undeclared = refused");
 *  - a person's own unsaved draft (`{kind:"draft", draftId}`, a preview):
 *    answered with that person's access in the host's lens, logged
 *    surface_kind "draft" declared=false (rules out "a draft reads nothing"
 *    and "a draft reads more than its person"); another person naming the
 *    same draft id: 403 FRAME_DRAFT_NOT_YOURS, logged refused, and the owner
 *    still reads (rules out "a draft id is anyone's" and "a refused claim
 *    steals it", and "the claim is lost with the log's retention"); a draft
 *    in a space the viewer cannot read: 403;
 *  - an op outside the ceiling: 400; an unknown cell or a page the viewer
 *    cannot read: 404, nothing answered; a declared op missing its required
 *    param: 400 (rules out "a frame's bad call is a server error");
 *  - a key bound to one space (`keyWorkspaceId`) naming a page of ANOTHER
 *    space its person reads: 403 FRAME_SPACE_FORBIDDEN, nothing logged or
 *    answered (rules out "a page reads in its own space whatever the key's
 *    binding"); the same page with no binding is answered (the person reads
 *    it), and a page of the key's own space is answered.
 *  - a pod app's board (`{kind:"board", documentId}`): answered only for the
 *    board's read set (`BOARD_FRAME_READS`), as the viewer, in the board
 *    view's own space whatever lens the host names, logged `board`; an op
 *    outside the set: 403 FRAME_READ_UNDECLARED, logged refused (rules out
 *    "a board reads whatever its app asks"); an op outside the ceiling: 400;
 *    another person's board: 404, nothing logged (rules out "the door loads
 *    the view with more than the viewer's access"; its own person reads it),
 *    another person's personal board (no space) or no document: 404; a
 *    document whose only view is not a whiteboard: 404 (rules out "any view-owned document is a
 *    board"); a key bound to one space naming the person's board of another
 *    space: 403 FRAME_SPACE_FORBIDDEN, nothing logged (rules out "a board
 *    reads in its space whatever the key's binding").
 *  - a PROPOSED cell in review (`{kind:"proposal", proposalId}`, the abuse
 *    cases of security model 0d30aa11): an op its payload does not declare
 *    is 403 FRAME_READ_UNDECLARED, logged `proposal` refused (rules out "a
 *    candidate reads whatever its code asks"); the declared read is answered
 *    as the viewer, in the proposal's own space whatever lens the host names
 *    (rules out "the host chooses where code nobody approved reads"); a
 *    declared op of something the viewer may not read is not answered (rules
 *    out "declared means allowed"); a candidate that declares NOTHING reads
 *    nothing, logged declared=false (rules out "an undeclared candidate reads
 *    everything the viewer can", the stored-cell default); a proposal the
 *    viewer may not see, a decided one, another kind or none: 404, nothing
 *    logged (rules out "any proposal id is a surface"); a key bound to
 *    another space: 403 FRAME_SPACE_FORBIDDEN.
 *  - SAMPLE DATA BY DEFAULT in review (founder, 7 Dec 2026, review
 *    ea11811e B1): the DECLARED read of a proposal, asked without
 *    `withMyData: true` (absent or false), is 403
 *    FRAME_READ_REVIEW_SAMPLE_ONLY, logged refused, no row in the answer
 *    (rules out "a review frame reads the reviewer's data unless the host
 *    remembers the sample default"); a non-boolean opt-in ("true", 1) is a
 *    400, nothing logged (rules out "anything truthy opts in"); the opt-in
 *    never widens the declaration (an undeclared op with it: 403
 *    FRAME_READ_UNDECLARED); a cell surface ignores the flag (rules out
 *    "the default leaks onto stored cells"); a pod-wide proposal of the
 *    viewer is visible through the PROJECTED `data.sourceId` (rules out "the
 *    one projected load drops the field the visibility rule reads").
 *  - ONE projected load (review ea11811e B2): one opted-in read of a
 *    proposal reads the `proposals` table once and never selects its whole
 *    `data` payload (rules out "the cell source, up to 2 MB, is loaded twice
 *    per read"). Measured on the SQL PGlite receives, so it sees the
 *    drizzle query and the visibility rule's, not the shape of either.
 *
 * NOT COVERED: the tRPC twin `surfaces.frameRead` (a thin wrapper over the
 * same `frameRead`), every op of the table (`entities.list` and the machinery
 * reads `automations.list`, `automations.runs`, `playbooks.list` run; the
 * others, `surfaces.of` included, go through the same `runFrameReadOp` table,
 * its answer allowlist tested in `cell-bridge.test.ts`), and the grant
 * fence (its classification tripwire covers the route).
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
const PERSON = randomUUID(); // kind
const D_A = randomUUID(); // a deal A sees
const D_B = randomUUID(); // a deal only B sees
const P_A = randomUUID(); // a person A sees
const PAGE = randomUUID(); // A's html page, declares its reads
const B_PAGE = randomUUID(); // B's html page, A cannot read it
const EMBED = randomUUID(); // A's html-embed source: text + text/html
const NOTE = randomUUID(); // A's markdown document: not a page
const PLAIN = randomUUID(); // A's plain-text document: not a page
const C_PAGE = randomUUID(); // A's html page in A's second space
const D_C = randomUUID(); // a deal in A's second space
const BOARD_A = randomUUID(); // the document of A's board in A's space
const BOARD_B = randomUUID(); // the document of B's board, A cannot read it
const BOARD_C = randomUUID(); // the document of A's board in A's second space
const TABLE_DOC = randomUUID(); // a document whose only view is a table
const BOARD_B_OWN = randomUUID(); // the document of B's personal board (no space)

const DECLARED = [{ op: "entities.list", params: { profileSlug: "deal" } }];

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
    params_hash: string;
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
     values ($1,'deal','Deal','kind','system','workspace',true,'{}'::jsonb,null),
            ($2,'person','Person','kind','system','workspace',true,'{}'::jsonb,null)`,
    [DEAL, PERSON]
  );
  for (const [id, owner, ws, profile, type] of [
    [D_A, A, WA, DEAL, "deal"],
    [D_B, B, WB, DEAL, "deal"],
    [P_A, A, WA, PERSON, "person"],
    [D_C, A, WC, DEAL, "deal"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data)
       values ($1,$2,$3,$4,$5,'Row','{}'::jsonb,'{}'::jsonb)`,
      [id, owner, ws, profile, type]
    );
  }
  // Two pod-wide cell types: one declares its reads, one declares nothing.
  await q(
    `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active, reads)
     values ('cell:pkg:declared', null, 'Declared', 'frame', 'export default () => null', true, $1::jsonb),
            ('cell:pkg:open', null, 'Open', 'frame', 'export default () => null', true, null)`,
    [JSON.stringify(DECLARED)]
  );
  // A's html page in A's space, declaring the same read; B's page.
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
     values ($1,$2,$3,'Page','html','','',0,'text/html',$4::jsonb),
            ($5,$6,$7,'B page','html','','',0,'text/html','{}'::jsonb)`,
    [PAGE, A, WA, JSON.stringify({ reads: DECLARED }), B_PAGE, B, WB]
  );
  // A's html-embed source, as `cellInstances.createHtmlCell` stores it, and
  // two text documents that are not pages.
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
     values ($1,$2,$3,'HTML Cell','text','','',0,'text/html','{}'::jsonb),
            ($4,$2,$3,'Notes','text','','',0,'text/markdown','{}'::jsonb),
            ($5,$2,$3,'Plain','text','','',0,'text/plain','{}'::jsonb)`,
    [EMBED, A, WA, NOTE, PLAIN]
  );
  // A's page in A's second space: it declares nothing.
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
     values ($1,$2,$3,'C page','html','','',0,'text/html','{}'::jsonb)`,
    [C_PAGE, A, WC]
  );
  // Boards: a whiteboard view on its document, and one table view on a
  // document (not a board).
  for (const [doc, owner, ws, type] of [
    [BOARD_A, A, WA, "whiteboard"],
    [BOARD_B, B, WB, "whiteboard"],
    [BOARD_C, A, WC, "whiteboard"],
    [TABLE_DOC, A, WA, "table"],
    [BOARD_B_OWN, B, null, "whiteboard"],
  ] as const) {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
       values ($1,$2,$3,'Board doc','whiteboard','','',0,'application/json','{}'::jsonb)`,
      [doc, owner, ws]
    );
    await q(
      `insert into views (id, workspace_id, user_id, type, category, name, document_id)
       values (gen_random_uuid(), $1, $2, $3, 'canvas', 'Board', $4)`,
      [ws, owner, type, doc]
    );
  }
}, 120_000);

describe("a cell that declares its reads", () => {
  const surface = { kind: "cell", typeKey: "cell:pkg:declared" };

  it("an undeclared op (documents.get): 403 FRAME_READ_UNDECLARED, logged refused", async () => {
    const res = await read({
      surface,
      op: "documents.get",
      params: { documentId: PAGE },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
    expect(await lastLog()).toMatchObject({
      surface_kind: "cell",
      surface_key: "cell:pkg:declared",
      op: "documents.get",
      allowed: false,
      declared: true,
      user_id: A,
    });
  });

  it("the declared op with another pinned value: 403", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "person" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
    expect(await lastLog()).toMatchObject({ allowed: false, declared: true });
  });

  it("the declared read: answered as the viewer (another person's deal is not returned), logged allowed", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal", limit: 50 },
    });
    expect(res.status).toBe(200);
    const ids = idsOf(await res.json());
    expect(ids).toContain(D_A);
    expect(ids).not.toContain(D_B);
    expect(ids).not.toContain(P_A);
    expect(await lastLog()).toMatchObject({
      op: "entities.list",
      allowed: true,
      declared: true,
    });
  });
});

describe("an html page that declares its reads (documents.metadata.reads)", () => {
  const surface = { kind: "document", id: PAGE };

  it("an undeclared op: 403, logged as a document surface", async () => {
    const res = await read({
      surface,
      op: "documents.get",
      params: { documentId: PAGE },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
    expect(await lastLog()).toMatchObject({
      surface_kind: "document",
      surface_key: PAGE,
      allowed: false,
      declared: true,
      workspace_id: WA,
    });
  });

  it("the declared read: answered in the page's own space, whatever lens the host names", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WB,
    });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_A]);
    expect(await lastLog()).toMatchObject({
      surface_kind: "document",
      allowed: true,
      workspace_id: WA,
    });
  });

  it("a page the viewer cannot read: 404, nothing logged", async () => {
    const before = await logCount();
    const res = await read({
      surface: { kind: "document", id: B_PAGE },
      op: "entities.list",
      params: { profileSlug: "deal" },
    });
    expect(res.status).toBe(404);
    expect(await logCount()).toBe(before);
  });
});

describe("an html-embed cell's source document (text, mime text/html)", () => {
  it("reads as a page: answered in its own space, logged as a document surface", async () => {
    const res = await read({
      surface: { kind: "document", id: EMBED },
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WB,
    });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_A]);
    expect(await lastLog()).toMatchObject({
      surface_kind: "document",
      surface_key: EMBED,
      allowed: true,
      declared: false,
      workspace_id: WA,
    });
  });

  it("a markdown or plain-text document is not a page: 404, nothing logged", async () => {
    for (const id of [NOTE, PLAIN]) {
      const before = await logCount();
      const res = await read({
        surface: { kind: "document", id },
        op: "entities.list",
        params: { profileSlug: "deal" },
      });
      expect(res.status, id).toBe(404);
      expect(await logCount()).toBe(before);
    }
  });
});

describe("a cell that declares nothing (the default, founder-overridable)", () => {
  it("answered, logged declared=false", async () => {
    const res = await read({
      surface: { kind: "cell", typeKey: "cell:pkg:open" },
      op: "entities.list",
      params: { profileSlug: "person" },
    });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([P_A]);
    expect(await lastLog()).toMatchObject({
      surface_key: "cell:pkg:open",
      allowed: true,
      declared: false,
    });
  });
});

describe("a person's own unsaved draft (a preview)", () => {
  const DRAFT = randomUUID();
  const surface = { kind: "draft", draftId: DRAFT };

  it("answered with the person's access in the host's lens, logged as a draft", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    const ids = idsOf(await res.json());
    expect(ids).toEqual([D_A]);
    expect(await lastLog()).toMatchObject({
      surface_kind: "draft",
      surface_key: DRAFT,
      op: "entities.list",
      allowed: true,
      declared: false,
      user_id: A,
      workspace_id: WA,
    });
  });

  it("another person naming the same draft: 403 FRAME_DRAFT_NOT_YOURS, logged refused", async () => {
    const res = await read(
      { surface, op: "entities.list", params: { profileSlug: "deal" } },
      B
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_DRAFT_NOT_YOURS" });
    expect(await lastLog()).toMatchObject({
      surface_kind: "draft",
      surface_key: DRAFT,
      allowed: false,
      declared: false,
      user_id: B,
    });
  });

  it("the refused claim does not take it: its person still reads", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "person" },
      workspaceId: WA,
    });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([P_A]);
  });

  it("the claim outlives the log: once its person's lines are gone, another person is still refused", async () => {
    const draftId = randomUUID();
    const mine = await read({
      surface: { kind: "draft", draftId },
      op: "entities.list",
      params: { profileSlug: "deal" },
      workspaceId: WA,
    });
    expect(mine.status).toBe(200);
    // What the 30-day retention does to the owner's lines.
    await q(`delete from frame_read_log where surface_key = $1`, [draftId]);
    const theirs = await read(
      {
        surface: { kind: "draft", draftId },
        op: "entities.list",
        params: { profileSlug: "deal" },
      },
      B
    );
    expect(theirs.status).toBe(403);
    expect(await theirs.json()).toMatchObject({
      code: "FRAME_DRAFT_NOT_YOURS",
    });
  });

  it("a draft read in a space the viewer cannot read: 403", async () => {
    const res = await read({
      surface: { kind: "draft", draftId: randomUUID() },
      op: "entities.list",
      workspaceId: WB,
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_SPACE_FORBIDDEN" });
  });
});

describe("refusals before any read", () => {
  it("an op outside the ceiling: 400", async () => {
    const res = await read({
      surface: { kind: "cell", typeKey: "cell:pkg:open" },
      op: "users.list",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNKNOWN_OP" });
  });

  it("an unknown cell: 404", async () => {
    const res = await read({
      surface: { kind: "cell", typeKey: "cell:pkg:nope" },
      op: "entities.list",
    });
    expect(res.status).toBe(404);
  });

  it("a cell read in a space the viewer cannot read: 403", async () => {
    const res = await read({
      surface: { kind: "cell", typeKey: "cell:pkg:open" },
      op: "entities.list",
      workspaceId: WB,
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_SPACE_FORBIDDEN" });
  });
});

describe("a key bound to one space (the key's confinement)", () => {
  const body = {
    surface: { kind: "document", id: C_PAGE },
    op: "entities.list",
    params: { profileSlug: "deal" },
  };

  it("its person, signed in, reads the page of the second space", async () => {
    const res = await read(body);
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_C]);
  });

  it("a key bound to A's first space naming that page: 403 FRAME_SPACE_FORBIDDEN, nothing logged or answered", async () => {
    const before = await logCount();
    const res = await read(body, A, WA);
    expect(res.status).toBe(403);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_SPACE_FORBIDDEN" });
    expect(JSON.stringify(answer)).not.toContain(D_C);
    expect(await logCount()).toBe(before);
  });

  it("the same key reads a page of its own space", async () => {
    const res = await read(
      {
        surface: { kind: "document", id: PAGE },
        op: "entities.list",
        params: { profileSlug: "deal" },
      },
      A,
      WA
    );
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_A]);
  });
});

describe("a declared op missing its required param", () => {
  it("entities.get with no id: 400, not a server error", async () => {
    const res = await read({
      surface: { kind: "cell", typeKey: "cell:pkg:open" },
      op: "entities.get",
      params: {},
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("needs an id");
  });
});

describe("what a space runs, read through the door (the machinery reads)", () => {
  // A's page in A's second space (it declares nothing: answered, logged
  // declared=false). Rules out "the door reads automations or playbooks of a
  // space the viewer is not in", "a space's read lists another space's", and
  // "the answer carries the flow, the trigger's settings or a run's payload".
  const surface = { kind: "document", id: C_PAGE };
  const AUTO_C = randomUUID(); // A's automation in A's second space
  const AUTO_B = randomUUID(); // B's automation in B's space
  const RUN_C = randomUUID();
  const RUN_B = randomUUID();
  const PB_C = randomUUID(); // a playbook homed in A's second space
  const PB_POD = randomUUID(); // a pod-wide playbook
  const PB_B = randomUUID(); // B's playbook in B's space
  const PB_A = randomUUID(); // A's playbook in A's FIRST space: not usable in the second

  beforeAll(async () => {
    const flow = JSON.stringify({
      nodes: [
        { id: "t", type: "trigger", data: {} },
        {
          id: "r",
          type: "playbook_run",
          data: {
            playbookId: PB_C,
            playbookName: "Follow up",
            prompt: "private prompt",
          },
        },
      ],
      edges: [],
    });
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, run_count, success_count, failure_count)
       values ($1,$2,$3,'C rule','event',$4::jsonb,$5::jsonb,'active','{}','{}',27,13,14),
              ($6,$7,$8,'B rule','manual','{}'::jsonb,'{"nodes":[],"edges":[]}'::jsonb,'active','{}','{}',1,1,0)`,
      [
        AUTO_C,
        WC,
        A,
        JSON.stringify({
          eventPattern: "entity.transition.completed",
          secretToken: "s3cret",
        }),
        flow,
        AUTO_B,
        WB,
        B,
      ]
    );
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, status, trigger_payload, started_at)
       values ($1,$2,$3,'failed','{"email":"lead@x.test"}'::jsonb, now()),
              ($4,$5,$6,'completed','{}'::jsonb, now())`,
      [RUN_C, AUTO_C, WC, RUN_B, AUTO_B, WB]
    );
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template)
       values ($1,$2,$3,'C playbook','g'), ($4,null,$3,'Pod playbook','g'),
              ($5,$6,$7,'B playbook','g'), ($8,$9,$3,'A first-space playbook','g')`,
      [PB_C, WC, A, PB_POD, PB_B, WB, B, PB_A, WA]
    );
  });

  it("automations.list: the page space's automations, lean, never another space's", async () => {
    const res = await read({ surface, op: "automations.list", params: {} });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      automations: Array<Record<string, unknown>>;
    };
    const ids = answer.automations.map((a) => a.id);
    expect(ids).toContain(AUTO_C);
    expect(ids).not.toContain(AUTO_B);
    const c = answer.automations.find((a) => a.id === AUTO_C)!;
    expect(c).toMatchObject({
      trigger: { eventPattern: "entity.transition.completed" },
      runsPlaybooks: [{ playbookId: PB_C, playbookName: "Follow up" }],
      runs: { total: 27, succeeded: 13, failed: 14 },
    });
    const wire = JSON.stringify(answer);
    for (const leaked of [
      "s3cret",
      "private prompt",
      "flowDefinition",
      "triggerConfig",
    ])
      expect(wire).not.toContain(leaked);
    expect(await lastLog()).toMatchObject({
      op: "automations.list",
      allowed: true,
      declared: false,
      workspace_id: WC,
    });
  });

  it("automations.runs: its runs without their payload; another person's automation is not answered", async () => {
    const res = await read({
      surface,
      op: "automations.runs",
      params: { automationId: AUTO_C },
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      runs: Array<Record<string, unknown>>;
    };
    expect(answer.runs.map((r) => r.id)).toEqual([RUN_C]);
    expect(answer.runs[0]).toMatchObject({ status: "failed" });
    expect(JSON.stringify(answer)).not.toContain("lead@x.test");

    const other = await read({
      surface,
      op: "automations.runs",
      params: { automationId: AUTO_B },
    });
    expect(other.status).not.toBe(200);
    expect(JSON.stringify(await other.json())).not.toContain(RUN_B);
  });

  it("playbooks.list: the playbooks usable in the page's space (its own, pod-wide), not another space's", async () => {
    const res = await read({ surface, op: "playbooks.list", params: {} });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as {
      playbooks: Array<Record<string, unknown>>;
    };
    const ids = answer.playbooks.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([PB_C, PB_POD]));
    expect(ids).not.toContain(PB_B);
    expect(ids).not.toContain(PB_A);
    expect(JSON.stringify(answer)).not.toContain("goalTemplate");
  });
});

describe("one object of the machinery, read through the door (the per-object engine reads)", () => {
  // A's page in A's second space. Rules out "the door answers an object the
  // viewer cannot read" (B's, in B's space, answered as NOT_FOUND and never
  // carrying its content), "the answer carries a prompt, an address, a
  // trigger's settings, a run's payload or a step's inputs", and "a run's
  // steps come back without their status".
  const surface = { kind: "document", id: C_PAGE };
  const AUTO_C = randomUUID();
  const AUTO_B = randomUUID();
  const RUN_C = randomUUID();
  const RUN_B = randomUUID();
  const PB_C = randomUUID();
  const PB_B = randomUUID();
  const CAP_C = randomUUID();
  const CAP_B = randomUUID();

  beforeAll(async () => {
    const flow = JSON.stringify({
      nodes: [
        {
          id: "t",
          type: "trigger",
          position: { x: 1, y: 2 },
          data: {
            triggerType: "event",
            config: {
              eventPattern: "entity.transition.completed",
              filters: { profileSlug: "deal" },
              secretHeader: "hdr-s3cret",
            },
          },
        },
        {
          id: "w",
          type: "webhook",
          data: { label: "Ping", url: "https://hooks.example/s3cret-url" },
        },
        {
          id: "r",
          type: "playbook_run",
          data: {
            playbookId: PB_C,
            playbookName: "Follow up",
            prompt: "private prompt",
          },
        },
        {
          id: "k",
          type: "command",
          data: {
            label: "Draft",
            commandTitle: "Draft the reply",
            skillTitle: "Writer",
            automationName: "Sub rule",
            verbLabel: "Send",
            capabilityName: "Mail",
            cellKind: "table",
            stepType: "notify",
            outputType: "notification",
            eventType: "deal.won",
            schedule: "0 9 * * 1",
            cronExpression: "0 9 * * 1",
            status: "active",
            duration: "5m",
            prompt: "k-prompt-s3cret",
            config: { prompt: "cfg-s3cret", apiKey: "sk-s3cret" },
          },
        },
        {
          id: "c",
          type: "condition",
          data: {
            label: "Big deal?",
            expression: "amount > 9999-expr-s3cret",
            conditions: [
              { field: "amount", operator: "gt", value: "cond-s3cret" },
              { property: "stage", op: "eq", value: "lit-s3cret" },
            ],
            secretKey: "ck-s3cret",
          },
        },
      ],
      edges: [
        { id: "e1", source: "t", target: "w" },
        { id: "e2", source: "w", target: "r", label: "then" },
      ],
    });
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, state, metadata, run_count, success_count, failure_count)
       values ($1,$2,$3,'Obj C rule','event',$4::jsonb,$5::jsonb,'active','{}','{}',3,2,1),
              ($6,$7,$8,'Obj B rule','manual','{}'::jsonb,'{"nodes":[{"id":"bt","type":"trigger","data":{"label":"B only"}}],"edges":[]}'::jsonb,'active','{}','{}',1,1,0)`,
      [
        AUTO_C,
        WC,
        A,
        JSON.stringify({
          eventPattern: "entity.transition.completed",
          secretToken: "trigger-s3cret",
        }),
        flow,
        AUTO_B,
        WB,
        B,
      ]
    );
    await q(
      `insert into automation_runs (id, automation_id, workspace_id, status, trigger_payload, started_at)
       values ($1,$2,$3,'failed','{"email":"obj-lead@x.test"}'::jsonb, now()),
              ($4,$5,$6,'completed','{}'::jsonb, now())`,
      [RUN_C, AUTO_C, WC, RUN_B, AUTO_B, WB]
    );
    await q(
      `insert into automation_step_runs (run_id, node_id, status, resolved_inputs, output, error_message)
       values ($1,'t','completed','{"in":"step-input-s3cret"}'::jsonb,'{"out":"step-output-s3cret"}'::jsonb,null),
              ($1,'w','failed','{}'::jsonb,'{}'::jsonb,'timed out'),
              ($2,'bt','completed','{}'::jsonb,'{}'::jsonb,null)`,
      [RUN_C, RUN_B]
    );
    const stages = JSON.stringify([
      {
        key: "draft",
        name: "Draft",
        goal: "Write it",
        category: "started",
        subjectStatus: "drafting",
        onApproved: "approved",
        gate: { kind: "human", proposalType: "stage_gate" },
        runner: { role: "writer", computer: "mac", token: "runner-s3cret" },
        criteria: [
          { key: "c1", statement: "Reads well", check: { kind: "judge" } },
        ],
        expectedOutputs: [
          { key: "post", kind: "document", label: "Post", owner: "human" },
        ],
      },
    ]);
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, stages, guidance, runner, subject_profile)
       values ($1,$2,$3,'Obj C playbook','private goal text',$4::jsonb,'[{"ref":"guidance-s3cret"}]'::jsonb,$8::jsonb,$9::jsonb),
              ($5,$6,$7,'Obj B playbook','g','[]'::jsonb,'[]'::jsonb,null,null)`,
      [
        PB_C,
        WC,
        A,
        stages,
        PB_B,
        WB,
        B,
        JSON.stringify([{ agentId: "agent-1", apiKey: "runner-s3cret" }]),
        JSON.stringify({
          profileSlug: "deal",
          activators: [
            {
              on: "enters_status",
              status: "review",
              mode: "propose",
              only: { property: "stage", in: ["a", "b"] },
              unless: { property: "hold", present: true },
              webhookSecret: "act-s3cret",
            },
            { on: "schedule", cron: "0 9 * * 1", timezone: "Europe/Paris" },
          ],
        }),
      ]
    );
    await q(
      `insert into capabilities (id, workspace_id, created_by, name, metadata)
       values ($1,$2,$3,'Obj C capability','{"internal":"cap-s3cret"}'::jsonb),
              ($4,$5,$6,'Obj B capability','{}'::jsonb)`,
      [CAP_C, WC, A, CAP_B, WB, B]
    );
  });

  const get = async (op: string, id: string) => {
    const res = await read({ surface, op, params: { id } });
    return { res, body: await res.json() };
  };
  const NOT_THERE = ["Obj B", "B only", RUN_B];

  it("playbooks.get: the definition with its stages, never the goal template or guidance; another space's is refused", async () => {
    const { res, body } = await get("playbooks.get", PB_C);
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      id: PB_C,
      name: "Obj C playbook",
      stages: [
        {
          key: "draft",
          goal: "Write it",
          criteria: [{ key: "c1", check: "judge" }],
          expectedOutputs: [{ label: "Post", owner: "human" }],
          subjectStatus: "drafting",
          onApproved: "approved",
          gate: { kind: "human", proposalType: "stage_gate" },
          runner: { role: "writer", computer: "mac" },
        },
      ],
      runner: [{ agentId: "agent-1" }],
      activators: [
        {
          on: "enters_status",
          status: "review",
          mode: "propose",
          only: { property: "stage", in: ["a", "b"] },
          unless: { property: "hold" },
        },
        { on: "schedule", cron: "0 9 * * 1", timezone: "Europe/Paris" },
      ],
    });
    const wire = JSON.stringify(body);
    for (const leaked of [
      "private goal text",
      "guidance-s3cret",
      "goalTemplate",
      "s3cret",
    ])
      expect(wire).not.toContain(leaked);
    const other = await get("playbooks.get", PB_B);
    expect(other.res.status).not.toBe(200);
    expect(JSON.stringify(other.body)).not.toContain("Obj B");
  });

  it("automations.get: the flow with the keys a map reads and its recent runs with per-step status; no prompt, address, setting, payload or step input; another space's is refused", async () => {
    const { res, body } = await get("automations.get", AUTO_C);
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      id: AUTO_C,
      trigger: { eventPattern: "entity.transition.completed" },
      runCounts: { total: 3, succeeded: 2, failed: 1 },
      flowCut: false,
    });
    const nodes = body.flowDefinition.nodes as Array<Record<string, unknown>>;
    expect(nodes.map((n) => n.id)).toEqual(["t", "w", "r", "k", "c"]);
    // The labels, structure and status the registry summaries read.
    expect(nodes[3]).toMatchObject({
      data: {
        commandTitle: "Draft the reply",
        skillTitle: "Writer",
        automationName: "Sub rule",
        verbLabel: "Send",
        capabilityName: "Mail",
        cellKind: "table",
        stepType: "notify",
        outputType: "notification",
        eventType: "deal.won",
        schedule: "0 9 * * 1",
        cronExpression: "0 9 * * 1",
        status: "active",
        duration: "5m",
      },
    });
    // A condition keeps its fields and operators, never the compared value
    // or the expression text.
    expect(nodes[4]!.data).toEqual({
      label: "Big deal?",
      conditions: [
        { field: "amount", operator: "gt" },
        { field: "stage", operator: "eq" },
      ],
    });
    expect(JSON.stringify(nodes[3]!.data)).not.toContain("config");
    expect(nodes[0]).toMatchObject({
      data: {
        triggerType: "event",
        config: { filters: { profileSlug: "deal" } },
      },
    });
    expect(nodes[2]).toMatchObject({
      data: { playbookId: PB_C, playbookName: "Follow up" },
    });
    expect(body.flowDefinition.edges).toHaveLength(2);
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]).toMatchObject({
      id: RUN_C,
      status: "failed",
      nodeStatus: { t: "completed", w: "failed" },
    });
    const wire = JSON.stringify(body);
    for (const leaked of [
      "private prompt",
      "s3cret",
      "hooks.example",
      "obj-lead@x.test",
      "position",
      "triggerConfig",
    ])
      expect(wire).not.toContain(leaked);
    const other = await get("automations.get", AUTO_B);
    expect(other.res.status).not.toBe(200);
    for (const t of NOT_THERE)
      expect(JSON.stringify(other.body)).not.toContain(t);
  });

  it("automations.run: the run with each step's status and its error, no payload and no step input or output; another space's is refused", async () => {
    const { res, body } = await get("automations.run", RUN_C);
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      id: RUN_C,
      automationId: AUTO_C,
      status: "failed",
      nodeStatus: { t: "completed", w: "failed" },
    });
    expect(
      (
        body.steps as Array<{ nodeId: string; errorMessage: string | null }>
      ).find((s) => s.nodeId === "w")?.errorMessage
    ).toBe("timed out");
    const wire = JSON.stringify(body);
    for (const leaked of ["obj-lead@x.test", "s3cret", "triggerPayload"])
      expect(wire).not.toContain(leaked);
    const other = await get("automations.run", RUN_B);
    expect(other.res.status).not.toBe(200);
    expect(JSON.stringify(other.body)).not.toContain("bt");
  });

  it("capabilities.get: the capability with its parts, never its metadata; another space's is refused", async () => {
    const { res, body } = await get("capabilities.get", CAP_C);
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      id: CAP_C,
      name: "Obj C capability",
      extends: null,
      addOns: [],
      parts: { connections: [], builtins: [], skills: [] },
    });
    expect(JSON.stringify(body)).not.toContain("cap-s3cret");
    const other = await get("capabilities.get", CAP_B);
    expect(other.res.status).not.toBe(200);
    expect(JSON.stringify(other.body)).not.toContain("Obj B");
  });

  it("an op of this set asked with no id is the frame's 400, not a server error", async () => {
    for (const op of [
      "playbooks.get",
      "automations.get",
      "automations.run",
      "capabilities.get",
    ]) {
      const res = await read({ surface, op, params: {} });
      expect(res.status, op).toBe(400);
    }
  });
});

describe("a pod app's board ({kind: board, documentId})", () => {
  const surface = { kind: "board", documentId: BOARD_A };

  it("a read of the board's set: answered as the viewer, in the board's own space whatever lens the host names, logged board", async () => {
    const res = await read({
      surface,
      op: "entities.list",
      params: { profileSlug: "deal", limit: 50 },
      workspaceId: WB,
    });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_A]);
    expect(await lastLog()).toMatchObject({
      surface_kind: "board",
      surface_key: BOARD_A,
      op: "entities.list",
      allowed: true,
      declared: true,
      workspace_id: WA,
    });
  });

  it("an op outside the board's set (sessions.list): 403 FRAME_READ_UNDECLARED, logged refused", async () => {
    const res = await read({ surface, op: "sessions.list" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
    expect(await lastLog()).toMatchObject({
      surface_kind: "board",
      op: "sessions.list",
      allowed: false,
      declared: true,
    });
  });

  it("an op outside the ceiling: 400", async () => {
    const res = await read({ surface, op: "users.list" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNKNOWN_OP" });
  });

  it("another person's board: 404, nothing logged or answered", async () => {
    const before = await logCount();
    const res = await read({
      surface: { kind: "board", documentId: BOARD_B },
      op: "entities.list",
      params: { profileSlug: "deal" },
    });
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain(D_B);
    expect(await logCount()).toBe(before);
  });

  it("a document whose only view is not a whiteboard: 404", async () => {
    const res = await read({
      surface: { kind: "board", documentId: TABLE_DOC },
      op: "entities.list",
      params: { profileSlug: "deal" },
    });
    expect(res.status).toBe(404);
  });

  it("another person's board, read by its own person: answered (the 404 is the viewer's, not the board's)", async () => {
    const res = await read(
      {
        surface: { kind: "board", documentId: BOARD_B },
        op: "entities.list",
        params: { profileSlug: "deal" },
      },
      B
    );
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_B]);
  });

  it("another person's personal board (no space), or no document at all: 404, nothing logged", async () => {
    for (const documentId of [BOARD_B_OWN, randomUUID()]) {
      const before = await logCount();
      const res = await read({
        surface: { kind: "board", documentId },
        op: "entities.list",
        params: { profileSlug: "deal" },
      });
      expect(res.status, documentId).toBe(404);
      expect(await logCount()).toBe(before);
    }
  });

  it("a key bound to A's first space naming A's board of the second space: 403 FRAME_SPACE_FORBIDDEN, nothing logged", async () => {
    const body = {
      surface: { kind: "board", documentId: BOARD_C },
      op: "entities.list",
      params: { profileSlug: "deal" },
    };
    const signedIn = await read(body);
    expect(signedIn.status).toBe(200);
    expect(idsOf(await signedIn.json())).toEqual([D_C]);
    const before = await logCount();
    const res = await read(body, A, WA);
    expect(res.status).toBe(403);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_SPACE_FORBIDDEN" });
    expect(JSON.stringify(answer)).not.toContain(D_C);
    expect(await logCount()).toBe(before);
  });
});

describe("a proposed cell in review ({kind: proposal, proposalId})", () => {
  const P_DECL = randomUUID(); // pending cell/define in A's space, declares deal reads
  const P_GET = randomUUID(); // pending cell/define in A's space, declares entities.get
  const P_OPEN = randomUUID(); // pending cell/define in A's space, declares nothing
  const P_B = randomUUID(); // pending cell/define in B's space: A may not see it
  const P_B_POD = randomUUID(); // B's pending pod-wide cell/define: A may not see it
  const P_DONE = randomUUID(); // approved cell/define in A's space
  const P_ENTITY = randomUUID(); // pending entity/create in A's space
  const P_A_POD = randomUUID(); // A's pending pod-wide cell/define: A sees it as its proposer

  const cell = (reads?: unknown) => ({
    data: {
      name: "Candidate",
      rendererSource: "export default () => null",
      ...(reads === undefined ? {} : { reads }),
    },
  });

  beforeAll(async () => {
    const getReads = [{ op: "entities.get" }];
    const podWide = { ...cell(DECLARED), sourceId: B };
    const entityData = { data: { reads: DECLARED } };
    for (const [id, by, ws, target, type, status, data] of [
      [P_DECL, A, WA, "cell", "define", "pending", cell(DECLARED)],
      [P_GET, A, WA, "cell", "define", "pending", cell(getReads)],
      [P_OPEN, A, WA, "cell", "define", "pending", cell()],
      [P_B, B, WB, "cell", "define", "pending", cell(DECLARED)],
      [P_B_POD, B, null, "cell", "define", "pending", podWide],
      [P_DONE, A, WA, "cell", "define", "approved", cell(DECLARED)],
      [P_ENTITY, A, WA, "entity", "create", "pending", entityData],
      [
        P_A_POD,
        A,
        null,
        "cell",
        "define",
        "pending",
        { ...cell(DECLARED), sourceId: A },
      ],
    ] as const) {
      await q(
        `insert into proposals (id, created_by, status, workspace_id, target_type, target_id, proposal_type, data)
         values ($1,$2,$3,$4,$5,'candidate',$6,$7::jsonb)`,
        [id, by, status, ws, target, type, JSON.stringify(data)]
      );
    }
  });

  it("an op its payload does not declare (documents.get): 403 FRAME_READ_UNDECLARED, logged proposal refused", async () => {
    const res = await read({
      surface: { kind: "proposal", proposalId: P_DECL },
      op: "documents.get",
      params: { documentId: PAGE },
    });
    expect(res.status).toBe(403);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
    expect(JSON.stringify(answer)).not.toContain("Page");
    expect(await lastLog()).toMatchObject({
      surface_kind: "proposal",
      surface_key: P_DECL,
      op: "documents.get",
      allowed: false,
      declared: true,
      user_id: A,
      workspace_id: WA,
    });
  });

  it("the declared op with another pinned value: 403", async () => {
    const res = await read({
      surface: { kind: "proposal", proposalId: P_DECL },
      op: "entities.list",
      params: { profileSlug: "person" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
  });

  it("the declared read, the viewer opted in: answered as the viewer, in the proposal's own space whatever lens the host names", async () => {
    const res = await read({
      surface: { kind: "proposal", proposalId: P_DECL },
      op: "entities.list",
      params: { profileSlug: "deal", limit: 50 },
      workspaceId: WC,
      withMyData: true,
    });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_A]);
    expect(await lastLog()).toMatchObject({
      surface_kind: "proposal",
      op: "entities.list",
      allowed: true,
      declared: true,
      workspace_id: WA,
    });
  });

  it("a declared op of something the viewer may not read is not answered (declared is not allowed)", async () => {
    const own = await read({
      surface: { kind: "proposal", proposalId: P_GET },
      op: "entities.get",
      params: { id: D_A },
      withMyData: true,
    });
    expect(own.status).toBe(200);
    expect(JSON.stringify(await own.json())).toContain(D_A);
    const res = await read({
      surface: { kind: "proposal", proposalId: P_GET },
      op: "entities.get",
      params: { id: D_B },
      withMyData: true,
    });
    expect(res.status).not.toBe(200);
    const answer = (await res.json()) as Record<string, unknown>;
    expect(answer.id).toBeUndefined();
    expect(answer.title).toBeUndefined();
  });

  it("a candidate that declares NO reads reads nothing: 403, logged declared=false", async () => {
    const res = await read({
      surface: { kind: "proposal", proposalId: P_OPEN },
      op: "entities.list",
      params: { profileSlug: "deal" },
    });
    expect(res.status).toBe(403);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
    expect(JSON.stringify(answer)).not.toContain(D_A);
    expect(await lastLog()).toMatchObject({
      surface_kind: "proposal",
      surface_key: P_OPEN,
      allowed: false,
      declared: false,
    });
  });

  it("a proposal the viewer may not see, a decided one, another kind, or none: 404, nothing logged or answered", async () => {
    for (const proposalId of [P_B, P_B_POD, P_DONE, P_ENTITY, randomUUID()]) {
      const before = await logCount();
      const res = await read({
        surface: { kind: "proposal", proposalId },
        op: "entities.list",
        params: { profileSlug: "deal" },
      });
      expect(res.status, proposalId).toBe(404);
      const answer = JSON.stringify(await res.json());
      expect(answer).not.toContain(D_A);
      expect(answer).not.toContain(D_B);
      expect(await logCount()).toBe(before);
    }
  });

  it("B's own proposal, read by B: answered in B's space (the 404 is the viewer's)", async () => {
    const res = await read(
      {
        surface: { kind: "proposal", proposalId: P_B },
        op: "entities.list",
        params: { profileSlug: "deal" },
        withMyData: true,
      },
      B
    );
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_B]);
  });

  it("without the viewer's opt-in, the DECLARED read is refused: 403 FRAME_READ_REVIEW_SAMPLE_ONLY, logged refused, no row", async () => {
    for (const optIn of [{}, { withMyData: false }]) {
      const before = await logCount();
      const res = await read({
        surface: { kind: "proposal", proposalId: P_DECL },
        op: "entities.list",
        params: { profileSlug: "deal", limit: 50 },
        ...optIn,
      });
      expect(res.status, JSON.stringify(optIn)).toBe(403);
      const answer = await res.json();
      expect(answer).toMatchObject({ code: "FRAME_READ_REVIEW_SAMPLE_ONLY" });
      expect(JSON.stringify(answer)).not.toContain(D_A);
      expect(await logCount()).toBe(before + 1);
      expect(await lastLog()).toMatchObject({
        surface_kind: "proposal",
        surface_key: P_DECL,
        op: "entities.list",
        allowed: false,
        declared: true,
        user_id: A,
        workspace_id: WA,
      });
    }
  });

  it('only the boolean true opts in: a look-alike ("true", 1) is a 400, nothing logged or answered', async () => {
    for (const withMyData of ["true", 1]) {
      const before = await logCount();
      const res = await read({
        surface: { kind: "proposal", proposalId: P_DECL },
        op: "entities.list",
        params: { profileSlug: "deal" },
        withMyData,
      });
      expect(res.status, String(withMyData)).toBe(400);
      expect(JSON.stringify(await res.json())).not.toContain(D_A);
      expect(await logCount()).toBe(before);
    }
  });

  it("the opt-in never widens the declaration: an undeclared op with it is still 403 FRAME_READ_UNDECLARED", async () => {
    const res = await read({
      surface: { kind: "proposal", proposalId: P_DECL },
      op: "documents.get",
      params: { documentId: PAGE },
      withMyData: true,
    });
    expect(res.status).toBe(403);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_READ_UNDECLARED" });
    expect(JSON.stringify(answer)).not.toContain("Page");
  });

  it("a stored cell ignores the flag: its declared read is answered without it, and with withMyData false", async () => {
    for (const optIn of [{}, { withMyData: false }]) {
      const res = await read({
        surface: { kind: "cell", typeKey: "cell:pkg:declared" },
        op: "entities.list",
        params: { profileSlug: "deal", limit: 50 },
        workspaceId: WA,
        ...optIn,
      });
      expect(res.status, JSON.stringify(optIn)).toBe(200);
      expect(idsOf(await res.json())).toEqual([D_A]);
    }
  });

  it("the viewer's own pod-wide proposal is visible through the projected data.sourceId: answered in the host's lens", async () => {
    const res = await read({
      surface: { kind: "proposal", proposalId: P_A_POD },
      op: "entities.list",
      params: { profileSlug: "deal", limit: 50 },
      workspaceId: WA,
      withMyData: true,
    });
    expect(res.status).toBe(200);
    expect(idsOf(await res.json())).toEqual([D_A]);
  });

  it("one read loads the proposal ONCE and never its whole payload (the cell source)", async () => {
    const client = h.client as unknown as {
      query: (...args: unknown[]) => Promise<unknown>;
    };
    const original = client.query.bind(client);
    const seen: Array<{ sql: string; params: unknown[] }> = [];
    const spy = vi.spyOn(client, "query").mockImplementation((...args) => {
      seen.push({
        sql: String(args[0]),
        params: Array.isArray(args[1]) ? args[1] : [],
      });
      return original(...args);
    });
    try {
      const res = await read({
        surface: { kind: "proposal", proposalId: P_DECL },
        op: "entities.list",
        params: { profileSlug: "deal", limit: 50 },
        withMyData: true,
      });
      expect(res.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    // The reads of THIS proposal: the proposals table, its id bound.
    const proposalReads = seen
      .filter(
        (s) => /\bfrom\s+"proposals"/i.test(s.sql) && s.params.includes(P_DECL)
      )
      .map((s) => s.sql);
    expect(seen.length, "the spy sees the door's queries").toBeGreaterThan(2);
    expect(proposalReads, proposalReads.join("\n---\n")).toHaveLength(1);
    // The whole payload is a bare `"data"` column; the projection reads
    // `"data" ->> 'sourceId'` and `"data" -> 'data' -> 'reads'` only.
    expect(proposalReads[0]).toMatch(/"data"\s*->>\s*'sourceId'/);
    expect(proposalReads[0]).toMatch(/"data"\s*->\s*'data'\s*->\s*'reads'/);
    expect(proposalReads[0]!.replace(/"data"\s*->>?/g, "")).not.toMatch(
      /"data"/
    );
  });

  it("a key bound to another space: 403 FRAME_SPACE_FORBIDDEN, nothing logged", async () => {
    const before = await logCount();
    const res = await read(
      {
        surface: { kind: "proposal", proposalId: P_DECL },
        op: "entities.list",
        params: { profileSlug: "deal" },
      },
      A,
      WC
    );
    expect(res.status).toBe(403);
    const answer = await res.json();
    expect(answer).toMatchObject({ code: "FRAME_SPACE_FORBIDDEN" });
    expect(JSON.stringify(answer)).not.toContain(D_A);
    expect(await logCount()).toBe(before);
  });
});
