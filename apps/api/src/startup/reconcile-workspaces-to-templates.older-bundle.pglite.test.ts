/**
 * A pod start never goes back to the template copy built into the image.
 *
 * The resolver answers that copy when the catalog gives no body: a template
 * hidden from the list, or a fetch that failed. It can be months older than
 * what the space has (August's 0.11.0 against December's 0.81.0), and the start
 * applied it to every space: deleted views and kinds came back.
 *
 * Real: the boot pass, the template resolver over the pglite catalog cache, the
 * rule (`leaveAsIsAtStart`) and layer 1. Stubbed: the built-in copy, the
 * catalog's HTTP answer, and the passes beside layer 1.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const CATALOG = "https://cp.example.test";

const h = vi.hoisted(() => {
  process.env.CONTROL_PLANE_URL = "https://cp.example.test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    playbooks: vi.fn(),
    base: vi.fn(),
    kinds: 0,
    /** One view over a kind of its own (a table view needs one). */
    content(view: string) {
      const kind = `gadget_${++state.kinds}`;
      return {
        profiles: [{ slug: kind, displayName: kind, properties: [] }],
        views: [{ name: view, type: "table", scopeProfileSlug: kind }],
      };
    },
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
vi.mock("@synap-core/workspace-templates", () => {
  const body = (slug: string) => ({
    workspaceName: slug,
    ...h.content("Built-in view"),
    playbooks: [],
  });
  return {
    getWorkspaceTemplate: (slug: string) => ({
      meta: { slug },
      dependencies: [],
    }),
    toPackageDefinition: body,
    toWorkspaceDefinition: (slug: string) => ({ definition: body(slug) }),
  };
});
vi.mock("@synap/api", async () => ({
  resolveWorkspaceTemplate: (
    await vi.importActual<
      typeof import("../../../../packages/api/src/services/capabilities/resolve-workspace-template.js")
    >(
      "../../../../packages/api/src/services/capabilities/resolve-workspace-template.js"
    )
  ).resolveWorkspaceTemplate,
  leaveAsIsAtStart: (
    await vi.importActual<
      typeof import("../../../../packages/api/src/services/template-apply/start-left-as-is.js")
    >(
      "../../../../packages/api/src/services/template-apply/start-left-as-is.js"
    )
  ).leaveAsIsAtStart,
  overlayDefinitionForIdentifiedBase: <T>(d: T) => d,
  orderWorkspacesByTemplateDependencies: <T>(items: T[]) => items,
  reconcileWorkspacePlaybooksToTemplate: h.playbooks,
  playbookReportConverged: () => true,
  reconcileInstalledPacks: async () => [],
  resolveTemplateCatalog: async () => null,
  readOverlayLedger: () => [],
  applyTemplateRules: async () => [],
  templateRulesConverged: () => true,
  reconcileBaseDefaults: h.base,
  finishBootConvergence: async () => ({
    versionStamped: true,
    packsRecorded: 0,
    uncovered: [],
  }),
}));

import { pgliteAllTablesDdl } from "../../../../packages/api/src/__tests__/pglite-ddl.js";
import {
  __resetLeftAtStartForTest,
  leftAsIsWarnings,
} from "../../../../packages/api/src/services/template-apply/start-left-as-is.js";
import { reconcileWorkspacesToTemplates } from "./reconcile-workspaces-to-templates.js";

const OWNER = randomUUID();
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

async function space(slug: string, version: string | null): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,$2,$3,$2,$4::jsonb)`,
    [
      id,
      slug,
      OWNER,
      JSON.stringify({
        packageSlug: slug,
        ...(version ? { packageVersion: version } : {}),
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, OWNER]
  );
  return id;
}

/** A template the catalog lists; its body is inline only when `view` is given. */
const listed = (slug: string, view?: string) =>
  q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, definition) values ($1,'template',$2,$2,'h-new',$3::jsonb)`,
    [
      CATALOG,
      slug,
      view
        ? JSON.stringify({
            workspaceName: slug,
            ...h.content(view),
          })
        : null,
    ]
  );

const viewsOf = async (id: string) =>
  (
    await q<{ name: string }>(
      `select name from views where workspace_id = $1`,
      [id]
    )
  ).map((v) => v.name);

/** What template health will say about the space. */
const said = (id: string) =>
  leftAsIsWarnings(id).map((w) => /left "([^"]+)" as it is/.exec(w)?.[1]);

beforeAll(async () => {
  await h.clientPgModule();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  // Every per-template fetch fails, as when the catalog's host is down.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("down", { status: 503 }))
  );
}, 120_000);

afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  for (const t of ["views", "workspace_members", "workspaces"])
    await q(`delete from ${t}`);
  await q(`delete from cp_catalog_cache`);
  h.playbooks.mockReset().mockResolvedValue({ failed: [], results: [] });
  h.base.mockReset().mockResolvedValue("reconciled");
  __resetLeftAtStartForTest();
});

describe("a pod the catalog has served", () => {
  it.each([
    ["a hidden template (no row in the catalog)", "h-1", false],
    ["a listed template whose fetch fails", "h-1", true],
    ["a space with no recorded version", null, false],
  ])("leaves the space as it is: %s", async (_name, version, inCatalog) => {
    await listed("other", "Other view");
    if (inCatalog) await listed("crm");
    const id = await space("crm", version);

    await reconcileWorkspacesToTemplates();

    expect(await viewsOf(id)).toEqual([]);
    expect(h.playbooks).not.toHaveBeenCalled();
    // Synap's own defaults are not in the catalog: the built-in copy is theirs.
    expect(h.base).toHaveBeenCalledTimes(1);
    expect(said(id)).toEqual(["crm"]);
  });

  it("leaves the space as it is when the catalog copy cannot be read", async () => {
    const id = await space("crm", null);
    await q(`alter table cp_catalog_cache rename to cp_catalog_cache_away`);
    try {
      await reconcileWorkspacesToTemplates();
    } finally {
      await q(`alter table cp_catalog_cache_away rename to cp_catalog_cache`);
    }
    expect(await viewsOf(id)).toEqual([]);
    expect(said(id)).toEqual(["crm"]);
  });

  it("still applies what the catalog gives", async () => {
    await listed("crm", "Catalog view");
    const id = await space("crm", "h-1");

    await reconcileWorkspacesToTemplates();

    expect(await viewsOf(id)).toEqual(["Catalog view"]);
    expect(said(id)).toEqual([]);
  });
});

describe("a pod with no catalog row", () => {
  it("sets a space up from the built-in copy when nothing else ever served it", async () => {
    const id = await space("crm", null);

    await reconcileWorkspacesToTemplates();

    expect(await viewsOf(id)).toEqual(["Built-in view"]);
    expect(h.base).toHaveBeenCalledTimes(1);
    expect(said(id)).toEqual([]);
  });

  it("leaves a space that records a catalog version (the older copy, a newer space)", async () => {
    // The cache is keyed by the catalog's address: a changed address reads empty.
    const id = await space("crm", "h-1");

    await reconcileWorkspacesToTemplates();

    expect(await viewsOf(id)).toEqual([]);
    expect(said(id)).toEqual(["crm"]);
  });
});
