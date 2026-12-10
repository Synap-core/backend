/**
 * Template health's LIFECYCLE axis (`missingLifecycles`), driven through the
 * real `listWorkspaceTemplateHealth` on PGlite with the REAL catalog template
 * (`marketing-campaign`, resolved from the bundle: no cache row, no Control Plane).
 *
 * The incident (2026-12-07): `campaign` (a system kind marketing and
 * content-os both reuse) had NO lifecycle on a live pod, while health read the
 * space "current" — drift compared only the version stamp.
 *
 * Pinned:
 *  - two workspace overlays of `campaign-status`, no base, none declared (the
 *    live state): `no-lifecycle`, the space reads DRIFTED, with a warning;
 *  - the template's lifecycle declared on the overlay of the space that made
 *    it first (ANOTHER space: one designation per kind pod-wide, read
 *    whatever the lens): nothing missing, not drifted (the stamp alone
 *    decides again);
 *  - the kind's lifecycle is ANOTHER property (declareLifecycle answered
 *    `kept`): said as `other-property` with a warning, but NOT drift: no
 *    re-apply can clear it, so it never flags the space for an update;
 *  - an EXTRA live option (the pod's own, kept by the non-destructive union)
 *    is not a difference; a template option with ANOTHER category is.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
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
  return {
    ...actual,
    db,
    getDb: async () => db,
    getCatalogSyncStamps: async () => ({}),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { buildStoredConstraints } from "@synap/database";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { listWorkspaceTemplateHealth } from "../template-health.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();

type Option = { key: string; category: string; humanOnly?: boolean };
/**
 * The lifecycle `marketing.yaml` declares on `campaign`. A fixture, not the
 * bundle: the lockfile pins `@synap-core/workspace-templates` at 0.11.0, whose
 * converted definition carries no `lifecycle`, so the real bundle cannot give
 * this test a declared lifecycle here.
 */
const declared: { property: string; options: Option[] } = {
  property: "campaign-status",
  options: [
    { key: "planning", category: "open" },
    { key: "active", category: "active" },
    { key: "paused", category: "paused", humanOnly: true },
    { key: "completed", category: "done" },
    { key: "cancelled", category: "lost", humanOnly: true },
  ],
};

vi.mock("../capabilities/resolve-workspace-template.js", async () => ({
  resolveWorkspaceTemplate: async (slug: string) =>
    slug === "marketing-campaign"
      ? {
          workspaceDefinition: {
            profiles: [{ slug: "campaign", lifecycle: declared }],
          },
        }
      : null,
}));

let campaignId: string;

async function space(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Marketing',$2,$3::jsonb)`,
    [
      id,
      OWNER,
      JSON.stringify({
        template: {
          slug: "marketing-campaign",
          version: "h-1",
          state: "active",
          at: new Date().toISOString(),
        },
      }),
    ]
  );
  return id;
}

/** A `campaign-status` def on the campaign kind, linked to it. */
async function statusDef(opts: {
  workspaceId: string | null;
  options: Option[];
  isLifecycle?: boolean;
  /** The def's slug; default is the template's `campaign-status`. */
  slug?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into property_defs (id, slug, value_type, profile_id, workspace_id, constraints)
     values ($1,$5,'string',$2,$3,$4::jsonb)`,
    [
      id,
      campaignId,
      opts.workspaceId,
      JSON.stringify(buildStoredConstraints({ enumOptions: opts.options })),
      opts.slug ?? "campaign-status",
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1,$2,$3)`,
    [campaignId, id, opts.isLifecycle ?? false]
  );
  return id;
}

async function row(id: string) {
  const [r] = await listWorkspaceTemplateHealth([id]);
  return r!;
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from profile_properties; delete from property_defs; delete from profiles;`
  );
  campaignId = randomUUID();
  // The system `campaign` kind the w4 conversion seeds: no property defs.
  await q(
    `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, is_active, profile_kind, entity_scope, origin, created_at)
     values ($1,'campaign','Campaign','system',null,'system',true,'kind','pod','system',now())`,
    [campaignId]
  );
});

describe("template health — the kinds' lifecycles against the template", () => {
  it("non-vacuity: the fixture declares campaign's lifecycle with several options", () => {
    expect(declared.property).toBe("campaign-status");
    expect(declared.options.length).toBeGreaterThan(1);
  });

  it("two overlays of the lifecycle property, no base, none declared (the live pod): no-lifecycle, DRIFTED, said", async () => {
    const ws = await space();
    const other = await space();
    await statusDef({ workspaceId: ws, options: declared.options });
    await statusDef({ workspaceId: other, options: declared.options });
    const r = await row(ws);
    expect(r.missingLifecycles).toEqual([
      expect.objectContaining({
        kind: "campaign",
        reason: "no-lifecycle",
        actual: null,
        expected: expect.objectContaining({ property: "campaign-status" }),
      }),
    ]);
    expect(r.drifted).toBe(true);
    expect(r.warnings).toContain(
      'The template gives "campaign" the lifecycle "campaign-status", but "campaign" has no lifecycle on this pod.'
    );
  });

  it("the template's lifecycle declared on the declaring space's overlay (another space): nothing missing, not drifted", async () => {
    const ws = await space();
    const first = await space();
    await statusDef({
      workspaceId: first,
      options: declared.options,
      isLifecycle: true,
    });
    const r = await row(ws);
    expect(r.missingLifecycles).toEqual([]);
    expect(r.drifted).toBe(false);
    expect(r.warnings.some((w) => w.includes("lifecycle"))).toBe(false);
  });

  it("an extra option the pod added is not a difference", async () => {
    const ws = await space();
    await statusDef({
      workspaceId: ws,
      options: [...declared.options, { key: "archived", category: "lost" }],
      isLifecycle: true,
    });
    expect((await row(ws)).missingLifecycles).toEqual([]);
  });

  it("a template option with another category IS a difference", async () => {
    const ws = await space();
    const [first, ...rest] = declared.options;
    await statusDef({
      workspaceId: ws,
      options: [
        { ...first!, category: first!.category === "done" ? "lost" : "done" },
        ...rest,
      ],
      isLifecycle: true,
    });
    const r = await row(ws);
    expect(r.missingLifecycles).toEqual([
      expect.objectContaining({ kind: "campaign", reason: "options-differ" }),
    ]);
    expect(r.drifted).toBe(true);
  });

  it("the kind runs ANOTHER lifecycle property: said, but not drift (no update can clear it)", async () => {
    const ws = await space();
    await statusDef({
      workspaceId: null,
      slug: "status",
      options: [
        { key: "new", category: "open" },
        { key: "done", category: "done" },
      ],
      isLifecycle: true,
    });
    const r = await row(ws);
    expect(r.missingLifecycles).toEqual([
      expect.objectContaining({ kind: "campaign", reason: "other-property" }),
    ]);
    expect(r.drifted).toBe(false);
    expect(r.warnings.some((w) => w.includes("campaign"))).toBe(true);
  });
});
