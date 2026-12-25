/**
 * WHERE a template install lands, on PGlite with the real catalog row, the
 * real resolvers, the real layer one, the real compose door and the real 0308
 * identity indexes.
 *
 *  1. A PACK (tagged `suite`) never gets a space of its own (D8), with the
 *     catalog as the Control Plane really serves it: the definition carries
 *     `_meta: {slug}` only, and `suite` is on the catalog ROW alone. The other
 *     D8 suites hand-write `_meta.tags`, which is why they stayed green while
 *     a pack created an empty space.
 *  2. An ARCHIVED space is never an install target: a dependency on its
 *     template installs a live space beside it, same name included.
 *
 *  3. An extension switched OFF on its space is never applied again: an install
 *     of it is refused, and a dependency on it counts as present.
 *
 * Stubbed: what writes a space's structure (profiles, views), layer 2, the job
 * queue, and the catalog's HTTP body.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** Spaces the structure re-sync (a compose, or a re-install) ran on. */
  reconciled: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const events = { append: async () => undefined };
  return {
    ...actual,
    db,
    getDb: async () => db,
    withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
    reconcileWorkspaceFromDefinition: async (input: {
      workspaceId: string;
    }) => {
      h.reconciled.push(input.workspaceId);
      return { profiles: { added: [] } };
    },
    // The REAL repository insert (identity pre-check + 0308 indexes live).
    createWorkspaceFromDefinition: async (input: {
      userId: string;
      definition: { workspaceName?: string; workspaceSubtype?: string };
      packageSlug?: string;
    }) => {
      const repo = new actual.WorkspaceRepository(db as never, events as never);
      const ws = await repo.create(
        {
          name: input.definition.workspaceName ?? "New",
          ownerId: input.userId,
          settings: {
            packageSlug: input.packageSlug,
            workspaceSubtype: input.definition.workspaceSubtype,
          },
        } as never,
        input.userId
      );
      await client.query(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
        [ws.id, input.userId]
      );
      return { workspaceId: ws.id, profileIds: [], viewIds: [], entityIds: [] };
    },
  };
});
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/jobs")>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("./template-apply/index.js", () => ({
  applyCatalogLayerTwo: async () => ({ status: "skipped" }),
}));

import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { appliedPackageVersion } from "./applied-package-version.js";
import {
  __forgetTemplateBodiesForTest,
  resolveWorkspaceTemplate,
} from "./capabilities/resolve-workspace-template.js";
import { resolvePackageDependencies } from "./package-dependency-resolver.js";
import { ExtensionOffError } from "./extension-off.js";
import { materializeWorkspaceCore } from "./workspace-materialization-service.js";

const USER = randomUUID();
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

/** The bodies the catalog serves, by slug. */
const served = new Map<string, Record<string, unknown>>();

/** A template as the catalog lists it (a row without a body) and serves it. */
async function publish(
  slug: string,
  tags: string[],
  definition: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const body = {
    _meta: { slug },
    workspaceName: `Space ${slug}`,
    workspaceSubtype: slug,
    profiles: [],
    ...definition,
  };
  served.set(slug, body);
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, tags) values ($1,'template',$2,$2,'h-row',$3)`,
    [officialCatalogUrl(), slug, tags]
  );
  return body;
}

async function space(opts: {
  slug: string;
  archived?: boolean;
  createdAt?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, provisioning_proposal_id, settings, archived_at, created_at) values ($1,$2,$3,$4,$4,$5::jsonb,$6,$7)`,
    [
      id,
      `Space ${opts.slug}`,
      USER,
      opts.slug,
      JSON.stringify({
        packageSlug: opts.slug,
        workspaceSubtype: opts.slug,
      }),
      opts.archived ? "2026-11-01T00:00:00Z" : null,
      opts.createdAt ?? "2026-10-01T00:00:00Z",
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, USER]
  );
  return id;
}

const liveSpaces = async (slug: string) =>
  (
    await q<{ id: string }>(
      `select id from workspaces where package_slug = $1 and archived_at is null`,
      [slug]
    )
  ).map((r) => r.id);

const install = (slug: string) =>
  materializeWorkspaceCore({
    definition: served.get(slug) as never,
    userId: USER,
    selfSlug: slug,
    packageSlug: slug,
    proposalId: slug,
    packageVersion: "h-row",
  });

const requireTemplate = (slug: string, relation: "require" | "compose") =>
  resolvePackageDependencies({
    definition: { dependencies: [{ slug, kind: "workspace", relation }] },
    userId: USER,
    selfSlug: "the-package",
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../database/migrations/0308_workspace_identity_unique.sql"
      ),
      "utf8"
    )
  );
  await q(`insert into users (id, email) values ($1, 'u@x.test')`, [USER]);
  vi.stubGlobal("fetch", async (url: string) => {
    const slug = new URL(url).pathname.split("/")[3]!;
    const definition = served.get(slug);
    return definition
      ? Response.json({ package: { definition } })
      : new Response("{}", { status: 404 });
  });
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from cp_catalog_cache; delete from workspaces; delete from workspace_members;`
  );
  served.clear();
  // Every fixture is served as version `h-row`, whatever it holds.
  __forgetTemplateBodiesForTest();
  h.reconciled.length = 0;
});

const ON_BASE = {
  dependencies: [{ slug: "base-one", kind: "workspace", relation: "require" }],
};

describe("a pack, as the catalog serves it, never gets its own space (D8)", () => {
  it("installed directly: layered onto its first required space", async () => {
    await publish("base-one", ["base"], {});
    await publish("the-pack", ["suite", "company"], ON_BASE);

    const core = await install("the-pack");

    const [base] = await liveSpaces("base-one");
    expect(core).toMatchObject({ status: "composed", workspaceId: base });
    expect(h.reconciled).toContain(base);
    expect(await liveSpaces("the-pack")).toEqual([]);
  });

  it("installed as a dependency: layered too", async () => {
    await publish("base-one", ["base"], {});
    await publish("the-pack", ["suite", "company"], ON_BASE);

    const res = await requireTemplate("the-pack", "require");

    const [base] = await liveSpaces("base-one");
    expect(res.installed.find((d) => d.slug === "the-pack")).toMatchObject({
      action: "composed",
      workspaceId: base,
    });
    expect(await liveSpaces("the-pack")).toEqual([]);
  });

  it("a pack whose old space is active keeps using it", async () => {
    await publish("base-one", ["base"], {});
    await publish("the-pack", ["suite", "company"], ON_BASE);
    const old = await space({ slug: "the-pack" });

    const core = await install("the-pack");

    expect(core).toMatchObject({ status: "created", workspaceId: old });
    expect(await liveSpaces("the-pack")).toEqual([old]);
  });

  it("a template whose row is not tagged `suite` still gets its own space", async () => {
    await publish("base-one", ["base"], {});
    await publish("own-space", ["company"], ON_BASE);

    const core = await install("own-space");

    if (core.status !== "created")
      throw new Error(`expected a created space, got "${core.status}"`);
    expect(await liveSpaces("own-space")).toEqual([core.workspaceId]);
  });

  it("the row's name and tags change neither the template's version nor its content hash", async () => {
    const body = await publish("the-pack", ["suite", "company"], ON_BASE);

    const resolved = await resolveWorkspaceTemplate("the-pack");

    // Reachability first: they did arrive (`publish` names a row by its slug).
    expect(resolved?.packageDefinition._meta).toEqual({
      slug: "the-pack",
      name: "the-pack",
      tags: ["suite", "company"],
    });
    expect(resolved?.version).toBe("h-row");
    expect(
      appliedPackageVersion(
        resolved!.packageDefinition as unknown as Record<string, unknown>
      )
    ).toBe(appliedPackageVersion(body));
  });
});

describe("an archived space is never an install target", () => {
  it.each(["require", "compose"] as const)(
    "a `%s` on its template installs a live space of the same name beside it",
    async (relation) => {
      await publish("base-one", ["base"], {});
      const archived = await space({ slug: "base-one", archived: true });

      const res = await requireTemplate("base-one", relation);

      const live = await liveSpaces("base-one");
      expect(live).toHaveLength(1);
      expect(live).not.toContain(archived);
      expect(res.installed).toMatchObject([
        { slug: "base-one", action: "installed", workspaceId: live[0] },
      ]);
      expect(
        await q(`select name, archived_at is null as live from workspaces`)
      ).toEqual(
        expect.arrayContaining([
          { name: "Space base-one", live: true },
          { name: "Space base-one", live: false },
        ])
      );
    }
  );

  it("the active one is chosen over a more recent archived one", async () => {
    await publish("base-one", ["base"], {});
    const active = await space({ slug: "base-one" });
    await space({
      slug: "base-one",
      archived: true,
      createdAt: "2026-10-20T00:00:00Z",
    });

    const res = await requireTemplate("base-one", "compose");

    expect(res.composeTargetWorkspaceId).toBe(active);
    expect(res.installed).toMatchObject([
      { action: "found", workspaceId: active },
    ]);
  });
});

describe("an extension switched off on its space is never applied again", () => {
  const OFF = {
    at: "2026-12-22T10:00:00.000Z",
    by: "user-1",
    hidden: { kinds: [], views: [] },
    paused: { playbooks: [], automations: [] },
    removed: { homeBlocks: [], sidebarItems: [], actionButtons: [] },
  };
  const COMPOSES = {
    dependencies: [
      { slug: "base-one", kind: "workspace", relation: "compose" },
    ],
  };
  const baseWith = async (
    slug: string,
    off?: unknown,
    version: string | null = "h-row"
  ) => {
    const id = await space({ slug: "base-one" });
    await q(
      `update workspaces set settings = settings || $2::jsonb where id = $1`,
      [
        id,
        JSON.stringify({
          template: {
            slug: "base-one",
            version: "h-row",
            state: "active",
            at: "t",
            packs: [
              {
                slug,
                version,
                installedAt: "t0",
                ...(off === undefined ? {} : { off }),
              },
            ],
          },
        }),
      ]
    );
    return id;
  };
  const packsOf = async (id: string) =>
    (
      await q<{ packs: unknown }>(
        `select settings->'template'->'packs' as packs from workspaces where id = $1`,
        [id]
      )
    )[0]!.packs;

  it.each([
    ["an overlay", ["company"], COMPOSES],
    ["a pack", ["suite", "company"], ON_BASE],
  ])(
    "installing %s that is off is refused, and writes nothing",
    async (_n, tags, def) => {
      await publish("base-one", ["base"], {});
      await publish("the-ext", tags, def);
      const base = await baseWith("the-ext", OFF);

      const err = await install("the-ext").then(
        () => null,
        (e: unknown) => e
      );

      expect(err).toMatchObject({
        name: "ComposeOverlayError",
        refusalCode: "PRECONDITION_FAILED",
        cause: expect.any(ExtensionOffError),
      });
      expect(h.reconciled).toEqual([]);
      expect(await packsOf(base)).toMatchObject([
        { slug: "the-ext", off: OFF },
      ]);
    }
  );

  it.each([
    ["an overlay", ["company"], COMPOSES, OFF],
    ["a pack", ["suite", "company"], ON_BASE, OFF],
    ["an overlay whose off record is malformed", ["company"], COMPOSES, null],
  ])(
    "a dependency on %s that is off counts as present and says it is off",
    async (_n, tags, def, off) => {
      await publish("base-one", ["base"], {});
      await publish("the-ext", tags, def);
      const base = await baseWith("the-ext", off);

      const res = await requireTemplate("the-ext", "require");

      expect(res.installed.find((d) => d.slug === "the-ext")).toMatchObject({
        action: "found",
        workspaceId: base,
        message: expect.stringContaining("switched off"),
      });
      expect(h.reconciled).toEqual([]);
    }
  );

  it("the same extension without `off` is there: left untouched, and nothing says it is off", async () => {
    await publish("base-one", ["base"], {});
    await publish("the-ext", ["company"], COMPOSES);
    const base = await baseWith("the-ext");

    const res = await requireTemplate("the-ext", "require");

    const ext = res.installed.find((d) => d.slug === "the-ext");
    expect(ext).toMatchObject({ action: "found", workspaceId: base });
    expect(ext?.message ?? "").not.toContain("switched off");
    expect(h.reconciled).toEqual([]);
  });

  it("the same extension whose install never ended is applied", async () => {
    await publish("base-one", ["base"], {});
    await publish("the-ext", ["company"], COMPOSES);
    const base = await baseWith("the-ext", undefined, null);

    const res = await requireTemplate("the-ext", "require");

    expect(res.installed.find((d) => d.slug === "the-ext")).toMatchObject({
      action: "composed",
      workspaceId: base,
    });
    expect(h.reconciled).toEqual([base]);
  });

  it("another extension installed on the space leaves it off", async () => {
    await publish("base-one", ["base"], {});
    await publish("the-other", ["company"], COMPOSES);
    const base = await baseWith("the-ext", OFF);

    await install("the-other");

    expect(h.reconciled).toEqual([base]);
    expect(await packsOf(base)).toMatchObject([
      { slug: "the-ext", off: OFF },
      { slug: "the-other" },
    ]);
  });
});
