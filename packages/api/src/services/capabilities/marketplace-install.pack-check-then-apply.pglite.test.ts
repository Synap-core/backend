/**
 * A pack installs only when EVERY part of its dependency plan would: the plan
 * is checked before the first dependency is written (`pack-install-plan.ts`),
 * on a REAL engine (PGlite). Real: `applyMarketInstall` → the plan → the
 * dependency resolver → nested `applyMarketInstall` per dependency → the
 * source gate and `assertNoTakeover`. Stubbed: the signed-listing fetch (the
 * definitions are served from a map), the workspace pre-check's report, and
 * the template applier, which writes the rows an apply writes (a space and
 * its kinds) after running the REAL dependency resolver, so what a half-done
 * install leaves behind is visible.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client);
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
    /** The signed listings' definitions, by slug. */
    listed: {} as Record<string, Record<string, unknown>>,
    preflightOk: true,
    applyTemplate: vi.fn(),
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    preflightWorkspaceFromDefinition: async () => ({
      ok: h.preflightOk,
      validationErrors: h.preflightOk
        ? []
        : ["a link points at a missing kind"],
      profiles: { conflicts: [] },
    }),
  };
});
vi.mock("./market-sources.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveListedDefinition: async (entry: { slug: string }) =>
    h.listed[entry.slug],
}));
vi.mock("../template-apply/index.js", () => ({
  applyTemplate: (...args: unknown[]) => h.applyTemplate(...args),
  applyCatalogLayerTwo: async () => ({ status: "skipped" }),
}));
vi.mock("../template-apply/layer-one.js", () => ({ applyLayerOne: vi.fn() }));
vi.mock("../compose-overlay.js", () => ({ composeOntoBaseWorkspace: vi.fn() }));
vi.mock("./create-from-definition.js", () => ({
  assertPackageKeysAllowed: async () => undefined,
  loadCapabilityTemplate: async () => {
    throw new Error("not in the catalog");
  },
  createCapabilityFromDefinition: async () => ({}),
}));
vi.mock("../../routers/hub-protocol/rest/packages.js", () => ({
  PackageApplySchema: {
    safeParse: (data: unknown) => ({ success: true, data }),
  },
}));

import type { PgTable } from "drizzle-orm/pg-core";
import {
  podSettings,
  cpCatalogCache,
  workspaces,
  workspaceMembers,
  profiles,
  propertyDefs,
  skills,
  users,
  apiKeys,
} from "@synap/database/schema";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { resolvePackageDependencies } from "../package-dependency-resolver.js";
import { openPackage } from "./package-element.js";
import { applyMarketInstall } from "./marketplace-install.js";
import { planPackInstall } from "./pack-install-plan.js";

const USER = "user-1";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const PLATFORM = ["zoom", "meet", "teams"];

const kindDef = (slug: string, options?: unknown[]) => ({
  workspaceName: slug,
  profiles: [
    {
      slug: options ? "meeting" : `${slug}-kind`,
      displayName: slug,
      properties: options
        ? [{ slug: "platform", valueType: "string", enumValues: options }]
        : [],
    },
  ],
});

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      podSettings,
      cpCatalogCache,
      workspaces,
      workspaceMembers,
      profiles,
      propertyDefs,
      skills,
      // Who holds a membership is read through them.
      users,
      apiKeys,
    ] as unknown as PgTable[])
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`
    delete from pod_settings; delete from cp_catalog_cache; delete from skills;
    delete from workspaces; delete from workspace_members;
    delete from property_defs; delete from profiles;
  `);
  h.preflightOk = true;
  h.listed = {};
  h.applyTemplate.mockReset();
  // What an apply writes: its dependencies first (the REAL resolver, which
  // installs each one through a nested `applyMarketInstall`), then the space
  // and the kinds the definition declares.
  h.applyTemplate.mockImplementation(
    async (a: {
      definition: { profiles?: Array<{ slug: string }> };
      actor: { userId: string };
      catalogSource?: string;
      identity: { packageSlug: string };
    }) => {
      await resolvePackageDependencies({
        definition: a.definition as never,
        userId: a.actor.userId,
        source: a.catalogSource,
        selfSlug: a.identity.packageSlug,
      });
      const id = randomUUID();
      await q(`insert into workspaces (id, package_slug) values ($1, $2)`, [
        id,
        a.identity.packageSlug,
      ]);
      for (const p of a.definition.profiles ?? []) {
        if (p.slug === "meeting") continue; // the pod's kind, reused
        await q(
          `insert into profiles (slug, scope, owner_kind, owner_id)
           values ($1, 'shared', 'workspace', $2)`,
          [p.slug, id]
        );
      }
      return {
        workspaceId: id,
        layerOne: { created: true },
        layer2: { status: "skipped" },
      };
    }
  );
  await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
    JSON.stringify({
      marketplaceSources: [
        {
          id: "acme",
          url: "https://market.acme.test/synap-index.json",
          name: "Acme",
          trust: "trusted",
          publicKey: "k",
          keyFingerprint: "f",
          addedBy: USER,
          addedAt: "2026-10-01T00:00:00Z",
          enabled: true,
        },
      ],
      marketplaceSourceStatus: {
        acme: {
          state: "ok",
          lastSyncAt: "2026-10-13T00:00:00Z",
          lastOkAt: "2026-10-13T00:00:00Z",
          packageCount: 4,
          validUntil: "2099-01-01T00:00:00Z",
          message: null,
        },
      },
    }),
  ]);
  for (const slug of ["menteo", "alpha", "beta", "gamma"]) {
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, version, listing)
       values ('acme', 'template', $1, $1, 'v1', $2::jsonb)`,
      [
        slug,
        JSON.stringify({
          definitionUrl: `https://market.acme.test/${slug}`,
          sha256: "x",
        }),
      ]
    );
  }
});

/** A pod-wide `meeting` kind with a `platform` field, owned by ANOTHER package. */
async function podMeetingKind() {
  const ws = randomUUID();
  await q(
    `insert into workspaces (id, package_slug) values ($1, 'acme/other')`,
    [ws]
  );
  const [p] = (
    await q<{ id: string }>(
      `insert into profiles (slug, scope, owner_kind, owner_id)
       values ('meeting', 'shared', 'workspace', $1) returning id`,
      [ws]
    )
  ).rows;
  await q(
    `insert into property_defs (slug, profile_id, constraints) values ('platform', $1, $2::jsonb)`,
    [p!.id, JSON.stringify({ enum: PLATFORM })]
  );
}

const PACK = {
  workspaceName: "Menteo",
  dependencies: [
    { slug: "alpha", relation: "require" },
    { slug: "beta", relation: "require" },
    { slug: "gamma", relation: "require" },
  ],
};

const count = async (table: string) =>
  Number(
    (await q<{ n: string }>(`select count(*) as n from ${table}`)).rows[0]!.n
  );

const install = () =>
  applyMarketInstall({
    kind: "template",
    slug: "menteo",
    source: "acme",
    userId: USER,
    workspaceId: null,
    verifiedDefinition: openPackage("template", PACK),
  });

describe("a pack checks every part of its plan before writing", () => {
  it("writes nothing when its 3rd dependency fails the takeover guard, and names it", async () => {
    await podMeetingKind();
    h.listed = {
      alpha: kindDef("alpha"),
      beta: kindDef("beta"),
      // changed options on a kind another package owns
      gamma: kindDef("gamma", [...PLATFORM, "webex"]),
    };
    const before = {
      workspaces: await count("workspaces"),
      skills: await count("skills"),
      profiles: await count("profiles"),
    };

    const err = await install().then(
      () => null,
      (e: unknown) => e as { message: string; cause?: { code?: string } }
    );

    expect(err?.cause?.code).toBe("MARKET_PACK_PREFLIGHT_FAILED");
    expect(err?.message).toContain('template "gamma"');
    expect(err?.message).toContain('"platform"');
    expect(err?.message).not.toContain('"alpha"');
    expect(h.applyTemplate).not.toHaveBeenCalled();
    expect(await count("workspaces")).toBe(before.workspaces);
    expect(await count("skills")).toBe(before.skills);
    expect(await count("profiles")).toBe(before.profiles);
  });

  it("names EVERY failing member in the one refusal", async () => {
    await podMeetingKind();
    h.listed = {
      alpha: kindDef("alpha", [...PLATFORM, "slack"]),
      beta: kindDef("beta"),
      gamma: kindDef("gamma", [...PLATFORM, "webex"]),
    };
    const err = await install().then(
      () => null,
      (e: unknown) => e as { message: string }
    );
    expect(err?.message).toContain('template "alpha"');
    expect(err?.message).toContain('template "gamma"');
    expect(err?.message).not.toContain('template "beta"');
  });

  it("refuses a member the workspace pre-check would 422", async () => {
    h.listed = {
      alpha: kindDef("alpha"),
      beta: kindDef("beta"),
      gamma: kindDef("gamma"),
    };
    h.preflightOk = false;
    await expect(install()).rejects.toThrow(/would not apply cleanly/);
    expect(h.applyTemplate).not.toHaveBeenCalled();
  });

  it("installs as before when every member passes", async () => {
    await podMeetingKind();
    h.listed = {
      alpha: kindDef("alpha"),
      beta: kindDef("beta"),
      // the same options, restated
      gamma: kindDef("gamma", [...PLATFORM].reverse()),
    };
    await install();
    const owners = (
      await q<{ package_slug: string }>(
        `select package_slug from workspaces where package_slug like 'acme/%' order by package_slug`
      )
    ).rows.map((r) => r.package_slug);
    expect(owners).toEqual([
      "acme/alpha",
      "acme/beta",
      "acme/gamma",
      "acme/menteo",
      "acme/other",
    ]);
  });
});

describe("plan[]", () => {
  it("lists the members in install order with the right actions", async () => {
    await q(
      `insert into skills (id, user_id, name, slug) values ($1, $2, 'acme/seed', 'acme/seed')`,
      [randomUUID(), USER]
    );
    await q(
      `insert into cp_catalog_cache (source, kind, slug, name, version)
       values ('acme', 'skill', 'seed', 'seed', 'v1')`
    );
    h.listed = {
      alpha: kindDef("alpha"),
      // an overlay: it composes onto alpha, which therefore comes first
      beta: {
        ...kindDef("beta"),
        dependencies: [{ slug: "alpha", relation: "compose" }],
      },
      gamma: kindDef("gamma"),
    };
    const { plan, failures } = await planPackInstall({
      definition: {
        dependencies: [
          { slug: "beta", relation: "require" },
          { slug: "seed", kind: "skill", relation: "require" },
          { slug: "gamma", relation: "require" },
        ],
      },
      userId: USER,
      source: "acme",
      workspaceId: null,
      selfSlug: "acme/menteo",
    });
    expect(failures).toEqual([]);
    expect(plan).toEqual([
      { slug: "alpha", kind: "workspace", action: "install", source: "acme" },
      { slug: "beta", kind: "workspace", action: "compose", source: "acme" },
      { slug: "seed", kind: "skill", action: "found", source: "acme" },
      { slug: "gamma", kind: "workspace", action: "install", source: "acme" },
    ]);
  });

  it("marks a dependency in no catalog absent, and fatal only from a source", async () => {
    const dependencies = [
      { slug: "ghost", kind: "skill", relation: "require" },
    ];
    const official = await planPackInstall({
      definition: { dependencies },
      userId: USER,
      workspaceId: null,
    });
    expect(official.plan).toEqual([
      { slug: "ghost", kind: "skill", action: "absent", source: "synap" },
    ]);
    expect(official.failures).toEqual([]);
    const fromSource = await planPackInstall({
      definition: { dependencies },
      userId: USER,
      source: "acme",
      workspaceId: null,
    });
    expect(fromSource.failures.map((f) => f.slug)).toEqual(["ghost"]);
  });
});
