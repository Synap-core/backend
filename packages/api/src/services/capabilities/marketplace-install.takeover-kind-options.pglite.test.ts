/**
 * The pod-wide-kind guard on a REAL engine (PGlite): a template from an added
 * source may not change the options of a field a shared kind already has, but
 * may restate them identically, and may change a kind this same package
 * created earlier (its own upgrade). Real: `applyMarketInstall` → the source
 * gate → `assertNoTakeover` → `assertNoPodWideKindChange`. Stubbed: the
 * template applier.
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
    applyTemplate: vi.fn(async () => ({
      workspaceId: "ws-new",
      layerOne: { created: true },
      layer2: { status: "skipped" },
    })),
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("../template-apply/index.js", () => ({
  applyTemplate: h.applyTemplate,
}));
vi.mock("../../routers/hub-protocol/rest/packages.js", () => ({
  PackageApplySchema: {
    safeParse: (data: unknown) => ({ success: true, data }),
  },
}));

import { applyMarketInstall } from "./marketplace-install.js";

const USER = "user-1";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const PLATFORM = ["zoom", "meet", "teams"];
const profileDef = (options: unknown[]) => ({
  slug: "meeting",
  displayName: "Meeting",
  properties: [{ slug: "platform", valueType: "string", enumValues: options }],
});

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
    create table workspaces (
      id uuid primary key, package_slug text, archived_at timestamptz
    );
    create table workspace_members (
      workspace_id uuid not null, user_id text not null, role text not null
    );
    create table profiles (
      id uuid primary key default gen_random_uuid(),
      slug text not null, scope text not null,
      owner_kind text, owner_id text
    );
    create table property_defs (
      id uuid primary key default gen_random_uuid(),
      slug text not null, profile_id uuid, workspace_id uuid,
      constraints jsonb not null default '{}'::jsonb
    );
  `);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`
    delete from pod_settings; delete from cp_catalog_cache;
    delete from workspaces; delete from workspace_members;
    delete from property_defs; delete from profiles;
  `);
  h.applyTemplate.mockClear();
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
          packageCount: 1,
          validUntil: "2099-01-01T00:00:00Z",
          message: null,
        },
      },
    }),
  ]);
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, listing)
     values ('acme', 'template', 'crm', 'CRM', 'v1', $1::jsonb)`,
    [
      JSON.stringify({
        definitionUrl: "https://market.acme.test/d",
        sha256: "x",
      }),
    ]
  );
});


/** A pod-wide `meeting` kind with a `platform` field, owned by `owner`. */
async function podKind(
  options: unknown[],
  owner: { packageSlug?: string } = {}
) {
  const ws = randomUUID();
  await q(`insert into workspaces (id, package_slug) values ($1, $2)`, [
    ws,
    owner.packageSlug ?? null,
  ]);
  const [p] = (
    await q<{ id: string }>(
      `insert into profiles (slug, scope, owner_kind, owner_id)
       values ('meeting', 'shared', 'workspace', $1) returning id`,
      [ws]
    )
  ).rows;
  await q(
    `insert into property_defs (slug, profile_id, constraints) values ('platform', $1, $2::jsonb)`,
    [p!.id, JSON.stringify({ enum: options })]
  );
}

async function install(profile: Record<string, unknown>) {
  try {
    await applyMarketInstall({
      kind: "template",
      slug: "crm",
      source: "acme",
      userId: USER,
      workspaceId: null,
      verifiedDefinition: { workspaceName: "CRM", profiles: [profile] },
    });
    return null;
  } catch (err) {
    const e = err as { cause?: { code?: string }; message: string };
    if (e.cause?.code !== "MARKET_CAPABILITY_TAKEOVER") throw err;
    return e.message;
  }
}

describe("options on a field of a pod-wide kind, on PGlite", () => {
  it("lets identical options through, in any order", async () => {
    await podKind(PLATFORM);
    expect(await install(profileDef(["teams", "zoom", "meet"]))).toBeNull();
    expect(h.applyTemplate).toHaveBeenCalled();
  });

  it("refuses changed options on a kind the pod owns", async () => {
    await podKind(PLATFORM);
    const refused = await install(profileDef([...PLATFORM, "webex"]));
    expect(refused).toContain('new options for "platform" on the kind');
    expect(h.applyTemplate).not.toHaveBeenCalled();
  });

  it("refuses the same keys under a changed category", async () => {
    await podKind(PLATFORM);
    const refused = await install({
      slug: "meeting",
      properties: [
        {
          slug: "platform",
          enumOptions: PLATFORM.map((key) => ({ key, category: "done" })),
        },
      ],
    });
    expect(refused).toContain('"platform"');
  });

  it("lets this same package change a kind it created earlier", async () => {
    await podKind(PLATFORM, { packageSlug: "acme/crm" });
    expect(await install(profileDef([...PLATFORM, "webex"]))).toBeNull();
  });

  it("refuses the same change from another package's kind", async () => {
    await podKind(PLATFORM, { packageSlug: "acme/other" });
    expect(await install(profileDef([...PLATFORM, "webex"]))).toContain(
      '"platform"'
    );
  });
});
