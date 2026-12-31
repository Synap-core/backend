/**
 * A space's Home and an engine object's page read through the ONE door and
 * draw through the ONE resolution (wave eb60e1fd), on PGlite, through the
 * REAL doors.
 *
 * ONE HOME STORE (lane H3, design "Home: one door"): a space's Home is the
 * surface attached to it in its `detail` slot. Every door that sets a Home
 * is an alias onto it, and none writes the home renderer binding:
 *   - `workspaces.setPrimarySurface` (the browser's route; MCP
 *     `synap_set_start_page` goes through it): a website or an app is a LINK
 *     DOCUMENT Home, and no `primarySurface` mirror is written;
 *   - `setProfileRenderer` naming the space's Home (`profiles.setRenderer`,
 *     `profiles.setProfileRendererOverride`, a `profile/renderer.set`
 *     approval);
 *   - `surfaces.attach` in the space's `detail` slot, which REPLACES the
 *     Home it had (one per scope by construction).
 * `profiles.getEffectiveRenderers` answers the attached Home as `attached`,
 * and `resolveObjectRenderer` (subject `home`) draws it as pod admin does.
 *
 * Reachability, not shape: what each door wrote must DRAW the Home, a
 * cleared start page must give the host's fallback back, and no door may
 * leave a `renderer_bindings` row for the space.
 *
 * Governance is stubbed: a person's call is allowed. Not seen: production
 * Postgres constraints, an agent's proposal and its approval replay (the
 * executor calls the same `applyWorkspaceStartPage`), a host's drawing.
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
vi.mock("../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: vi.fn(),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 0,
  })),
  invalidateSyncGenerationCache: vi.fn(),
}));

import {
  resolveObjectRenderer,
  type InstalledRenderer,
  type RendererSubject,
} from "@synap-core/types/renderer-resolution";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { surfacesRouter } from "../routers/surfaces.js";
import { profilesRouter } from "../routers/profiles.js";
import { workspacesRouter } from "../routers/workspaces.js";
import { setProfileRenderer } from "./profiles/set-profile-renderer.js";
import {
  applyDeclaredStartPage,
  applyWorkspaceStartPage,
} from "./workspace-start-page.js";

const ALICE = randomUUID();
const W = randomUUID(); // Alice's space
const PB = randomUUID(); // a playbook in W
const BOARD = randomUUID(); // a bento in W: the start page
const OTHER = randomUUID(); // another bento in W
const PINNED = randomUUID(); // a board pinned on W (attached, no slot)
const ELSEWHERE = randomUUID(); // a bento in another space
const W_OTHER = randomUUID(); // a space Alice is not in
const P = randomUUID(); // a project in W
const AGENT = randomUUID(); // Alice's agent (attribution only)
const BOB = randomUUID(); // owns the other space
const LOOK = randomUUID(); // a cell instance in W: the playbook's own page

const PLAYBOOK_CELL = "cell:acme:playbook-page";
const HOME_CELL = "cell:acme:space-cockpit";
const installed: InstalledRenderer[] = [
  {
    key: PLAYBOOK_CELL,
    runtime: "frame",
    contentKind: "entity-detail",
    viewTypes: [],
  },
  {
    key: HOME_CELL,
    runtime: "frame",
    contentKind: "entity-detail",
    viewTypes: [],
  },
];
/** Pod admin's fallbacks: the bundle's space map, its playbook default. */
const SPACE_MAP = { kind: "cell", cellKey: "cell:synap-renderers:space-map" };
const PLAYBOOK_DEFAULT = {
  kind: "cell",
  cellKey: "cell:synap-renderers:playbook",
};

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const ctx = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;

/** What pod admin draws for a subject, from the one door's answer. */
async function drawn(
  subject: RendererSubject,
  profileSlug: string,
  id: string
) {
  const answer = await profilesRouter
    .createCaller(ctx(ALICE))
    .getEffectiveRenderers({
      profileSlug,
      subjectId: id,
      contentKind: "entity-detail",
    });
  return {
    answer,
    resolution: resolveObjectRenderer({
      subject,
      effective: { state: "ok", result: answer },
      installed: (key) => installed.find((c) => c.key === key),
      host: {
        localFallback: () =>
          subject.kind === "home" ? SPACE_MAP : PLAYBOOK_DEFAULT,
      },
    }),
  };
}

const home: RendererSubject = { kind: "home", of: "workspace", id: W };
const playbookPage: RendererSubject = {
  kind: "engine",
  objectKind: "playbook",
  slot: "detail",
  objectId: PB,
};

async function primarySurfaceOf(id: string): Promise<unknown> {
  const [row] = (
    await q<{ settings: { layout?: { primarySurface?: unknown } } }>(
      `select settings from workspaces where id=$1`,
      [id]
    )
  ).rows;
  return row?.settings?.layout?.primarySurface;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The one production constraint the attachment's ON CONFLICT names.
  await h.client!.exec(
    `create unique index on links (from_type, from_id, to_type, to_id, link_type)`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'alice@x.test', 'Alice', 'human')`,
    [ALICE]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, ALICE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [W, ALICE]
  );
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,'Pipeline','bento','structured'), ($4,$2,$3,'Cockpit','bento','structured')`,
    [BOARD, W, ALICE, OTHER]
  );
  await q(
    `insert into widget_definitions (type_key, name, renderer_type, content_kind, is_active) values ($1,'Space cockpit','frame','entity-detail',true)`,
    [HOME_CELL]
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'bob@x.test', 'Bob', 'human')`,
    [BOB]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Other',$2,'{}'::jsonb)`,
    [W_OTHER, BOB]
  );
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,'Pinned','bento','structured'), ($4,$5,$3,'Elsewhere','bento','structured')`,
    [PINNED, W, ALICE, ELSEWHERE, W_OTHER]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Launch')`,
    [P, ALICE, W]
  );
  await q(
    `insert into playbooks (id, name, created_by, goal_template, workspace_id) values ($1,'Qualify a lead',$2,'g',$3)`,
    [PB, ALICE, W]
  );
  await q(
    `insert into cell_instances (id, workspace_id, user_id, cell_type, config) values ($1,$2,$3,$4,'{}'::jsonb)`,
    [LOOK, W, ALICE, PLAYBOOK_CELL]
  );
}, 60_000);

/** The space's Home rows: the attachments in its `detail` slot. */
async function homeLinks(): Promise<{ to_type: string; to_id: string }[]> {
  return (
    await q<{ to_type: string; to_id: string }>(
      `select to_type, to_id from links where from_type='workspace' and from_id=$1 and link_type='attaches' and metadata->>'slot'='detail'`,
      [W]
    )
  ).rows;
}

/** Live home bindings of the space: none may ever be written (lane H3). */
async function homeBindings(): Promise<number> {
  return (
    await q<{ n: number }>(
      `select count(*)::int as n from renderer_bindings where subject_kind='workspace' and subject_id=$1 and revoked_at is null`,
      [W]
    )
  ).rows[0]!.n;
}

describe("a space's Home is ONE store: every door is an alias onto its detail slot", () => {
  it("unset, the host's fallback draws it", async () => {
    const { resolution } = await drawn(home, "workspace", W);
    expect(resolution).toEqual({
      kind: "cell",
      ref: SPACE_MAP,
      via: "host-fallback",
      readFailed: false,
    });
  });

  it("setPrimarySurface with a view attaches it as the Home; no mirror is written; no binding", async () => {
    const res = await workspacesRouter
      .createCaller(ctx(ALICE))
      .setPrimarySurface({
        workspaceId: W,
        primarySurface: { kind: "view", viewId: BOARD, title: "Pipeline" },
      });
    expect(res).toMatchObject({ status: "updated" });
    expect(await homeLinks()).toEqual([{ to_type: "view", to_id: BOARD }]);
    const { resolution } = await drawn(home, "workspace", W);
    expect(resolution).toMatchObject({
      kind: "surface",
      surface: { type: "view", id: BOARD },
      via: "attached-surface",
    });
    expect(await primarySurfaceOf(W)).toBeUndefined();
    expect(await homeBindings()).toBe(0);
  });

  it("setPrimarySurface with a cell REPLACES the Home: one cell instance in the slot, drawn", async () => {
    await workspacesRouter.createCaller(ctx(ALICE)).setPrimarySurface({
      workspaceId: W,
      primarySurface: { kind: "cell", cellKey: HOME_CELL },
    });
    const rows = await homeLinks();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.to_type).toBe("cell_instance");
    const { resolution } = await drawn(home, "workspace", W);
    expect(resolution).toMatchObject({
      kind: "cell",
      ref: { kind: "cell", cellKey: HOME_CELL },
      via: "attached-surface",
    });
    expect(await homeBindings()).toBe(0);
  });

  it("setProfileRenderer naming the space's Home is the same door: the view replaces the cell", async () => {
    await setProfileRenderer({
      userId: ALICE,
      workspaceId: W,
      profileSlug: "workspace",
      subjectId: W,
      slot: "detail",
      ref: { kind: "view", viewId: OTHER },
      scope: "workspace",
    });
    expect(await homeLinks()).toEqual([{ to_type: "view", to_id: OTHER }]);
    expect(await homeBindings()).toBe(0);
  });

  it("a personal Home is refused: a Home is shared", async () => {
    await expect(
      setProfileRenderer({
        userId: ALICE,
        workspaceId: W,
        profileSlug: "workspace",
        subjectId: W,
        slot: "detail",
        ref: { kind: "view", viewId: BOARD },
        scope: "user",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await homeLinks()).toEqual([{ to_type: "view", to_id: OTHER }]);
  });

  it("surfaces.attach in the space's detail slot replaces the Home it had (no second, concurrent Home)", async () => {
    const res = await surfacesRouter.createCaller(ctx(ALICE)).attach({
      anchor: { kind: "workspace", id: W },
      surface: { type: "view", id: BOARD },
      slot: "detail",
    });
    expect(res).toMatchObject({ status: "attached" });
    expect(await homeLinks()).toEqual([{ to_type: "view", to_id: BOARD }]);
  });

  it("a view start page in another space, or one that does not exist, is refused before anything is written", async () => {
    const before = await homeLinks();
    for (const viewId of [ELSEWHERE, randomUUID()]) {
      await expect(
        workspacesRouter.createCaller(ctx(ALICE)).setPrimarySurface({
          workspaceId: W,
          primarySurface: { kind: "view", viewId },
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(await homeLinks()).toEqual(before);
  });

  it("a board already pinned on the space MOVES into the Home slot: one edge, it is the Home", async () => {
    await surfacesRouter.createCaller(ctx(ALICE)).attach({
      anchor: { kind: "workspace", id: W },
      surface: { type: "view", id: PINNED },
    });
    const res = await surfacesRouter.createCaller(ctx(ALICE)).attach({
      anchor: { kind: "workspace", id: W },
      surface: { type: "view", id: PINNED },
      slot: "detail",
    });
    expect(res).toMatchObject({ status: "attached" });
    expect(await homeLinks()).toEqual([{ to_type: "view", to_id: PINNED }]);
    const edges = (
      await q<{ n: number }>(
        `select count(*)::int as n from links where from_type='workspace' and from_id=$1 and to_id=$2`,
        [W, PINNED]
      )
    ).rows[0]!.n;
    expect(edges).toBe(1);
    // Asked again, nothing changes and the door says so.
    const again = await surfacesRouter.createCaller(ctx(ALICE)).attach({
      anchor: { kind: "workspace", id: W },
      surface: { type: "view", id: PINNED },
      slot: "detail",
    });
    expect(again).toMatchObject({ status: "exists" });
  });

  it("an approved agent's start page (the executor's call) lands in the slot, stamped as the agent's act", async () => {
    await applyWorkspaceStartPage({
      workspaceId: W,
      primarySurface: { kind: "cell", cellKey: HOME_CELL },
      userId: ALICE,
      agentUserId: AGENT,
      sourceProposalId: randomUUID(),
    });
    const rows = await homeLinks();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.to_type).toBe("cell_instance");
    const [made] = (
      await q<{ created_by_kind: string; trust_level: string }>(
        `select created_by_kind, trust_level from cell_instances where id::text=$1`,
        [rows[0]!.to_id]
      )
    ).rows;
    expect(made).toEqual({
      created_by_kind: "agent",
      trust_level: "generated",
    });
    expect(await homeBindings()).toBe(0);
  });

  it("a project's Home through setProfileRenderer lands in the project's detail slot, never a binding", async () => {
    await setProfileRenderer({
      userId: ALICE,
      workspaceId: W,
      profileSlug: "project",
      subjectId: P,
      slot: "detail",
      ref: { kind: "view", viewId: OTHER },
      scope: "workspace",
    });
    const rows = (
      await q<{ to_type: string; to_id: string }>(
        `select to_type, to_id from links where from_type='project' and from_id=$1 and link_type='attaches' and metadata->>'slot'='detail'`,
        [P]
      )
    ).rows;
    expect(rows).toEqual([{ to_type: "view", to_id: OTHER }]);
    const bindings = (
      await q<{ n: number }>(
        `select count(*)::int as n from renderer_bindings where subject_kind='project' and subject_id=$1 and revoked_at is null`,
        [P]
      )
    ).rows[0]!.n;
    expect(bindings).toBe(0);
  });

  it("cleared (no Home), the host's fallback is back and no mirror is written", async () => {
    await workspacesRouter
      .createCaller(ctx(ALICE))
      .setPrimarySurface({ workspaceId: W, primarySurface: null });
    expect(await homeLinks()).toEqual([]);
    const { resolution } = await drawn(home, "workspace", W);
    expect(resolution).toMatchObject({ kind: "cell", via: "host-fallback" });
    expect(await primarySurfaceOf(W)).toBeUndefined();
    expect(await homeBindings()).toBe(0);
  });
});

describe("a Home reaches the desktop app through ONE read: surfaces.forObject({workspace}) `home` row", () => {
  const homeRows = async () => {
    const out = await surfacesRouter
      .createCaller(ctx(ALICE))
      .forObject({ kind: "workspace", id: W });
    expect(out.unavailable).toEqual([]);
    return out.rows.filter((r) => r.relation === "home");
  };
  const linkDocs = async () =>
    (
      await q<{ id: string; storage_url: string; storage_key: string | null }>(
        `select id, storage_url, storage_key from documents where metadata->>'homeLink' = 'true' and deleted_at is null`
      )
    ).rows;
  const set = (primarySurface: unknown) =>
    workspacesRouter
      .createCaller(ctx(ALICE))
      .setPrimarySurface({ workspaceId: W, primarySurface } as never);

  it("a cell Home keeps body `cell` and its cellKey", async () => {
    await set({ kind: "cell", cellKey: HOME_CELL });
    expect(await homeRows()).toEqual([
      expect.objectContaining({
        body: "cell",
        cellKey: HOME_CELL,
        relation: "home",
        slot: "detail",
      }),
    ]);
  });

  it("a view Home keeps its view body and id", async () => {
    await set({ kind: "view", viewId: BOARD });
    expect(await homeRows()).toEqual([
      expect.objectContaining({ body: "bento", id: BOARD, relation: "home" }),
    ]);
  });

  it("a website Home is a LINK DOCUMENT: body app, url, no appId; nothing else holds it", async () => {
    const res = await set({
      kind: "url",
      url: "https://crm.example.com",
      title: "CRM",
    });
    expect(res).toMatchObject({ status: "updated" });
    const rows = await homeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      body: "app",
      relation: "home",
      title: "CRM",
      url: "https://crm.example.com",
      readOnly: true,
    });
    expect(rows[0]!.appId).toBeUndefined();
    expect(rows[0]!.rendererType).toBeUndefined();
    // The row is a reference document: its address, no bytes.
    expect(await linkDocs()).toEqual([
      {
        id: rows[0]!.id,
        storage_url: "https://crm.example.com",
        storage_key: null,
      },
    ]);
    expect(await homeLinks()).toEqual([
      { to_type: "document", to_id: rows[0]!.id },
    ]);
    expect(await primarySurfaceOf(W)).toBeUndefined();
    expect(await homeBindings()).toBe(0);
  });

  it("setting the same website again reuses its link document (idempotent)", async () => {
    const before = await homeRows();
    await set({ kind: "url", url: "https://crm.example.com", title: "CRM 2" });
    const after = await homeRows();
    expect(after).toHaveLength(1);
    expect(after[0]!.id).toBe(before[0]!.id);
    expect(after[0]!.title).toBe("CRM 2");
    expect(await linkDocs()).toHaveLength(1);
  });

  it("a pod app website keeps its podAppClientId (the direct door, past the input schema)", async () => {
    await applyWorkspaceStartPage({
      workspaceId: W,
      primarySurface: {
        kind: "url",
        url: "https://crm.example.com",
        podApp: { clientId: "https://crm.example.com/client.json" },
      },
      userId: ALICE,
    });
    const rows = await homeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      body: "app",
      url: "https://crm.example.com",
      podAppClientId: "https://crm.example.com/client.json",
    });
  });

  it("an external app Home keeps appId, rendererType and url; it REPLACES the website (one Home)", async () => {
    await set({
      kind: "app",
      appId: "crm",
      rendererType: "external",
      url: "https://crm.synap.live",
    });
    const rows = await homeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      body: "app",
      appId: "crm",
      rendererType: "external",
      url: "https://crm.synap.live",
    });
    expect(await homeLinks()).toHaveLength(1);
  });

  it("a native app Home keeps its appId under the deep link synap://app/<appId>", async () => {
    await set({ kind: "app", appId: "dashboard", rendererType: "native" });
    const rows = await homeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      body: "app",
      appId: "dashboard",
      rendererType: "native",
      url: "synap://app/dashboard",
    });
  });

  it("an older version's mirror is DROPPED by the door, and a start page never writes one", async () => {
    await q(
      `update workspaces set settings = jsonb_set(settings, '{layout}', '{"theme":"dark","primarySurface":{"kind":"url","url":"https://old.example.com"}}'::jsonb) where id=$1`,
      [W]
    );
    expect(await primarySurfaceOf(W)).toBeDefined();
    await set({ kind: "url", url: "https://new.example.com" });
    expect(await primarySurfaceOf(W)).toBeUndefined();
    const [row] = (
      await q<{ settings: { layout?: Record<string, unknown> } }>(
        `select settings from workspaces where id=$1`,
        [W]
      )
    ).rows;
    // Only that key is dropped: the rest of the layout is carried over.
    expect(row!.settings.layout).toEqual({ theme: "dark" });
  });

  it("BEHAVIOUR: setPrimarySurface leaves settings.layout.primarySurface absent for every kind of start page", async () => {
    for (const surface of [
      { kind: "cell", cellKey: HOME_CELL },
      { kind: "view", viewId: BOARD },
      { kind: "url", url: "https://a.example.com" },
      {
        kind: "app",
        appId: "crm",
        rendererType: "external",
        url: "https://crm.synap.live",
      },
      { kind: "app", appId: "dashboard", rendererType: "native" },
      null,
    ]) {
      await set(surface);
      expect(
        await primarySurfaceOf(W),
        JSON.stringify(surface)
      ).toBeUndefined();
    }
  });

  it("cleared, no Home row is left", async () => {
    await set(null);
    expect(await homeRows()).toEqual([]);
  });
});

describe("a template install's declared start page becomes the space's Home (applyDeclaredStartPage)", () => {
  it("a crm-shaped url start page lands as a link-document Home (body app, url) and NO settings.layout.primarySurface", async () => {
    await workspacesRouter
      .createCaller(ctx(ALICE))
      .setPrimarySurface({ workspaceId: W, primarySurface: null } as never);
    await applyDeclaredStartPage({
      workspaceId: W,
      userId: ALICE,
      startPage: {
        kind: "url",
        url: "https://crm.install.example",
        title: "CRM",
      },
    });
    const out = await surfacesRouter
      .createCaller(ctx(ALICE))
      .forObject({ kind: "workspace", id: W });
    const home = out.rows.filter((r) => r.relation === "home");
    expect(home).toHaveLength(1);
    expect(home[0]).toMatchObject({
      body: "app",
      url: "https://crm.install.example",
      title: "CRM",
      slot: "detail",
    });
    expect(await homeLinks()).toHaveLength(1);
    expect(await primarySurfaceOf(W)).toBeUndefined();
  });

  it("no declared start page (undefined or null) leaves the Home it has untouched", async () => {
    await applyDeclaredStartPage({
      workspaceId: W,
      userId: ALICE,
      startPage: undefined,
    });
    await applyDeclaredStartPage({
      workspaceId: W,
      userId: ALICE,
      startPage: null,
    });
    expect(await homeLinks()).toHaveLength(1);
  });
});

describe("a project's Home is set through the surface door, in the project's space, with no pod-admin floor", () => {
  const EDITOR = randomUUID(); // a member of W with the editor role, NOT a pod admin
  const projectHomes = async () =>
    (
      await q<{ to_type: string; to_id: string }>(
        `select to_type, to_id from links where from_type='project' and from_id=$1 and link_type='attaches' and metadata->>'slot'='detail'`,
        [P]
      )
    ).rows;

  it("a project EDITOR who is not a pod admin attaches a view as the project's Home (lands in the detail slot)", async () => {
    await q(
      `insert into users (id, email, name, user_type) values ($1, 'ed@x.test', 'Ed', 'human')`,
      [EDITOR]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'editor')`,
      [W, EDITOR]
    );
    // A view that is not the project's Home yet (an earlier test made OTHER
    // its Home: attaching it again is honestly `exists`).
    const res = await surfacesRouter.createCaller(ctx(EDITOR)).attach({
      anchor: { kind: "project", id: P },
      surface: { type: "view", id: BOARD },
      slot: "detail",
    });
    expect(res).toMatchObject({ status: "attached" });
    expect(await projectHomes()).toEqual([{ to_type: "view", to_id: BOARD }]);
  });

  it("the same editor makes a cell the project's Home: it REPLACES the view, in the project's space", async () => {
    const res = await surfacesRouter.createCaller(ctx(EDITOR)).create({
      anchor: { kind: "project", id: P },
      body: "cell",
      title: HOME_CELL,
      spec: { cellKey: HOME_CELL, workspaceId: W },
      slot: "detail",
    });
    expect(res).toMatchObject({ status: "created" });
    const rows = await projectHomes();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.to_type).toBe("cell_instance");
  });
});

describe("an engine object's own look is read through the one door", () => {
  it("unbound, the bundle's playbook default draws it", async () => {
    const { answer, resolution } = await drawn(playbookPage, "playbook", PB);
    expect(answer.attached).toEqual({
      "entity-detail": null,
      "entity-card": null,
    });
    expect(resolution).toEqual({
      kind: "cell",
      ref: PLAYBOOK_DEFAULT,
      via: "host-fallback",
      readFailed: false,
    });
  });

  it("a cell attached to the playbook in its detail slot draws its page", async () => {
    const res = await surfacesRouter.createCaller(ctx(ALICE)).attach({
      anchor: { kind: "playbook", id: PB },
      surface: { type: "cell_instance", id: LOOK },
      slot: "detail",
    });
    expect(res).toMatchObject({ status: "attached" });
    const { resolution } = await drawn(playbookPage, "playbook", PB);
    expect(resolution).toEqual({
      kind: "cell",
      ref: { kind: "cell", cellKey: PLAYBOOK_CELL, props: {} },
      via: "attached-surface",
      readFailed: false,
    });
  });
});

describe("a Home write is authorized on the scope it changes, not the caller's own", () => {
  // Carol edits W but only VIEWS W_VIEW. Before the fix, a Home write made
  // in W's context replaced W_VIEW's Home (the caller's own scope was the
  // only floor). She is not a pod admin, so nothing lifts her there.
  const CAROL = randomUUID();
  const W_VIEW = randomUUID();
  const P_VIEW = randomUUID();
  const V_VIEW = randomUUID();
  const homeOf = async (kind: string, id: string) =>
    (
      await q<{ to_id: string }>(
        `select to_id from links where from_type=$1 and from_id=$2 and link_type='attaches' and metadata->>'slot'='detail'`,
        [kind, id]
      )
    ).rows;

  beforeAll(async () => {
    await q(
      `insert into users (id, email, name, user_type) values ($1, 'carol@x.test', 'Carol', 'human')`,
      [CAROL]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'editor')`,
      [W, CAROL]
    );
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Viewed',$2,'{}'::jsonb)`,
      [W_VIEW, BOB]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner'), ($1,$3,'viewer')`,
      [W_VIEW, BOB, CAROL]
    );
    await q(
      `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,'Their board','bento','structured')`,
      [V_VIEW, W_VIEW, BOB]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Theirs')`,
      [P_VIEW, BOB, W_VIEW]
    );
  });

  it("an editor of another space cannot set this space's Home", async () => {
    await expect(
      setProfileRenderer({
        userId: CAROL,
        workspaceId: W,
        profileSlug: "workspace",
        subjectId: W_VIEW,
        slot: "detail",
        ref: { kind: "view", viewId: V_VIEW },
        scope: "workspace",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await homeOf("workspace", W_VIEW)).toEqual([]);
  });

  it("a project's Home needs an editor of that project, whatever scope the call carries", async () => {
    await expect(
      setProfileRenderer({
        userId: CAROL,
        workspaceId: W,
        profileSlug: "project",
        subjectId: P_VIEW,
        slot: "detail",
        ref: { kind: "view", viewId: V_VIEW },
        scope: "workspace",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await homeOf("project", P_VIEW)).toEqual([]);
  });

  it("a project's cell Home lives in the project's own space (it used to be refused: 'this project has none')", async () => {
    await setProfileRenderer({
      userId: ALICE,
      workspaceId: W,
      profileSlug: "project",
      subjectId: P,
      slot: "detail",
      ref: { kind: "cell", cellKey: HOME_CELL, props: {} },
      scope: "workspace",
    });
    const rows = (
      await q<{ to_type: string; workspace_id: string }>(
        `select l.to_type, ci.workspace_id from links l join cell_instances ci on ci.id::text = l.to_id where l.from_type='project' and l.from_id=$1 and l.link_type='attaches' and l.metadata->>'slot'='detail'`,
        [P]
      )
    ).rows;
    expect(rows).toEqual([{ to_type: "cell_instance", workspace_id: W }]);
  });

  it("an editor of the space itself still sets its Home", async () => {
    await setProfileRenderer({
      userId: BOB,
      workspaceId: W_VIEW,
      profileSlug: "workspace",
      subjectId: W_VIEW,
      slot: "detail",
      ref: { kind: "view", viewId: V_VIEW },
      scope: "workspace",
    });
    expect(await homeOf("workspace", W_VIEW)).toEqual([{ to_id: V_VIEW }]);
  });
});

describe("a document is a Home too: a space's through setPrimarySurface, a project's through setProjectHome", () => {
  const PAGE = randomUUID(); // an HTML page in W, Alice's
  const NOTES = randomUUID(); // a markdown document in W
  const FOREIGN = randomUUID(); // Bob's page in a space Alice is not in
  const spaceDocHomes = async () =>
    (
      await q<{ to_type: string; to_id: string }>(
        `select to_type, to_id from links where from_type='workspace' and from_id=$1 and link_type='attaches' and metadata->>'slot'='detail'`,
        [W]
      )
    ).rows;
  const projectHomes = async () =>
    (
      await q<{ to_type: string; to_id: string }>(
        `select to_type, to_id from links where from_type='project' and from_id=$1 and link_type='attaches' and metadata->>'slot'='detail'`,
        [P]
      )
    ).rows;
  const actor = {
    userId: ALICE,
    agentUserId: null,
    sessionId: null,
    door: "test",
  };

  beforeAll(async () => {
    await q(
      `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Welcome','html'), ($4,$2,$3,'Notes','markdown'), ($5,$6,$7,'Bob page','html')`,
      [PAGE, ALICE, W, NOTES, FOREIGN, BOB, W_OTHER]
    );
  });

  it("setPrimarySurface with a document attaches it as the space's Home, and the one read says a document", async () => {
    const res = await workspacesRouter
      .createCaller(ctx(ALICE))
      .setPrimarySurface({
        workspaceId: W,
        primarySurface: {
          kind: "document",
          documentId: PAGE,
          title: "Welcome",
        },
      });
    expect(res).toMatchObject({ status: "updated" });
    expect(await spaceDocHomes()).toEqual([
      { to_type: "document", to_id: PAGE },
    ]);
    const { resolution } = await drawn(home, "workspace", W);
    expect(resolution).toMatchObject({
      kind: "surface",
      surface: { type: "document", id: PAGE },
      via: "attached-surface",
    });
    expect(await homeBindings()).toBe(0);
  });

  it("a second document REPLACES the first: one Home", async () => {
    await workspacesRouter.createCaller(ctx(ALICE)).setPrimarySurface({
      workspaceId: W,
      primarySurface: { kind: "document", documentId: NOTES },
    });
    expect(await spaceDocHomes()).toEqual([
      { to_type: "document", to_id: NOTES },
    ]);
  });

  it("a document Alice cannot read, one that is not there, and a malformed id get the SAME refusal and write nothing", async () => {
    const before = await spaceDocHomes();
    const messages: string[] = [];
    for (const documentId of [FOREIGN, randomUUID(), "not-a-uuid"]) {
      const run = workspacesRouter.createCaller(ctx(ALICE)).setPrimarySurface({
        workspaceId: W,
        primarySurface: { kind: "document", documentId },
      });
      await expect(run).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await run.catch((e: Error) =>
        messages.push(e.message.replace(documentId, "<id>"))
      );
    }
    expect(new Set(messages).size).toBe(1);
    expect(await spaceDocHomes()).toEqual(before);
  });

  it("a template names its page Home by slug, never by id (an id means nothing on another pod); a runtime start page names it by id", async () => {
    const {
      workspacePrimarySurfaceSchema,
      workspaceRuntimePrimarySurfaceSchema,
    } = await import("../schemas/workspace-primary-surface.js");
    const doc = { kind: "document", documentId: PAGE };
    expect(workspacePrimarySurfaceSchema.safeParse(doc).success).toBe(false);
    expect(workspaceRuntimePrimarySurfaceSchema.safeParse(doc).success).toBe(
      true
    );
    // Founder, 29 Dec 2026: the authoring form, the page the template ships.
    const bySlug = {
      kind: "document",
      documentSlug: "money-home",
      fallback: { kind: "view", viewName: "Money" },
    };
    expect(workspacePrimarySurfaceSchema.safeParse(bySlug).success).toBe(true);
    expect(workspaceRuntimePrimarySurfaceSchema.safeParse(bySlug).success).toBe(
      false
    );
    expect(
      workspacePrimarySurfaceSchema.safeParse({
        ...bySlug,
        fallback: { kind: "cell", cellKey: "x" },
      }).success
    ).toBe(false);
  });

  it("a template EXPORT drops a document Home with its stated reason (no start-page form)", async () => {
    const { startPageDefinitionOfHome } =
      await import("./workspace-start-page.js");
    expect(
      startPageDefinitionOfHome(
        { body: "document", id: PAGE, type: "document" } as never,
        {},
        {}
      )
    ).toBeUndefined();
  });

  it("setProjectHome attaches a document as the project's Home in its detail slot, replacing what it had", async () => {
    const { setProjectHome } = await import("./surfaces/project-home.js");
    const res = await setProjectHome(actor, {
      projectId: P,
      choice: { kind: "document", documentId: PAGE, title: "Welcome" },
    });
    expect(res).toMatchObject({ status: "attached" });
    expect(await projectHomes()).toEqual([
      { to_type: "document", to_id: PAGE },
    ]);
    const second = await setProjectHome(actor, {
      projectId: P,
      choice: { kind: "view", viewId: BOARD },
    });
    expect(second).toMatchObject({ status: "attached" });
    expect(await projectHomes()).toEqual([{ to_type: "view", to_id: BOARD }]);
  });

  it("setProjectHome refuses a document the caller cannot read, and keeps the Home it has", async () => {
    const { setProjectHome } = await import("./surfaces/project-home.js");
    const res = await setProjectHome(actor, {
      projectId: P,
      choice: { kind: "document", documentId: FOREIGN },
    });
    expect(res).toMatchObject({ status: "refused" });
    expect(await projectHomes()).toEqual([{ to_type: "view", to_id: BOARD }]);
  });

  it("setProjectHome judges the calling key: a key bound to another space attaches and clears nothing", async () => {
    const { setProjectHome } = await import("./surfaces/project-home.js");
    const before = await projectHomes();
    const attach = await setProjectHome(actor, {
      projectId: P,
      keyWorkspaceId: W_OTHER,
      choice: { kind: "document", documentId: PAGE },
    });
    expect(attach).toMatchObject({ status: "refused" });
    const clear = await setProjectHome(actor, {
      projectId: P,
      keyWorkspaceId: W_OTHER,
      choice: null,
    });
    expect(clear).toMatchObject({ status: "refused" });
    expect(await projectHomes()).toEqual(before);
  });

  it("setProjectHome with none takes the Home off, and says absent when there is none", async () => {
    const { setProjectHome } = await import("./surfaces/project-home.js");
    expect(
      await setProjectHome(actor, { projectId: P, choice: null })
    ).toMatchObject({ status: "cleared" });
    expect(await projectHomes()).toEqual([]);
    expect(
      await setProjectHome(actor, { projectId: P, choice: null })
    ).toMatchObject({ status: "absent" });
  });
});
