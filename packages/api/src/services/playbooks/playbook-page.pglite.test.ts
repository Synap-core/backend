/**
 * A playbook's own page travels (`playbook-page.ts`): the real export, the
 * real package door, the real install and the real attach store, on PGlite.
 *
 * Not seen here: the catalog and the control plane (each has its own copy of
 * the definition's fields), and how a host draws the page.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init() {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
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

// The database package reads its own `client-pg`, which a mock of the
// package's `db` export does not reach.
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: vi.fn(),
}));
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
// No catalog here: the preview reads the filed body.
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));

import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";
import { PackageApplySchema } from "../../routers/hub-protocol/rest/packages.js";
import { findHomePlaybook } from "../focus-sessions/import-run-made.js";
import { applyPackagePostWorkspace } from "../package-apply-post-workspace.js";
import { previewSpaceTemplateUpdate } from "../package-updates/space-update-preview.js";
import { replaceDetailCellLook } from "../surfaces/attach.js";
import { workspaceToPackageDefinition } from "../workspace-to-package-definition.js";
import { applyPlaybookPages } from "./playbook-page.js";

const PERSON = randomUUID();
const SLUG = "make-things";
const CODE = "export default function Page() { return null; }";

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

async function newSpace(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
    [id, `ws-${id}`, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, PERSON]
  );
  return id;
}

/** A package as the Hub door reads it, then its second layer applied. */
async function install(ws: string, definition: Record<string, unknown>) {
  const body = PackageApplySchema.parse({
    ...definition,
    _meta: { slug: SLUG, version: "1" },
  });
  return applyPackagePostWorkspace({
    workspaceId: ws,
    userId: PERSON,
    body: body as never,
  });
}

const START = {
  name: "Make a thing",
  key: "make-a-thing",
  goalTemplate: "Make it",
  page: `cell:${SLUG}:start`,
};
const cell = (key: string) => ({ key, name: key, code: CODE });
const V1 = { playbooks: [START], cells: [cell("start")] };
const V2 = {
  playbooks: [{ ...START, page: `cell:${SLUG}:second` }],
  cells: [cell("start"), cell("second")],
};

/** A later version of V1, without the page. */
const DROPPED = { ...V1, playbooks: [{ ...START, page: undefined }] };

async function playbookIn(ws: string): Promise<string> {
  const rows = await q<{ id: string }>(
    `select id from playbooks where workspace_id = $1`,
    [ws]
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

/** The cells attached as the playbook's own page. */
async function pagesOf(playbookId: string): Promise<string[]> {
  return (
    await q<{ cell_type: string }>(
      `select c.cell_type from links l join cell_instances c on c.id::text = l.to_id
        where l.from_type = 'playbook' and l.from_id = $1
          and l.link_type = 'attaches' and l.metadata->>'slot' = 'detail'`,
      [playbookId]
    )
  ).map((r) => r.cell_type);
}

/** The page the template is on record for having given. */
const given = async (playbookId: string) =>
  (
    await q<{ page: string | null }>(
      `select metadata #>> '{marketSource,page}' as page from playbooks where id = $1`,
      [playbookId]
    )
  )[0]!.page;

const attachedIds = (playbookId: string) =>
  q<{ to_id: string }>(
    `select to_id from links where from_id = $1 and link_type = 'attaches'`,
    [playbookId]
  );

const choose = (ws: string, playbookId: string, cellKey: string | null) =>
  replaceDetailCellLook({
    anchor: { kind: "playbook", id: playbookId },
    cellKey,
    workspaceId: ws,
    ownerUserId: PERSON,
  });

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  // The upserts name these; the tables' DDL may not carry them.
  await h.client!.exec(
    `create unique index if not exists links_edge_t on links (from_type, from_id, to_type, to_id, link_type) where state = 'active';
     create unique index if not exists widget_key_t on widget_definitions (type_key, workspace_id);`
  );
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    `${PERSON}@x.test`,
  ]);
});

describe("a playbook's page travels", () => {
  it("export then install: the playbook opens on its page in the other space, also when an AI made the cell", async () => {
    const from = await newSpace();
    const id = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor) values ($1,$2,$3,'Make a thing','Make it','active','is-agent')`,
      [id, from, PERSON]
    );
    // Stored as `synap_create_cell` stores one: `category: installed`.
    for (const key of ["generated:start", "generated:unused"])
      await q(
        `insert into widget_definitions (id, type_key, workspace_id, name, category, renderer_type, renderer_source, is_active) values ($1,$2,$3,'Start','installed','frame',$4,true)`,
        [randomUUID(), key, from, CODE]
      );
    await choose(from, id, "generated:start");

    const exported = await workspaceToPackageDefinition({
      workspaceId: from,
      userId: PERSON,
    });
    expect(exported.playbooks?.map((p) => p.page)).toEqual([
      `cell:${exported._meta!.slug}:generated:start`,
    ]);
    expect(exported.cells?.map((c) => c.key)).toEqual(["generated:start"]);

    const to = await newSpace();
    const done = await applyPackagePostWorkspace({
      workspaceId: to,
      userId: PERSON,
      body: PackageApplySchema.parse(exported) as never,
    });
    expect(done.playbookPages).toEqual([
      { name: "Make a thing", status: "set" },
    ]);
    expect(await pagesOf(await playbookIn(to))).toEqual([
      `cell:${exported._meta!.slug}:generated:start`,
    ]);
  });

  it("a page made of another package's cell is not exported, and the playbook still is", async () => {
    const ws = await newSpace();
    await install(ws, V1);
    const exported = await workspaceToPackageDefinition({
      workspaceId: ws,
      userId: PERSON,
    });
    expect(exported.playbooks).toHaveLength(1);
    expect(exported.playbooks![0]).not.toHaveProperty("page");
    expect(exported.cells).toBeUndefined();
  });

  it("a second install changes nothing; an update that brings another page replaces the template's own", async () => {
    const ws = await newSpace();
    await install(ws, V1);
    const id = await playbookIn(ws);
    const first = await attachedIds(id);
    expect(first).toHaveLength(1);
    expect((await install(ws, V1)).playbookPages).toEqual([
      { name: START.name, status: "same" },
    ]);
    expect(await attachedIds(id)).toEqual(first);
    expect((await install(ws, V2)).playbookPages).toEqual([
      { name: START.name, status: "replaced" },
    ]);
    expect(await pagesOf(id)).toEqual([`cell:${SLUG}:second`]);
  });

  it("an update never replaces the page a person chose", async () => {
    const ws = await newSpace();
    await install(ws, V1);
    const id = await playbookIn(ws);
    await choose(ws, id, "theirs");
    expect((await install(ws, V2)).playbookPages).toEqual([
      { name: START.name, status: "kept" },
    ]);
    expect(await pagesOf(id)).toEqual(["theirs"]);
  });

  it("a page they took off stays off", async () => {
    const ws = await newSpace();
    await install(ws, V1);
    const id = await playbookIn(ws);
    await choose(ws, id, null);
    await install(ws, V1);
    await install(ws, V2);
    expect(await pagesOf(id)).toEqual([]);
  });

  it("a version that drops the page takes it back, the preview says so, and a later one brings it again", async () => {
    const ws = await newSpace();
    await install(ws, V1);
    const id = await playbookIn(ws);
    const { changes, unread } = await previewSpaceTemplateUpdate({
      userId: PERSON,
      workspaceId: ws,
      slug: SLUG,
      installedVersion: "1",
      targetVersion: "2",
      body: DROPPED,
    });
    expect(unread).toBeUndefined();
    expect(changes!.playbooksUpdated).toEqual([
      { name: START.name, fields: ["page"] },
    ]);
    expect((await install(ws, DROPPED)).playbookPages).toEqual([
      { name: START.name, status: "taken-back" },
    ]);
    expect(await pagesOf(id)).toEqual([]);
    expect(await given(id)).toBeNull();
    expect(await install(ws, DROPPED)).not.toHaveProperty("playbookPages");
    expect((await install(ws, V1)).playbookPages).toEqual([
      { name: START.name, status: "set" },
    ]);
    expect(await pagesOf(id)).toEqual([`cell:${SLUG}:start`]);
  });

  it("a version that drops the page leaves the one a person chose, and forgets what it gave", async () => {
    const ws = await newSpace();
    await install(ws, V1);
    const id = await playbookIn(ws);
    await choose(ws, id, "theirs");
    expect((await install(ws, DROPPED)).playbookPages).toEqual([
      { name: START.name, status: "kept" },
    ]);
    expect(await pagesOf(id)).toEqual(["theirs"]);
    expect(await given(id)).toBeNull();
  });

  it("a playbook of theirs with the template's name: no second one, and no page on it", async () => {
    const ws = await newSpace();
    const id = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor) values ($1,$2,$3,$4,'My way','active','is-agent')`,
      [id, ws, PERSON, START.name]
    );
    const done = await install(ws, V1);
    expect(done.playbooks).toEqual([{ name: START.name, status: "yours" }]);
    expect(await playbookIn(ws)).toBe(id);
    expect(await pagesOf(id)).toEqual([]);
  });

  it("an agent's own body attaches no page: a person's yes brings it", async () => {
    const ws = await newSpace();
    // The cell is installed and nothing is attached yet: only who asks decides.
    await install(ws, DROPPED);
    const id = await playbookIn(ws);
    const pages = (page: string | undefined, agentUserId?: string) =>
      applyPlaybookPages({
        playbooks: [{ name: START.name, page, id }],
        packageSlug: SLUG,
        workspaceId: ws,
        userId: PERSON,
        agentUserId,
      });
    expect(await pages(START.page, randomUUID())).toEqual([
      expect.objectContaining({ status: "left" }),
    ]);
    expect(await pagesOf(id)).toEqual([]);
    expect(await pages(START.page)).toEqual([
      { name: START.name, status: "set" },
    ]);
    expect(await pagesOf(id)).toEqual([`cell:${SLUG}:start`]);
    // Nor does it take one back.
    expect(await pages(undefined, randomUUID())).toEqual([
      expect.objectContaining({ status: "left" }),
    ]);
    expect(await pagesOf(id)).toEqual([`cell:${SLUG}:start`]);
  });

  it("the import page invites to the playbook with the key, else to one made by hand", async () => {
    const { db } = await import("@synap/database");
    const byHand = randomUUID();
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor) values ($1,$2,$3,'Make a surface','Mine','active','is-agent')`,
      [byHand, await newSpace(), PERSON]
    );
    expect(await findHomePlaybook(db, PERSON)).toBe(byHand);
    const ws = await newSpace();
    await install(ws, {
      playbooks: [
        { name: "Make a page", key: "make-a-surface", goalTemplate: "g" },
      ],
    });
    expect(await findHomePlaybook(db, PERSON)).toBe(await playbookIn(ws));
  });

  it("a page whose cell the package does not ship is refused, by name", () => {
    const _meta = { slug: SLUG };
    const parsed = PackageApplySchema.safeParse({
      ...V1,
      _meta,
      cells: [cell("other")],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues).toEqual([
      expect.objectContaining({
        path: ["playbooks", 0, "page"],
        message: expect.stringMatching(
          /"Make a thing".*"cell:make-things:start"/
        ),
      }),
    ]);
    expect(PackageApplySchema.safeParse({ ...V1, _meta }).success).toBe(true);
  });
});
