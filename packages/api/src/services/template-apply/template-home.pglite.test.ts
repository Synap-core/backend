/**
 * A template's Home arrives with its update (`template-home.ts`), on PGlite
 * through the real Home store (`setScopeHome`): the rule, and its ledger.
 *
 * Not seen: the full applyTemplate flow (layer two's order is read in
 * `index.ts`), a host's drawing, an agent's proposal.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: vi.fn(),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 0,
  })),
  invalidateSyncGenerationCache: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  applyTemplateHome,
  planTemplateHome,
  shippedCellKeys,
  templateHomeLine,
} from "./template-home.js";
import { setScopeHome } from "../surfaces/scope-home.js";

const USER = randomUUID();
const SLUG = "acme";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const CELL = "cell:acme:cockpit";

const defOf = (primarySurface: unknown) =>
  ({ layoutConfig: { primarySurface } }) as never;
const onView = (name: string) => defOf({ kind: "view", viewName: name });
const onCell = defOf({ kind: "cell", cellKey: CELL });

async function newSpace(
  settings: object = {},
  packageSlug: string | null = null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, package_slug) values ($1,$2,$3,$4::jsonb,$5)`,
    [id, `ws-${id}`, USER, JSON.stringify(settings), packageSlug]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [id, USER]
  );
  for (const name of ["One", "Two", "Theirs"])
    await q(
      `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,$4,'bento','structured')`,
      [randomUUID(), id, USER, name]
    );
  return id;
}
async function viewId(ws: string, name: string): Promise<string> {
  return (
    await q<{ id: string }>(
      `select id from views where workspace_id=$1 and name=$2`,
      [ws, name]
    )
  ).rows[0]!.id;
}
async function homeOf(
  ws: string
): Promise<{ to_type: string; to_id: string } | undefined> {
  return (
    await q<{ to_type: string; to_id: string }>(
      `select to_type, to_id from links where from_type='workspace' and from_id=$1 and link_type='attaches' and metadata->>'slot'='detail'`,
      [ws]
    )
  ).rows[0];
}
async function givenHome(ws: string): Promise<string | undefined> {
  const r = (
    await q<{ s: Record<string, { given?: Record<string, string> }> }>(
      `select settings->'templateGiven' as s from workspaces where id=$1`,
      [ws]
    )
  ).rows[0]?.s;
  return r?.[SLUG]?.given?.["starthome:space"];
}
async function installCell(ws: string) {
  await q(
    `insert into widget_definitions (id, type_key, workspace_id, name) values ($1,$2,$3,'Cockpit')`,
    [randomUUID(), CELL, ws]
  );
}
const apply = (ws: string, definition: never, shipped?: Set<string>) =>
  applyTemplateHome({
    workspaceId: ws,
    userId: USER,
    packageSlug: SLUG,
    definition,
    shipped,
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x.test','A','human')`,
    [USER]
  );
});

describe("the template's Home on an update", () => {
  it("no Home and never given: set, and recorded", async () => {
    const ws = await newSpace();
    expect((await apply(ws, onView("One"))).act).toBe("set");
    expect((await homeOf(ws))?.to_id).toBe(await viewId(ws, "One"));
    expect(await givenHome(ws)).toBe(`view:${await viewId(ws, "One")}`);
  });

  it("the Home the template gave before: replaced by the new one", async () => {
    const ws = await newSpace();
    await apply(ws, onView("One"));
    expect((await apply(ws, onView("Two"))).act).toBe("replace");
    expect((await homeOf(ws))?.to_id).toBe(await viewId(ws, "Two"));
    expect(await givenHome(ws)).toBe(`view:${await viewId(ws, "Two")}`);
  });

  it("the person's own choice: kept, and the new one only offered", async () => {
    const ws = await newSpace();
    await apply(ws, onView("One"));
    await setScopeHome({
      anchor: { kind: "workspace", id: ws },
      choice: { kind: "view", viewId: await viewId(ws, "Theirs") },
      userId: USER,
      workspaceId: ws,
    });
    const plan = await apply(ws, onView("Two"));
    expect(plan.act).toBe("offer");
    expect((await homeOf(ws))?.to_id).toBe(await viewId(ws, "Theirs"));
    expect(await givenHome(ws)).toBe(`view:${await viewId(ws, "One")}`);
  });

  it("a Home they chose on a space with no record: kept (never overwritten)", async () => {
    const ws = await newSpace();
    await setScopeHome({
      anchor: { kind: "workspace", id: ws },
      choice: { kind: "view", viewId: await viewId(ws, "Theirs") },
      userId: USER,
      workspaceId: ws,
    });
    expect((await apply(ws, onView("One"))).act).toBe("offer");
    expect((await homeOf(ws))?.to_id).toBe(await viewId(ws, "Theirs"));
  });

  it("a cleared Home stays cleared after a second update", async () => {
    const ws = await newSpace();
    await apply(ws, onView("One"));
    await setScopeHome({
      anchor: { kind: "workspace", id: ws },
      choice: null,
      userId: USER,
      workspaceId: ws,
    });
    expect((await apply(ws, onView("Two"))).act).toBe("offer");
    expect((await apply(ws, onView("Two"))).act).toBe("offer");
    expect(await homeOf(ws)).toBeUndefined();
  });

  it("a space installed before the ledger entry reads as never having had one", async () => {
    const ws = await newSpace({
      templateGiven: { [SLUG]: { given: {}, unsure: [] } },
    });
    expect((await apply(ws, onView("One"))).act).toBe("set");
  });

  it("the declared Home is already the Home: nothing written, ledger filled", async () => {
    const ws = await newSpace();
    await setScopeHome({
      anchor: { kind: "workspace", id: ws },
      choice: { kind: "view", viewId: await viewId(ws, "One") },
      userId: USER,
      workspaceId: ws,
    });
    expect((await apply(ws, onView("One"))).act).toBe("same");
    expect(await givenHome(ws)).toBe(`view:${await viewId(ws, "One")}`);
  });

  it("a view the space does not hold: no Home", async () => {
    const ws = await newSpace();
    expect((await apply(ws, onView("Missing"))).act).toBe("none");
    expect(await homeOf(ws)).toBeUndefined();
  });

  it("a cell the template ships whose install failed: no Home, on create and on update", async () => {
    const created = await newSpace();
    expect(
      (
        await apply(
          created,
          onCell,
          shippedCellKeys(SLUG, { cells: [{ key: "cockpit" }] })
        )
      ).act
    ).toBe("none");
    expect(await homeOf(created)).toBeUndefined();
    const updated = await newSpace();
    await apply(updated, onView("One"));
    await apply(
      updated,
      onCell,
      shippedCellKeys(SLUG, { cells: [{ key: "cockpit" }] })
    );
    expect((await homeOf(updated))?.to_id).toBe(await viewId(updated, "One"));
  });

  it("a shipped cell that is installed becomes the Home", async () => {
    const ws = await newSpace();
    await installCell(ws);
    const plan = await apply(
      ws,
      onCell,
      shippedCellKeys(SLUG, { cells: [{ key: "cockpit" }] })
    );
    expect(plan.act).toBe("set");
    expect((await homeOf(ws))?.to_type).toBe("cell_instance");
    expect(await givenHome(ws)).toBe(`cell:${CELL}`);
  });

  it("an extension on a space with no Home sets nothing, only offers; the space's own template still sets it after", async () => {
    const ws = await newSpace({}, "host");
    await q(
      `update workspaces set settings = jsonb_build_object('template', jsonb_build_object('slug','host','version','1','state','active')) where id=$1`,
      [ws]
    );
    const plan = await apply(ws, onView("One"));
    expect(plan).toMatchObject({ act: "offer", extension: true });
    expect(await homeOf(ws)).toBeUndefined();
    expect(await givenHome(ws)).toBeUndefined();
    expect(templateHomeLine(plan)).toMatch(/extension never sets/);
    const own = await applyTemplateHome({
      workspaceId: ws,
      userId: USER,
      packageSlug: "host",
      definition: onView("Two"),
    });
    expect(own.act).toBe("set");
    expect((await homeOf(ws))?.to_id).toBe(await viewId(ws, "Two"));
  });

  it("the preview names the Home, and says when it is only offered", async () => {
    const ws = await newSpace();
    expect(
      templateHomeLine(
        await planTemplateHome({
          workspaceId: ws,
          packageSlug: SLUG,
          definition: onView("One"),
        })
      )
    ).toBe('Opens on "One"');
    await setScopeHome({
      anchor: { kind: "workspace", id: ws },
      choice: { kind: "view", viewId: await viewId(ws, "Theirs") },
      userId: USER,
      workspaceId: ws,
    });
    expect(
      templateHomeLine(
        await planTemplateHome({
          workspaceId: ws,
          packageSlug: SLUG,
          definition: onView("One"),
        })
      )
    ).toMatch(/^Opens on "One": offered in the Home picker/);
  });
});

// Founder, 29 Dec 2026: a template's Home may be a page it ships.
describe("a page the template ships as its Home", () => {
  const onPage = (fallback?: string) =>
    defOf({
      kind: "document",
      documentSlug: "money-home",
      ...(fallback ? { fallback: { kind: "view", viewName: fallback } } : {}),
    });
  /** A document of the space, as the template installer stamps it. */
  async function addDocument(
    ws: string,
    type: string,
    opts: { slug?: string; deleted?: boolean } = {}
  ): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata, deleted_at)
       values ($1,$2,$3,'Money',$4,'mem://x','k',1,$5,$6::jsonb,$7)`,
      [
        id,
        USER,
        ws,
        type,
        type === "html" ? "text/html" : "application/pdf",
        JSON.stringify(
          opts.slug ? { templateDocument: { slug: opts.slug } } : {}
        ),
        opts.deleted ? new Date().toISOString() : null,
      ]
    );
    return id;
  }

  it("the page the space holds becomes its Home, by its id", async () => {
    const ws = await newSpace();
    const page = await addDocument(ws, "html", { slug: "money-home" });
    const plan = await apply(ws, onPage("One"));
    expect(plan).toMatchObject({ act: "set", name: "Money" });
    expect(await homeOf(ws)).toEqual({ to_type: "document", to_id: page });
    expect(await givenHome(ws)).toBe(`document:${page}`);
  });

  it("a page the person deleted is not the Home: its fallback view is", async () => {
    const ws = await newSpace();
    await addDocument(ws, "html", { slug: "money-home", deleted: true });
    expect((await apply(ws, onPage("One"))).act).toBe("set");
    expect(await homeOf(ws)).toEqual({
      to_type: "view",
      to_id: await viewId(ws, "One"),
    });
  });

  it("with no fallback, a page the space does not hold sets no Home", async () => {
    const ws = await newSpace();
    expect((await apply(ws, onPage())).act).toBe("none");
    expect(await homeOf(ws)).toBeUndefined();
  });

  it("a document that is not a page or a markdown document is refused as a Home, in plain words", async () => {
    const ws = await newSpace();
    const pdf = await addDocument(ws, "pdf");
    await expect(
      setScopeHome({
        anchor: { kind: "workspace", id: ws },
        choice: { kind: "document", documentId: pdf },
        userId: USER,
        workspaceId: ws,
      })
    ).rejects.toThrow(/Only an HTML page or a markdown document can be a Home/);
    expect(await homeOf(ws)).toBeUndefined();
    // Control: an HTML page through the same door is a Home.
    const page = await addDocument(ws, "html");
    await setScopeHome({
      anchor: { kind: "workspace", id: ws },
      choice: { kind: "document", documentId: page },
      userId: USER,
      workspaceId: ws,
    });
    expect(await homeOf(ws)).toEqual({ to_type: "document", to_id: page });
  });
});
