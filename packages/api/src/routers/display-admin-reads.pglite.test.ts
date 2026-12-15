/**
 * Pod admin › Display reads, on PGlite through the REAL routers:
 * `views.adminList` (every view of the pod, every space) and
 * `documents.adminListPages` (HTML pages + documents attached as a surface).
 *
 * Pinned: a pod admin reads views of a space they hold no seat in and
 * another person's pod-wide view (what `views.list` never shows them); a
 * member who is not a pod admin is refused; rows are lean (only
 * `config.render` of the config); `typeCounts` is the whole pod whatever the
 * filter; the filters are WHERE clauses before the page; a page is an HTML
 * document OR an attached one, never a plain document or a deleted page;
 * `type` and `attached` narrow that set, never widen it. Display opened in a
 * space or a project (founder, 15 Dec 2026): `projectId` lists what lives in
 * the project's spaces the viewer reads (the rule Data and Engine read a
 * project with), `layoutCounts` follow the place asked, and the answer
 * names those spaces (`projectSpaceIds`) for the lists the page filters
 * itself.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

// The pod-admin gate is pinned in its own tests; here one admin passes it.
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => userId === "pod-admin-1"),
}));

vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { viewsRouter } from "./views.js";
import { documentsRouter } from "./documents.js";

const ADMIN = "pod-admin-1";
const MEMBER = "member-1";
const W_OTHER = randomUUID(); // a space the admin holds no seat in
const W_MINE = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

let minute = 0;
async function view(
  name: string,
  type: string,
  workspaceId: string | null,
  owner: string,
  config: unknown = {}
): Promise<string> {
  const id = randomUUID();
  minute += 1;
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category, scope_profile_ids, query, config, metadata, updated_at)
     values ($1, $2, $3, $4, $5, 'structured', '{}'::uuid[], '{}'::jsonb, $6::jsonb, '{}'::jsonb, now() + ($7 || ' minutes')::interval)`,
    [id, workspaceId, owner, name, type, JSON.stringify(config), minute]
  );
  return id;
}

async function document(
  title: string,
  type: string,
  workspaceId: string | null,
  opts: { deleted?: boolean } = {}
): Promise<string> {
  const id = randomUUID();
  minute += 1;
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, size, current_version, last_saved_version, content_revision, deleted_at, updated_at)
     values ($1, $2, $3, $4, $5, 0, 1, 0, 1, $6, now() + ($7 || ' minutes')::interval)`,
    [
      id,
      MEMBER,
      workspaceId,
      title,
      type,
      opts.deleted ? new Date() : null,
      minute,
    ]
  );
  return id;
}

/** `documentId` is the link's raw `to_id` text: a test may pass a malformed one. */
async function attach(documentId: string): Promise<void> {
  await q(
    `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata)
     values ($1, null, 'entity', $2, 'document', $3, 'attaches', '{}'::jsonb)`,
    [randomUUID(), randomUUID(), documentId]
  );
}

const V: Record<string, string> = {};
const D: Record<string, string> = {};

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  for (const [id, name] of [
    [W_OTHER, "Sales"],
    [W_MINE, "Builder"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [id, name, MEMBER]
    );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), W_MINE, ADMIN]
  );

  V.board = await view("Pipeline board", "kanban", W_OTHER, MEMBER, {
    render: { rendererRef: "cell:synap:board" },
    hiddenColumns: ["secret"],
  });
  V.wb = await view("Launch whiteboard", "whiteboard", W_OTHER, MEMBER);
  V.podwide = await view("Someone's home", "bento", null, MEMBER);
  V.mine = await view("100% done", "table", W_MINE, ADMIN);

  D.html = await document("Launch page", "html", W_OTHER);
  D.attached = await document("Brief", "markdown", W_MINE);
  await attach(D.attached);
  await attach(D.attached);
  D.both = await document("Cover", "html", null);
  await attach(D.both);
  D.plain = await document("Notes", "markdown", W_OTHER);
  D.gone = await document("Old page", "html", W_OTHER, { deleted: true });
  // `links.to_id` is plain text: a non-canonical one (casts to NULL) must not
  // empty the "not attached" answer (a NULL in a NOT IN list would).
  await attach("not-a-uuid");
});

const caller = (userId: string) => ({
  views: viewsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as never),
  documents: documentsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as never),
});

type ViewsPage = {
  items: Array<Record<string, unknown> & { id: string }>;
  projectSpaceIds: string[] | null;
  total: number;
  typeCounts: Array<{ type: string; count: number }>;
  layoutCounts: Array<{ type: string; render: unknown; count: number }>;
};
const listViews = (input: Record<string, unknown> = {}) =>
  caller(ADMIN).views.adminList(input as never) as Promise<ViewsPage>;

type PagesPage = {
  items: Array<{ id: string; attachedCount: number; type: string }>;
  total: number;
};
const listPages = (input: Record<string, unknown> = {}) =>
  caller(ADMIN).documents.adminListPages(input as never) as Promise<PagesPage>;

describe("views.adminList", () => {
  it("a pod admin reads every space's views and other people's pod-wide views", async () => {
    const page = await listViews();
    expect(new Set(page.items.map((v) => v.id))).toEqual(
      new Set([V.board, V.wb, V.podwide, V.mine])
    );
    expect(page.total).toBe(4);
    // Newest first.
    expect(page.items[0]!.id).toBe(V.mine);
  });

  it("refuses a member who is not a pod admin", async () => {
    await expect(caller(MEMBER).views.adminList({} as never)).rejects.toThrow(
      /Pod admin access required/
    );
  });

  it("a row is lean: its space's name and config.render, never the whole config", async () => {
    const page = await listViews();
    const board = page.items.find((v) => v.id === V.board)!;
    expect(Object.keys(board).sort()).toEqual(
      [
        "id",
        "name",
        "render",
        "type",
        "updatedAt",
        "workspaceId",
        "workspaceName",
      ].sort()
    );
    expect(board.render).toEqual({ rendererRef: "cell:synap:board" });
    expect(board.workspaceName).toBe("Sales");
    const podwide = page.items.find((v) => v.id === V.podwide)!;
    expect(podwide.workspaceId).toBeNull();
    expect(podwide.render).toBeNull();
  });

  it("filters before the page; typeCounts stay the whole pod", async () => {
    const wb = await listViews({ types: ["whiteboard", "bento"] });
    expect(new Set(wb.items.map((v) => v.id))).toEqual(
      new Set([V.wb, V.podwide])
    );
    expect(wb.total).toBe(2);
    expect(
      Object.fromEntries(wb.typeCounts.map((c) => [c.type, c.count]))
    ).toEqual({ kanban: 1, whiteboard: 1, bento: 1, table: 1 });

    expect(
      (await listViews({ workspaceId: null })).items.map((v) => v.id)
    ).toEqual([V.podwide]);
    expect(
      (await listViews({ workspaceId: W_OTHER })).items.map((v) => v.id).sort()
    ).toEqual([V.board, V.wb].sort());
    // A typed "%" is a character, not a wildcard.
    expect(
      (await listViews({ search: "100%" })).items.map((v) => v.id)
    ).toEqual([V.mine]);
    expect((await listViews({ search: "%" })).total).toBe(1);

    const paged = await listViews({ limit: 1, offset: 1 });
    expect(paged.items).toHaveLength(1);
    expect(paged.total).toBe(4);
  });

  it("layoutCounts group by layout AND bound renderer; layouts filter by both", async () => {
    const page = await listViews({ limit: 1 });
    const key = (c: { type: string; render: unknown }) =>
      `${c.type} ${JSON.stringify(c.render)}`;
    expect(
      Object.fromEntries(page.layoutCounts.map((c) => [key(c), c.count]))
    ).toEqual({
      'kanban {"rendererRef":"cell:synap:board"}': 1,
      "whiteboard null": 1,
      "bento null": 1,
      "table null": 1,
    });
    const ids = async (layouts: { type: string; render: unknown }[]) =>
      (await listViews({ layouts })).items.map((v) => v.id).sort();
    // The board is a kanban WITH a bound renderer: the pair, not the layout.
    expect(await ids([{ type: "kanban", render: null }])).toEqual([]);
    expect(
      await ids([
        { type: "kanban", render: { rendererRef: "cell:synap:board" } },
        { type: "bento", render: null },
      ])
    ).toEqual([V.board, V.podwide].sort());
    expect((await listViews({ layouts: [] })).total).toBe(0);
  });
});

describe("documents.adminListPages", () => {
  it("lists HTML pages and attached documents, never a plain or deleted one", async () => {
    const page = await listPages();
    expect(new Set(page.items.map((d) => d.id))).toEqual(
      new Set([D.html, D.attached, D.both])
    );
    expect(page.total).toBe(3);
    const counts = Object.fromEntries(
      page.items.map((d) => [d.id, d.attachedCount])
    );
    expect(counts).toEqual({ [D.html]: 0, [D.attached]: 2, [D.both]: 1 });
  });

  it("refuses a member who is not a pod admin", async () => {
    await expect(
      caller(MEMBER).documents.adminListPages({} as never)
    ).rejects.toThrow(/Pod admin access required/);
  });

  it("type, attached, space and search narrow before the page", async () => {
    const ids = async (input: Record<string, unknown>) =>
      (await listPages(input)).items.map((d) => d.id).sort();
    expect(await ids({ type: "html" })).toEqual([D.html, D.both].sort());
    expect(await ids({ type: "document" })).toEqual([D.attached]);
    expect(await ids({ attached: true })).toEqual([D.attached, D.both].sort());
    expect(await ids({ attached: false })).toEqual([D.html]);
    expect(await ids({ type: "html", attached: true })).toEqual([D.both]);
    expect(
      (await listPages({ workspaceId: null })).items.map((d) => d.id)
    ).toEqual([D.both]);
    expect(
      (await listPages({ search: "laun" })).items.map((d) => d.id)
    ).toEqual([D.html]);
  });
});

describe("views.adminList { hideEmptyAutoBoards } (the Home picker's list)", () => {
  const W_AUTO = randomUUID();
  const AUTO: Record<string, string> = {};

  async function board(
    key: string,
    opts: { edited?: boolean; blocks?: unknown[]; scoped?: boolean }
  ) {
    const id = randomUUID();
    AUTO[key] = id;
    await q(
      `insert into views (id, workspace_id, user_id, name, type, category, scope_profile_ids, query, config, metadata, created_at, updated_at)
       values ($1, $2, $3, $4, 'bento', 'structured', '{}'::uuid[], '{}'::jsonb, $5::jsonb, $6::jsonb, now(), now() + ($7 || ' minutes')::interval)`,
      [
        id,
        W_AUTO,
        MEMBER,
        key,
        JSON.stringify({ blocks: opts.blocks ?? [] }),
        JSON.stringify(opts.scoped === false ? {} : { scopedSurface: "true" }),
        opts.edited ? "5" : "0",
      ]
    );
  }

  beforeAll(async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Auto',$2,'{}'::jsonb)`,
      [W_AUTO, MEMBER]
    );
    await board("auto-empty", {});
    await board("auto-edited-empty", { edited: true });
    await board("auto-with-blocks", { blocks: [{ id: "b1" }] });
    await board("hand-made-empty", { scoped: false });
  });

  const ids = async (input: Record<string, unknown>) =>
    (await listViews({ workspaceId: W_AUTO, ...input })).items
      .map((v) => v.id)
      .sort();

  it("an empty, never-edited auto-made board is absent; an edited one, one with blocks and a hand-made one stay", async () => {
    expect(await ids({ hideEmptyAutoBoards: true })).toEqual(
      [
        AUTO["auto-edited-empty"],
        AUTO["auto-with-blocks"],
        AUTO["hand-made-empty"],
      ]
        .map((x) => x!)
        .sort()
    );
    const page = await listViews({
      workspaceId: W_AUTO,
      hideEmptyAutoBoards: true,
    });
    expect(page.total).toBe(3);
  });

  it("without the flag the admin's tidy-up list keeps every row", async () => {
    expect(await ids({})).toContain(AUTO["auto-empty"]);
    expect((await listViews({ workspaceId: W_AUTO })).total).toBe(4);
  });
});

describe("Display opened in a project: views, pages and the project's spaces", () => {
  const W_OPS = randomUUID(); // a space the admin reads, used by the project
  const W_HIDDEN = randomUUID(); // used by the project, the admin holds no seat
  const W_OUTSIDE = randomUUID(); // the admin reads it, the project does not use it
  const PROJECT = randomUUID();
  const P: Record<string, string> = {};

  beforeAll(async () => {
    for (const [id, name] of [
      [W_OPS, "Ops"],
      [W_HIDDEN, "Hidden"],
      [W_OUTSIDE, "Outside"],
    ])
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
        [id, name, MEMBER]
      );
    for (const ws of [W_OPS, W_OUTSIDE])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
        [randomUUID(), ws, ADMIN]
      );
    // Homed in the admin's own space, using Ops and the hidden space.
    await q(
      `insert into projects (id, workspace_id, user_id, name) values ($1,$2,$3,'Launch')`,
      [PROJECT, W_MINE, ADMIN]
    );
    for (const ws of [W_OPS, W_HIDDEN])
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata)
         values ($1,'project',$2,'workspace',$3,'uses','{}'::jsonb)`,
        [randomUUID(), PROJECT, ws]
      );
    P.opsView = await view("Ops board", "kanban", W_OPS, MEMBER);
    P.hiddenView = await view("Hidden board", "kanban", W_HIDDEN, MEMBER);
    P.outsideView = await view("Outside board", "graph", W_OUTSIDE, MEMBER);
    P.opsPage = await document("Ops page", "html", W_OPS);
    P.hiddenPage = await document("Hidden page", "html", W_HIDDEN);
    P.outsidePage = await document("Outside page", "html", W_OUTSIDE);
  });

  it("views.adminList { projectId } names the project's spaces the viewer reads, its home first", async () => {
    const page = await listViews({ projectId: PROJECT, limit: 1 });
    expect(page.projectSpaceIds).toEqual([W_MINE, W_OPS]);
    // No project asked: none named.
    expect((await listViews({ limit: 1 })).projectSpaceIds).toBeNull();
    expect(
      (await listViews({ workspaceId: W_OPS, projectId: PROJECT }))
        .projectSpaceIds
    ).toBeNull();
  });

  it("views.adminList { projectId } lists the views of those spaces only", async () => {
    const page = await listViews({ projectId: PROJECT, limit: 100 });
    expect(new Set(page.items.map((v) => v.id))).toEqual(
      new Set([V.mine, P.opsView])
    );
    expect(page.total).toBe(2);
    // A space named outright wins over the project.
    expect(
      (
        await listViews({ projectId: PROJECT, workspaceId: W_OUTSIDE })
      ).items.map((v) => v.id)
    ).toEqual([P.outsideView]);
    // A project the viewer cannot see lists nothing, never the whole pod.
    expect((await listViews({ projectId: randomUUID() })).total).toBe(0);
  });

  it("layoutCounts follow the place asked: a space's, a project's, the pod's", async () => {
    // Per layout, summed over bound renderers (the board has one).
    const counts = async (input: Record<string, unknown>) => {
      const out: Record<string, number> = {};
      for (const c of (await listViews({ limit: 1, ...input })).layoutCounts)
        out[c.type] = (out[c.type] ?? 0) + c.count;
      return out;
    };
    expect(await counts({ projectId: PROJECT })).toEqual({
      table: 1,
      kanban: 1,
    });
    expect(await counts({ workspaceId: W_OUTSIDE })).toEqual({ graph: 1 });
    const pod = await counts({});
    expect(pod.graph).toBe(1);
    expect(pod.kanban).toBeGreaterThanOrEqual(3);
  });

  it("documents.adminListPages { projectId } lists the pages of those spaces only", async () => {
    const page = await listPages({ projectId: PROJECT, limit: 100 });
    expect(new Set(page.items.map((d) => d.id))).toEqual(
      new Set([D.attached, P.opsPage])
    );
    expect(page.total).toBe(2);
    expect((await listPages({ projectId: randomUUID() })).total).toBe(0);
  });
});
