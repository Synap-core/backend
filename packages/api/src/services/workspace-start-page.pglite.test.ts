/**
 * A space's Home and an engine object's page read through the ONE door and
 * draw through the ONE resolution (wave eb60e1fd), on PGlite, through the
 * REAL doors:
 *
 *   - `workspaces.setPrimarySurface` (the browser's route; MCP
 *     `synap_set_start_page` goes through it) writes the space's HOME
 *     binding (`renderer_bindings`, `subject_kind` `workspace`) and its
 *     `primarySurface` mirror;
 *   - `profiles.getEffectiveRenderers` with `profileSlug` = the stored
 *     subject kind and `subjectId` = the object answers it, and a playbook's
 *     attached look (`surfaces.attach`, anchor `playbook`) as `attached`;
 *   - that answer goes through `resolveObjectRenderer` (subjects `home` and
 *     `engine`) as pod admin hands it over.
 *
 * Reachability, not shape: what the start-page door wrote must DRAW the
 * Home, a cleared start page must give the space map back, and the mirror
 * must say the same thing.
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
vi.mock("../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(),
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

const ALICE = randomUUID();
const W = randomUUID(); // Alice's space
const PB = randomUUID(); // a playbook in W
const BOARD = randomUUID(); // a bento in W: the start page
const LOOK = randomUUID(); // a cell instance in W: the playbook's own page

const PLAYBOOK_CELL = "cell:acme:playbook-page";
const installed: InstalledRenderer[] = [
  {
    key: PLAYBOOK_CELL,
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
    `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,'Pipeline','bento','structured')`,
    [BOARD, W, ALICE]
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

describe("a space's Home is one setting for the start-page door and the resolution", () => {
  it("unset, the space map draws it", async () => {
    const { resolution } = await drawn(home, "workspace", W);
    expect(resolution).toEqual({
      kind: "cell",
      ref: SPACE_MAP,
      via: "host-fallback",
      readFailed: false,
    });
  });

  it("a start page set through setPrimarySurface draws the Home, and the mirror says the same", async () => {
    const res = await workspacesRouter
      .createCaller(ctx(ALICE))
      .setPrimarySurface({
        workspaceId: W,
        primarySurface: { kind: "view", viewId: BOARD, title: "Pipeline" },
      });
    expect(res).toMatchObject({ status: "updated" });
    const { answer, resolution } = await drawn(home, "workspace", W);
    expect(resolution).toEqual({
      kind: "surface",
      surface: { type: "view", id: BOARD },
      body: "view",
      title: "Pipeline",
      via: "binding",
      readFailed: false,
    });
    // The space's own row answered, not a kind-wide one.
    expect(answer.bindings?.["entity-detail"]).toEqual({
      scope: "workspace",
      subjectId: W,
    });
    expect(await primarySurfaceOf(W)).toEqual({
      kind: "view",
      viewId: BOARD,
      title: "Pipeline",
    });
  });

  it("cleared (the space's own home), the space map is back and the mirror is null", async () => {
    await workspacesRouter
      .createCaller(ctx(ALICE))
      .setPrimarySurface({ workspaceId: W, primarySurface: null });
    const { resolution } = await drawn(home, "workspace", W);
    expect(resolution).toMatchObject({ kind: "cell", via: "host-fallback" });
    expect(await primarySurfaceOf(W)).toBeNull();
    const live = (
      await q<{ n: number }>(
        `select count(*)::int as n from renderer_bindings where subject_kind='workspace' and subject_id=$1 and revoked_at is null`,
        [W]
      )
    ).rows[0]!.n;
    expect(live).toBe(0);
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
