/**
 * A pod start never goes back to the template copy built into the image.
 *
 * The resolver answers that copy when the catalog gives no body: a template
 * hidden from the list, or a fetch that failed. It can be months older than
 * what the space has (August's 0.11.0 against December's 0.81.0), and the start
 * applied it to every space: deleted views and kinds came back.
 *
 * Real: the boot pass, the template resolver over the pglite catalog cache, the
 * rule (`leaveAsIsAtStart`), layer 1 and the extensions pass. Stubbed: the built-in copy, the
 * catalog's HTTP answer, and the passes beside layer 1.
 */
import {
  afterAll,
  afterEach,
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
    /** One kind, called `view`, and one view over it. */
    content(view: string) {
      const kind = `gadget_${++state.kinds}`;
      return {
        profiles: [{ slug: kind, displayName: view, properties: [] }],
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
vi.mock("@synap-core/workspace-templates", async (importOriginal) => {
  const body = (slug: string) => ({
    workspaceName: slug,
    ...h.content("Built-in view"),
    playbooks: [],
  });
  const actual =
    await importOriginal<typeof import("@synap-core/workspace-templates")>();
  return {
    ...actual,
    getWorkspaceTemplate: (slug: string) => ({
      meta: { slug },
      dependencies: [],
    }),
    toPackageDefinition: body,
    toWorkspaceDefinition: (slug: string) => ({ definition: body(slug) }),
  };
});
// The extensions pass calls it directly.
vi.mock(
  "../../../../packages/api/src/services/playbooks/reconcile-installed-playbooks.js",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    reconcileWorkspacePlaybooksToTemplate: h.playbooks,
  })
);
vi.mock("@synap/api", async () => ({
  dateOldNos: async () => 0,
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
  templateGuessOf: (
    await vi.importActual<
      typeof import("../../../../packages/api/src/services/template-apply/template-guess.js")
    >("../../../../packages/api/src/services/template-apply/template-guess.js")
  ).templateGuessOf,
  installedForStart: async (input: never) =>
    (
      await vi.importActual<
        typeof import("../../../../packages/api/src/services/template-apply/installed-template.js")
      >(
        "../../../../packages/api/src/services/template-apply/installed-template.js"
      )
    ).installedForStart(input),
  overlayDefinitionForIdentifiedBase: <T>(d: T) => d,
  orderWorkspacesByTemplateDependencies: <T>(items: T[]) => items,
  reconcileWorkspacePlaybooksToTemplate: h.playbooks,
  playbookReportConverged: () => true,
  reconcileInstalledPacks: (
    await vi.importActual<
      typeof import("../../../../packages/api/src/services/reconcile-installed-packs.js")
    >("../../../../packages/api/src/services/reconcile-installed-packs.js")
  ).reconcileInstalledPacks,
  resolveTemplateCatalog: async () => null,
  readOverlayLedger: () => [],
  applyTemplateRules: async () => [],
  templateRulesConverged: () => true,
  baseDefaultsVersion: () => "h-base",
  isSuperseded: () => false,
  noteBaseDefaultsAtStart: h.base,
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
import { appliedPackageVersion } from "../../../../packages/api/src/services/applied-package-version.js";
import {
  readTemplateState,
  reconcileWorkspaceFromDefinition,
} from "@synap/database";
import { __forgetTemplateBodiesForTest } from "../../../../packages/api/src/services/capabilities/resolve-workspace-template.js";
import { reconcileWorkspacesToTemplates } from "./reconcile-workspaces-to-templates.js";

const OWNER = randomUUID();
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const space = (slug: string, version: string | null) =>
  spaceWith(slug, {
    packageSlug: slug,
    ...(version ? { packageVersion: version } : {}),
  });

/** A space known only by its subtype: installed before spaces had a slug. */
const spaceBySubtype = (slug: string) =>
  spaceWith(null, { workspaceSubtype: slug });

/** A space with no template of its own, and one extension with no version. */
const spaceWithExtension = (slug: string) =>
  spaceWith(null, {
    installedPacks: [{ slug, version: null, installedAt: "t0" }],
  });

async function spaceWith(
  slug: string | null,
  settings: Record<string, unknown>
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Space',$2,$3,$4::jsonb)`,
    [
      id,
      OWNER,
      slug,
      // Known to the pod: what a template adds from here on is new, so a start
      // brings its kinds. Its views wait for a yes.
      JSON.stringify({
        templateGiven: Object.fromEntries(
          ["crm", "grants", "content-os"].map((t) => [
            t,
            { given: {}, unsure: [] },
          ])
        ),
        ...settings,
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
const listed = (slug: string, view?: string, source = CATALOG) =>
  q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, definition) values ($1,'template',$2,$2,'h-new',$3::jsonb)`,
    [
      source,
      slug,
      view
        ? JSON.stringify({
            workspaceName: slug,
            ...h.content(view),
          })
        : null,
    ]
  );

/** What a start brought: the names of the kinds it made. */
const broughtTo = async (id: string) => {
  expect(await q(`select id from views`)).toEqual([]);
  return (
    await q<{ name: string }>(
      `select display_name as name from profiles where workspace_id = $1`,
      [id]
    )
  ).map((v) => v.name);
};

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
  for (const t of ["views", "profiles", "workspace_members", "workspaces"])
    await q(`delete from ${t}`);
  await q(`delete from cp_catalog_cache`);
  h.playbooks
    .mockReset()
    .mockResolvedValue({ failed: [], results: [], missing: [] });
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

    expect(await broughtTo(id)).toEqual([]);
    expect(h.playbooks).not.toHaveBeenCalled();
    // Synap's own defaults are not in the catalog: the built-in copy is theirs.
    expect(h.base).toHaveBeenCalledTimes(1);
    expect(said(id)).toEqual(["crm"]);
  });

  it("leaves a space known only by its subtype", async () => {
    await listed("other", "Other view");
    const id = await spaceBySubtype("content-os");

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual([]);
    expect(said(id)).toEqual(["content-os"]);
  });

  it("leaves an extension with no recorded version", async () => {
    await listed("other", "Other view");
    const id = await spaceWithExtension("grants");

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual([]);
    expect(said(id)).toEqual(["grants"]);
  });

  it("still counts as served after the catalog's address changed", async () => {
    await listed("crm", "Former view", "https://former.example.test");
    const id = await space("crm", null);

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual([]);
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
    expect(await broughtTo(id)).toEqual([]);
    expect(said(id)).toEqual(["crm"]);
  });

  it("still applies what the catalog gives", async () => {
    await listed("crm", "Catalog view");
    const id = await space("crm", "h-1");

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual(["Catalog view"]);
    expect(said(id)).toEqual([]);
  });

  it("never names a space by itself, so one with a version and no name keeps it", async () => {
    await listed("content-os", "Catalog view");
    const id = await spaceWith(null, {
      workspaceSubtype: "content-os",
      packageVersion: "h-1",
    });

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual(["Catalog view"]);
    const [row] = await q<{ slug: string | null; settings: unknown }>(
      `select package_slug as slug, settings from workspaces where id = $1`,
      [id]
    );
    expect(row!.slug).toBeNull();
    expect(readTemplateState(row!.settings)).toMatchObject({
      slug: null,
      version: "h-1",
    });
  });

  it.each([
    ["offers what it offered then: left as it is", "h-new", [], ["crm"]],
    ["has moved since: applied", "h-before", ["Catalog view"], []],
  ])(
    "a space given a version the catalog did not have, when the catalog %s",
    async (_name, catalogThen, brought, left) => {
      await listed("crm", "Catalog view");
      const id = await spaceWith("crm", {
        template: {
          slug: "crm",
          version: "h-sent",
          state: "active",
          at: "t0",
          given: { crm: { version: "h-sent", catalog: catalogThen } },
        },
      });

      await reconcileWorkspacesToTemplates();

      expect(await broughtTo(id)).toEqual(brought);
      expect(said(id)).toEqual(left);
    }
  );
});

/**
 * The first start of the software that keeps a record of what a template gave,
 * on a space installed before it.
 */
describe("a space older than the record of what its template gave", () => {
  const types = (...slugs: string[]) => ({
    workspaceName: "crm",
    profiles: slugs.map((slug) => ({
      slug,
      displayName: slug,
      properties: [],
    })),
  });
  const ONE = types("lead", "quote");
  const TWO = types("lead", "quote", "invoice");
  const catalogGives = async (definition: object, version?: string) => {
    await q(`delete from cp_catalog_cache`);
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, version, definition) values ($1,'template','crm','crm',$2,$3::jsonb)`,
      [
        CATALOG,
        version ?? appliedPackageVersion(definition as never),
        JSON.stringify(definition),
      ]
    );
  };
  /** Installed whole at this version, then the person deletes "quote". */
  async function installed(asExtension: boolean, version: string) {
    const id = asExtension
      ? await spaceWith("sales", {
          packageSlug: "sales",
          packageVersion: "h-sales",
          installedPacks: [{ slug: "crm", version, installedAt: "t0" }],
        })
      : await space("crm", version);
    await reconcileWorkspaceFromDefinition({
      workspaceId: id,
      userId: OWNER,
      definition: ONE as never,
      installedByPackage: "crm",
      accepted: "install",
    });
    await q(`delete from profiles where slug = 'quote'`);
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );
    return id;
  }
  const record = async (id: string) =>
    (
      await q<{ r: { given: Record<string, string>; unsure: string[] } }>(
        `select settings->'templateGiven'->'crm' as r from workspaces where id = $1`,
        [id]
      )
    )[0]!.r;

  it.each([
    ["the space's own template", false],
    ["an extension", true],
  ])(
    "asks once about what is gone, and a new type then comes alone: %s",
    async (_name, asExtension) => {
      const id = await installed(
        asExtension,
        appliedPackageVersion(ONE as never)
      );
      await catalogGives(ONE);
      await reconcileWorkspacesToTemplates();
      const { given, unsure } = await record(id);
      expect(given).toMatchObject({ "kind:lead": "" });
      // Deleted here, or never made by the start that recorded the version.
      expect(unsure).toEqual(["kind:quote"]);

      await catalogGives(TWO);
      await reconcileWorkspacesToTemplates();
      expect((await broughtTo(id)).sort()).toEqual(["invoice", "lead"]);
    }
  );

  it.each([
    ["the content is not the recorded version's", false],
    ["an extension with a version that is not its content's", true],
  ])("asks, and brings nothing back: %s", async (_name, asExtension) => {
    const id = await installed(asExtension, "h-wrong");
    await catalogGives(ONE, "h-wrong");
    await reconcileWorkspacesToTemplates();
    expect((await record(id)).unsure).toEqual(["kind:quote"]);
    expect(await broughtTo(id)).toEqual(["lead"]);
  });
});

describe("a space known only by its old subtype", () => {
  const savedAs = async (id: string) => {
    const [row] = await q<{ package_slug: string | null; slug: string | null }>(
      `select package_slug, settings #>> '{template,slug}' as slug from workspaces where id = $1`,
      [id]
    );
    return row;
  };

  it("is still served, and its subtype is not saved as its template", async () => {
    await listed("content-os", "Catalog view");
    const id = await spaceBySubtype("content-os");

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual(["Catalog view"]);
    expect(await savedAs(id)).toEqual({ package_slug: null, slug: null });
  });

  it("is left alone when several real templates declare that subtype", async () => {
    // `crm` is the subtype of CRM, and of the extensions that made spaces.
    await listed("crm", "A guess");
    const id = await spaceBySubtype("crm");

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual([]);
    expect(h.playbooks).not.toHaveBeenCalled();
    expect(await savedAs(id)).toEqual({ package_slug: null, slug: null });
  });
});

/**
 * A pod rolled back to an older image still lists the newest version ("h-new")
 * and asks for it by name at start. The control plane answers with the last
 * version of the pod's level, whole, never "not found"
 * (control-plane-api `packages.pod-level.pglite.test.ts`, "a rolled-back pod").
 */
describe("a pod rolled back below the newest version's level", () => {
  const answering = (answer: () => Response) =>
    vi.mocked(fetch).mockImplementation(async (url) => {
      expect(String(url)).toBe(`${CATALOG}/api/packages/crm/h-new`);
      return answer();
    });
  // The resolver keeps an admitted body by (source, slug, version): the first
  // test's answer would serve the second one's refusal.
  beforeEach(() => __forgetTemplateBodiesForTest());
  afterEach(() => {
    vi.mocked(fetch).mockImplementation(
      async () => new Response("down", { status: 503 })
    );
  });

  it("starts on its own level's version: neither the newest nor the built-in copy", async () => {
    await listed("crm");
    const id = await space("crm", "h-new");
    const content = h.content("Kept view");
    answering(() =>
      Response.json({
        package: {
          slug: "crm",
          version: "h-1",
          definition: { workspaceName: "crm", ...content },
        },
      })
    );

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual([content.profiles[0]!.displayName]);
    expect(said(id)).toEqual([]);
  });

  it("a refusal instead leaves the space as it is, and says so", async () => {
    await listed("crm");
    const id = await space("crm", "h-new");
    answering(() => Response.json({ error: "x" }, { status: 404 }));

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual([]);
    expect(said(id)).toEqual(["crm"]);
  });
});

describe("a pod Synap's catalog never served", () => {
  it("sets a space up from the built-in copy when nothing else ever served it", async () => {
    const id = await space("crm", null);

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual(["Built-in view"]);
    expect(h.base).toHaveBeenCalledTimes(1);
    expect(said(id)).toEqual([]);
  });

  it("sets an extension up from the built-in copy", async () => {
    const id = await spaceWithExtension("grants");

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual(["Built-in view"]);
    expect(said(id)).toEqual([]);
  });

  it("is not served by a source a person added", async () => {
    await listed("crm", "Their view", "acme");
    const id = await space("crm", null);

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual(["Built-in view"]);
  });

  it("leaves a space that records a catalog version (the older copy, a newer space)", async () => {
    // The cache can be emptied; the space still knows a catalog wrote it.
    const id = await space("crm", "h-1");

    await reconcileWorkspacesToTemplates();

    expect(await broughtTo(id)).toEqual([]);
    expect(said(id)).toEqual(["crm"]);
  });
});
