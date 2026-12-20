/**
 * A pack installed from an ADDED catalog source resolves its dependencies from
 * that source, on a REAL engine (PGlite): the catalog cache rows, the source
 * settings (`resolveMarketSource`), the pod's skills and the subtype lookup
 * are real SQL.
 *
 * Pinned:
 *   - a source `acme` lists an overlay, a skill and a pack that requires both:
 *     installing the pack installs both from `acme` (through the ONE install
 *     door, with the source, so they are stamped `acme/<slug>`);
 *   - an official slug wins over the same slug in `acme` (a source never
 *     shadows it), for a skill and for a workspace template;
 *   - a `require` that is in neither catalog REFUSES a package from a source
 *     before anything is written, naming the slug — an official package keeps
 *     the non-fatal `required-absent`;
 *   - a `require`d OVERLAY is ensured by its package slug, never matched by a
 *     workspace that merely carries its slug as a subtype.
 *
 * Stubbed: the install door (`applyMarketInstall` is a recorder that writes
 * the skill the way the real one stamps it), the official template resolver,
 * layer 1 and layer 2 (what runs once a dependency is chosen is not the point).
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
    /** Every call the resolver made to the install door. */
    installs: [] as Array<{ kind: string; slug: string; source?: string }>,
    /** The official templates the stubbed resolver knows, by slug. */
    officialTemplates: {} as Record<
      string,
      { dependencies: Array<{ slug: string; relation?: string }> }
    >,
    applyLayerOne: vi.fn(),
    composeOnto: vi.fn(),
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("./capabilities/marketplace-install.js", () => ({
  resolveInstalledFlag: async () => false,
  applyMarketInstall: async (input: {
    kind: string;
    slug: string;
    source?: string;
  }) => {
    h.installs.push({
      kind: input.kind,
      slug: input.slug,
      source: input.source,
    });
    const stamped = input.source ? `${input.source}/${input.slug}` : input.slug;
    if (input.kind === "skill") {
      if (input.slug === "ghost") throw new Error("not in the catalog");
      if (input.source !== "acme" && input.source !== undefined)
        throw new Error("unexpected source");
      await h.client!.query(
        `insert into skills (id, workspace_id, slug) values ($1, null, $2)`,
        [randomUUID(), stamped]
      );
      return { kind: "skill" };
    }
    return { kind: input.kind, workspaceId: `ws-${stamped}`, created: true };
  },
}));
vi.mock("./capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) => {
    const tpl = h.officialTemplates[slug];
    return tpl
      ? {
          source: "bundle",
          dependencies: tpl.dependencies,
          workspaceDefinition: {},
          packageDefinition: {},
        }
      : null;
  },
}));
vi.mock("./template-apply/layer-one.js", () => ({
  applyLayerOne: h.applyLayerOne,
}));
vi.mock("./compose-overlay.js", () => ({
  composeOntoBaseWorkspace: h.composeOnto,
}));
vi.mock("./template-apply/index.js", () => ({
  applyCatalogLayerTwo: async () => ({ status: "skipped" }),
}));
vi.mock("./capabilities/create-from-definition.js", () => ({
  loadCapabilityTemplate: async () => {
    throw new Error("not in the catalog");
  },
  createCapabilityFromDefinition: async () => ({}),
}));

import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { resolvePackageDependencies } from "./package-dependency-resolver.js";

const USER = "user-1";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(`
    create table pod_settings (
      id uuid primary key default gen_random_uuid(),
      settings jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table cp_catalog_cache (
      id uuid primary key default gen_random_uuid(),
      source text not null, kind text not null, slug text not null,
      name text not null, description text, version text, tier text,
      vendor text, tags text[], content_hash text, definition jsonb,
      listing jsonb, retired_at timestamptz, replaced_by_slug text,
      retired_reason text, synced_at timestamptz not null default now()
    );
    create table skills (
      id uuid primary key, workspace_id uuid, slug text
    );
    create table workspaces (
      id uuid primary key, owner_id text, created_at timestamptz default now(),
      settings jsonb not null default '{}'::jsonb
    );
    create table workspace_members (
      workspace_id uuid not null, user_id text not null, role text not null
    );
  `);
}, 120_000);

const listed = (source: string, kind: string, slug: string) =>
  q(
    `insert into cp_catalog_cache (source, kind, slug, name, version)
     values ($1, $2, $3, $3, 'v1')`,
    [source, kind, slug]
  );

beforeEach(async () => {
  await h.client!.exec(`
    delete from pod_settings; delete from cp_catalog_cache; delete from skills;
    delete from workspaces; delete from workspace_members;
  `);
  h.installs.length = 0;
  h.officialTemplates = {};
  h.applyLayerOne.mockReset();
  h.composeOnto.mockReset();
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
          packageCount: 3,
          validUntil: "2099-01-01T00:00:00Z",
          message: null,
        },
      },
    }),
  ]);
});

const PACK = (
  deps: Array<{ slug: string; kind?: string; relation?: string }>
) => ({
  dependencies: deps,
  _meta: { slug: "acme/pack" },
});

const skillRows = async () =>
  (await q<{ slug: string }>(`select slug from skills order by slug`)).rows.map(
    (r) => r.slug
  );

describe("a pack from an added source resolves its dependencies from it", () => {
  it("installs a listed overlay and a listed skill from the source", async () => {
    await listed("acme", "template", "overlay");
    await listed("acme", "skill", "writer");

    const res = await resolvePackageDependencies({
      definition: PACK([
        { slug: "overlay", kind: "workspace", relation: "require" },
        { slug: "writer", kind: "skill", relation: "require" },
      ]),
      userId: USER,
      source: "acme",
      selfSlug: "acme/pack",
    });

    expect(h.installs).toEqual([
      { kind: "template", slug: "overlay", source: "acme" },
      { kind: "skill", slug: "writer", source: "acme" },
    ]);
    expect(res.installed.map((d) => [d.slug, d.action])).toEqual([
      ["overlay", "installed"],
      ["writer", "installed"],
    ]);
    // Stamped as the source's, never as a bare (official) slug.
    expect(await skillRows()).toEqual(["acme/writer"]);
  });

  it("re-installing finds the skill the source already stamped", async () => {
    await listed("acme", "skill", "writer");
    const run = () =>
      resolvePackageDependencies({
        definition: PACK([{ slug: "writer", kind: "skill" }]),
        userId: USER,
        source: "acme",
        selfSlug: "acme/pack",
      });
    await run();
    const again = await run();
    expect(again.installed[0]?.action).toBe("found");
    expect(h.installs).toHaveLength(1);
  });

  it("an official skill wins over the same slug in the source", async () => {
    await listed(officialCatalogUrl(), "skill", "seo");
    await listed("acme", "skill", "seo");

    await resolvePackageDependencies({
      definition: PACK([{ slug: "seo", kind: "skill" }]),
      userId: USER,
      source: "acme",
      selfSlug: "acme/pack",
    });

    expect(h.installs).toEqual([
      { kind: "skill", slug: "seo", source: undefined },
    ]);
    expect(await skillRows()).toEqual(["seo"]);
  });

  it("an official workspace template wins over the same slug in the source", async () => {
    h.officialTemplates["shared"] = { dependencies: [] };
    await listed("acme", "template", "shared");
    h.applyLayerOne.mockResolvedValue({
      workspaceId: "ws-official",
      created: true,
      outcome: "created",
    });

    const res = await resolvePackageDependencies({
      definition: PACK([{ slug: "shared", kind: "workspace" }]),
      userId: USER,
      source: "acme",
      selfSlug: "acme/pack",
    });

    // Built from the official template, never installed from `acme`.
    expect(h.installs).toEqual([]);
    expect(h.applyLayerOne).toHaveBeenCalledTimes(1);
    expect(res.installed[0]).toMatchObject({
      slug: "shared",
      workspaceId: "ws-official",
    });
  });

  it("refuses a require found in neither catalog, before anything is written", async () => {
    await listed("acme", "template", "overlay");
    await listed("acme", "skill", "writer");

    await expect(
      resolvePackageDependencies({
        definition: PACK([
          { slug: "overlay", kind: "workspace" },
          { slug: "writer", kind: "skill" },
          { slug: "ghost", kind: "skill" },
        ]),
        userId: USER,
        source: "acme",
        selfSlug: "acme/pack",
      })
    ).rejects.toThrow(/"ghost"/);

    // The earlier, resolvable dependencies were NOT installed.
    expect(h.installs).toEqual([]);
    expect(await skillRows()).toEqual([]);
  });

  it("an official package keeps a missing require non-fatal", async () => {
    const res = await resolvePackageDependencies({
      definition: {
        dependencies: [{ slug: "ghost", kind: "skill" }],
        _meta: { slug: "pack" },
      },
      userId: USER,
      selfSlug: "pack",
    });
    // The official door was asked; nothing stamped from any source.
    expect(h.installs).toEqual([
      { kind: "skill", slug: "ghost", source: undefined },
    ]);
    expect(res.installed[0]).toMatchObject({
      slug: "ghost",
      action: "required-absent",
    });
  });

  it("ensures a required overlay by its package slug, not by a workspace carrying its slug as a subtype", async () => {
    h.officialTemplates["grants"] = {
      dependencies: [{ slug: "operations", relation: "compose" }],
    };
    h.officialTemplates["operations"] = { dependencies: [] };
    h.composeOnto.mockResolvedValue({});
    const space = async (subtype: string) => {
      const id = randomUUID();
      await q(
        `insert into workspaces (id, owner_id, settings) values ($1, $2, $3::jsonb)`,
        [id, USER, JSON.stringify({ workspaceSubtype: subtype })]
      );
      await q(
        `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
        [id, USER]
      );
      return id;
    };
    await space("grants");
    const ops = await space("operations");

    const res = await resolvePackageDependencies({
      definition: {
        dependencies: [{ slug: "grants", kind: "workspace" }],
        _meta: { slug: "pack" },
      },
      userId: USER,
      selfSlug: "pack",
    });

    expect(res.installed.find((d) => d.slug === "grants")).toMatchObject({
      action: "composed",
      workspaceId: ops,
    });
    expect(h.composeOnto).toHaveBeenCalledWith(
      expect.objectContaining({ composeTargetWorkspaceId: ops })
    );
  });
});
