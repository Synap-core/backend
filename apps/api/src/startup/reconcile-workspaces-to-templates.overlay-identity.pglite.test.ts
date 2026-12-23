/**
 * A space whose OWN template is an OVERLAY (declares `compose`) keeps its
 * shell at boot.
 *
 * An overlay's definition carries its BASE's subtype. The boot pass handed that
 * definition over whole, so every restart rewrote the space's
 * `workspaceSubtype` / `workspaceVisibility` to the base's, and a lookup by
 * subtype could then return this space as the base.
 *
 * Driven through the real `reconcileWorkspacesToTemplates`, the real
 * `reconcileWorkspaceFromDefinition` and the real shell-stripping helper, on
 * PGlite: the assertions read the stored rows. Stubbed: the template resolver
 * and the passes around layer 1 (playbooks, rules, base defaults, packs, stamp).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    templates: {} as Record<string, unknown>,
    async clientPgModule() {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return {
        db: state.db,
        // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => state.db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../packages/database/dist/client-pg.js", () =>
  h.clientPgModule()
);
vi.mock("../../../../packages/database/src/client-pg.js", () =>
  h.clientPgModule()
);
vi.mock("@synap/api", async () => ({
  // The REAL helper: what it strips is what this test is about.
  overlayDefinitionForIdentifiedBase: (
    await vi.importActual<
      typeof import("../../../../packages/api/src/services/compose-overlay.js")
    >("../../../../packages/api/src/services/compose-overlay.js")
  ).overlayDefinitionForIdentifiedBase,
  resolveWorkspaceTemplate: async (slug: string) => h.templates[slug] ?? null,
  orderWorkspacesByTemplateDependencies: <T>(items: T[]) => items,
  reconcileWorkspacePlaybooksToTemplate: async () => ({
    failed: [],
    results: [],
  }),
  playbookReportConverged: () => true,
  reconcileInstalledPacks: async () => [],
  resolveTemplateCatalog: async () => null,
  readOverlayLedger: () => [],
  applyTemplateRules: async () => [],
  templateRulesConverged: () => true,
  baseDefaultsVersion: () => "h-base",
  isSuperseded: () => false,
  noteBaseDefaultsAtStart: async () => "current",
  leaveAsIsAtStart: () => false,
  finishBootConvergence: async () => ({
    versionStamped: true,
    packsRecorded: 0,
    uncovered: [],
  }),
}));

import { pgliteAllTablesDdl } from "../../../../packages/api/src/__tests__/pglite-ddl.js";
import { reconcileWorkspacesToTemplates } from "./reconcile-workspaces-to-templates.js";

const OWNER = randomUUID();
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const template = (
  dependencies: Array<{ slug: string; relation?: string }>,
  kind: string,
  view: string
) => ({
  source: "cache",
  version: "h-1",
  dependencies,
  workspaceDefinition: {
    workspaceName: "Template",
    // For an overlay this is the BASE's subtype, exactly as the catalog has it.
    workspaceSubtype: "crm",
    workspaceVisibility: "pod_visible",
    profiles: [{ slug: kind, displayName: kind, properties: [] }],
    views: [{ name: view, type: "table", scopeProfileSlug: kind }],
  },
  packageDefinition: { playbooks: [] },
});

async function space(
  packageSlug: string,
  subtype: string,
  visibility: string | null = "private"
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,$2,$3,$4,$5::jsonb)`,
    [
      id,
      `Space ${packageSlug}`,
      OWNER,
      packageSlug,
      JSON.stringify({
        packageSlug,
        workspaceSubtype: subtype,
        ...(visibility ? { workspaceVisibility: visibility } : {}),
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, OWNER]
  );
  return id;
}

const settingsOf = async (id: string) =>
  (
    await q<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [id]
    )
  )[0]!.settings;

let attached: string;
let normal: string;
let unset: string;

beforeAll(async () => {
  await h.clientPgModule();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  h.templates = {
    networking: template(
      [{ slug: "crm", relation: "compose" }],
      "circle",
      "Circles"
    ),
    // A `require` is not an overlay: this template owns its space.
    crm: template(
      [{ slug: "foundation", relation: "require" }],
      "pipeline_deal",
      "Pipeline"
    ),
    research: {
      ...template([], "question", "Questions"),
      workspaceDefinition: {
        workspaceName: "Template",
        workspaceSubtype: "research",
        workspaceVisibility: "pod_visible",
        profiles: [],
      },
    },
  };
  attached = await space("networking", "my-network");
  normal = await space("crm", "old-crm");
  unset = await space("research", "old-research", null);
  await reconcileWorkspacesToTemplates();
}, 120_000);

describe("boot pass: a space whose own template is an overlay", () => {
  it("keeps its subtype and visibility, never its base's", async () => {
    expect(await settingsOf(attached)).toMatchObject({
      packageSlug: "networking",
      workspaceSubtype: "my-network",
      workspaceVisibility: "private",
    });
  });

  it("still gets the overlay's kinds and views (the pass is not skipped)", async () => {
    expect(
      await q(`select slug from profiles where slug = 'circle'`)
    ).toHaveLength(1);
    expect(
      await q(`select name from views where workspace_id = $1`, [attached])
    ).toEqual([{ name: "Circles" }]);
  });

  it("a normal template still converges its subtype, never who can see the space", async () => {
    expect(await settingsOf(normal)).toMatchObject({
      workspaceSubtype: "crm",
      workspaceVisibility: "private",
    });
  });

  it("a space with no stored visibility keeps none: a start does not choose one", async () => {
    const settings = await settingsOf(unset);
    expect(settings.workspaceSubtype).toBe("research");
    expect(settings).not.toHaveProperty("workspaceVisibility");
  });
});
