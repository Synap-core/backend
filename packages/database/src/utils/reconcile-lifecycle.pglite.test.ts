/**
 * A catalog template's `profiles[].lifecycle` reaches a DECLARED lifecycle
 * through the REAL `reconcileWorkspaceFromDefinition` (work model L1), on
 * PGlite, driven by the REAL catalog profiles (the generated `templates.ts`).
 *
 * Pinned:
 *  - a fresh apply declares the lifecycle (`getEffectiveLifecycle` reads the
 *    catalog's categories back);
 *  - a RE-APPLY onto a profile that already exists — every live pod, once the
 *    catalog gains a declaration — declares it too. This was the dropped hop:
 *    the declaration ran only for a profile the same pass had created
 *    (`!profileIsReused`), and every existing profile resolves as reused;
 *  - a system kind the template extends (`deal`) gets the template's
 *    lifecycle on first apply;
 *  - a system kind TWO spaces reuse (`campaign`, marketing + content-os): the
 *    first space's OVERLAY is created and declared, the second reuses it (no
 *    second overlay, nothing refused); never a pod-wide base def (founder,
 *    2026-12-07: a template's lifecycle stays scoped to the space that makes
 *    it; per-space lifecycles are the deferred C9 lens); a pod already holding
 *    two overlays (none declared: the live state) declares the re-syncing
 *    space's OWN overlay;
 *  - a reused profile that already declares a lifecycle KEEPS it, reported as
 *    `kept`, which does not withhold the stamp;
 *  - the template's `lifecycle.initialStatus` becomes the status new things
 *    start in (the link default every birth door reads), on a fresh apply AND
 *    a re-apply onto a lifecycle that has none; an initial already set is
 *    kept; one that is not an option is reported, never written.
 *
 * Schema: derived from the drizzle tables, plus the 0319 one-lifecycle index.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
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
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  return { db, sql: undefined, getDb: async () => db };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import {
  reconcileWorkspaceFromDefinition,
  type ReconcileOptions,
} from "./reconcile-workspace-from-definition.js";
import { layerOneUnconvergedLines } from "./lifecycle-convergence.js";
import { ProfileResolutionService } from "../services/profile-resolution-service.js";
import { buildStoredConstraints } from "./property-enum.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = async <T = any>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

type CatalogProfile = {
  slug: string;
  lifecycle?: {
    property: string;
    options: Array<{ key: string; category: string; humanOnly?: boolean }>;
    initialStatus?: string;
  };
  [k: string]: unknown;
};
let catalog: Record<string, { profiles: CatalogProfile[] }>;
const profileOf = (template: string, slug: string) =>
  catalog[template].profiles.find((p) => p.slug === slug)!;

const USER = "user-l1c";
let WS: string;

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one this door reads.
      }
    }
  }
  // The composite keys the doors' ON CONFLICT targets name, and 0319's
  // one-lifecycle index.
  await h.client!.exec(`
    create unique index if not exists profile_properties_pk
      on profile_properties (profile_id, property_def_id);
    create unique index if not exists space_access_pk
      on space_access (object_type, object_id, workspace_id);
    create unique index if not exists profile_properties_one_lifecycle_uniq
      on profile_properties (profile_id) where is_lifecycle;
  `);
  ({ WORKSPACE_TEMPLATES: catalog } =
    (await import("../../../../../synap-app/packages/workspace-templates/src/templates.js")) as unknown as {
      WORKSPACE_TEMPLATES: typeof catalog;
    });
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from profile_properties; delete from property_defs; delete from space_access; delete from profiles; delete from workspaces;`
  );
  WS = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, 'CRM', $2, '{}'::jsonb, now(), now())`,
    [WS, USER]
  );
});

const reconcile = (
  profiles: CatalogProfile[],
  opts: Partial<ReconcileOptions> = {}
) =>
  reconcileWorkspaceFromDefinition({
    workspaceId: WS,
    userId: USER,
    definition: { profiles } as never,
    // An update a person accepted; what a start does is said where it differs.
    accepted: "update",
    ...opts,
  });

async function lifecycleOf(slug: string) {
  const [p] = await q<{ id: string }>(
    `select id from profiles where slug = $1 and is_active`,
    [slug]
  );
  return new ProfileResolutionService(h.db as never).getEffectiveLifecycle(
    p.id
  );
}

const categoriesOf = (
  lc: { options: Array<{ key: string; category: string }> } | null
) => Object.fromEntries((lc?.options ?? []).map((o) => [o.key, o.category]));

describe("reconcile declares the catalog lifecycle", () => {
  it("non-vacuity: the real catalog declares the profiles this suite drives", () => {
    expect(profileOf("foundation", "lead").lifecycle?.property).toBe(
      "leadStage"
    );
    expect(profileOf("foundation", "client").lifecycle?.property).toBe(
      "clientStatus"
    );
    expect(profileOf("crm", "deal").lifecycle?.property).toBe(
      "commercialStage"
    );
  });

  it("a fresh apply declares it, with the catalog's categories", async () => {
    const lead = profileOf("foundation", "lead");
    const report = await reconcile([lead]);
    expect(report.properties.lifecycles?.declared).toEqual([
      { profile: "lead", property: "leadStage" },
    ]);
    const lc = await lifecycleOf("lead");
    expect(lc?.propertySlug).toBe("leadStage");
    expect(categoriesOf(lc)).toEqual(
      Object.fromEntries(
        lead.lifecycle!.options.map((o) => [o.key, o.category])
      )
    );
  });

  it("a RE-APPLY onto an existing profile declares it (every live pod)", async () => {
    const client = profileOf("foundation", "client");
    const { lifecycle: _lc, ...before } = client;
    // The pod installed the template before it declared a lifecycle.
    await reconcile([before as CatalogProfile]);
    expect(await lifecycleOf("client")).toBeNull();

    const report = await reconcile([client]);
    expect(report.profiles.reused).toContain("client");
    expect(report.properties.lifecycles?.declared).toEqual([
      { profile: "client", property: "clientStatus" },
    ]);
    const lc = await lifecycleOf("client");
    expect(lc?.propertySlug).toBe("clientStatus");
    expect(categoriesOf(lc).churned).toBe("lost");
    expect(lc?.unclassified).toEqual([]);
  });

  it("a system kind the template extends (deal) gets the template's lifecycle", async () => {
    await q(
      `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, is_active, profile_kind)
       values (gen_random_uuid(), 'deal', 'Deal', 'system', null, 'system', true, 'kind')`
    );
    const report = await reconcile([profileOf("crm", "deal")]);
    expect(report.profiles.reused).toContain("deal");
    const lc = await lifecycleOf("deal");
    expect(lc?.propertySlug).toBe("commercialStage");
    expect(lc?.options.find((o) => o.key === "lost")).toMatchObject({
      category: "lost",
      humanOnly: true,
    });
  });

  describe("a system kind TWO spaces reuse (campaign: marketing + content-os, 2026-12-07)", () => {
    // The kind the w4 conversion seeds: a system row with NO property defs, so
    // every template that declares it REUSES it.
    const seedCampaign = () =>
      q(
        `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, is_active, profile_kind)
         values (gen_random_uuid(), 'campaign', 'Campaign', 'system', null, 'system', true, 'kind')`
      );
    const secondSpace = async (): Promise<string> => {
      const id = randomUUID();
      await q(
        `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
         values ($1, 'Content OS', $2, '{}'::jsonb, now(), now())`,
        [id, USER]
      );
      return id;
    };
    const reconcileIn = (workspaceId: string, profiles: CatalogProfile[]) =>
      reconcileWorkspaceFromDefinition({
        workspaceId,
        userId: USER,
        definition: { profiles } as never,
        accepted: "update",
      });
    /** Every campaign-status def of the kind, linked or not; WS's first. */
    const statusDefs = async () =>
      (
        await q<{ workspace_id: string | null; is_lifecycle: boolean | null }>(
          `select pd.workspace_id, pp.is_lifecycle
             from property_defs pd
             join profiles p on p.id = pd.profile_id
             left join profile_properties pp
               on pp.property_def_id = pd.id and pp.profile_id = p.id
            where p.slug = 'campaign' and pd.slug = 'campaign-status'`
        )
      ).sort(
        (a, b) => Number(b.workspace_id === WS) - Number(a.workspace_id === WS)
      );
    const strip = (p: CatalogProfile) => {
      const { lifecycle: _lc, ...rest } = p;
      return rest as CatalogProfile;
    };

    it("non-vacuity: both real templates declare campaign's lifecycle on campaign-status", () => {
      expect(
        profileOf("marketing-campaign", "campaign").lifecycle?.property
      ).toBe("campaign-status");
      expect(profileOf("content-os", "campaign").lifecycle?.property).toBe(
        "campaign-status"
      );
    });

    it("a system kind with no defs gets the applying space's OVERLAY, never a base def", async () => {
      await seedCampaign();
      const report = await reconcileIn(WS, [
        profileOf("marketing-campaign", "campaign"),
      ]);
      expect(report.profiles.reused).toContain("campaign");
      expect(report.properties.lifecycles?.declared).toEqual([
        { profile: "campaign", property: "campaign-status" },
      ]);
      expect(await statusDefs()).toEqual([
        { workspace_id: WS, is_lifecycle: true },
      ]);
      const [{ n }] = await q<{ n: number }>(
        `select count(*)::int as n from property_defs
          where slug = 'campaign-status' and workspace_id is null`
      );
      expect(n).toBe(0);
    });

    it("the second space reuses the declared overlay: no second overlay, nothing refused", async () => {
      await seedCampaign();
      const marketing = profileOf("marketing-campaign", "campaign");
      const first = await reconcileIn(WS, [marketing]);
      const other = await secondSpace();
      const second = await reconcileIn(other, [
        profileOf("content-os", "campaign"),
      ]);
      expect(second.profiles.reused).toContain("campaign");
      expect(first.properties.lifecycles?.refused).toEqual([]);
      expect(second.properties.lifecycles?.refused).toEqual([]);
      // ONE def: the first space's overlay, the declared lifecycle.
      expect(await statusDefs()).toEqual([
        { workspace_id: WS, is_lifecycle: true },
      ]);
      const lc = await lifecycleOf("campaign");
      expect(lc?.propertySlug).toBe("campaign-status");
      expect(categoriesOf(lc)).toEqual(
        Object.fromEntries(
          marketing.lifecycle!.options.map((o) => [o.key, o.category])
        )
      );
    });

    it("two overlays, none declared (the live state): the re-syncing space declares its OWN overlay", async () => {
      await seedCampaign();
      const other = await secondSpace();
      // Both spaces installed while their templates declared no lifecycle:
      // each added its own overlay of campaign-status.
      await reconcileIn(WS, [
        strip(profileOf("marketing-campaign", "campaign")),
      ]);
      await reconcileIn(other, [strip(profileOf("content-os", "campaign"))]);
      expect(await statusDefs()).toEqual([
        { workspace_id: WS, is_lifecycle: false },
        { workspace_id: other, is_lifecycle: false },
      ]);
      expect(await lifecycleOf("campaign")).toBeNull();

      const report = await reconcileIn(WS, [
        profileOf("marketing-campaign", "campaign"),
      ]);
      expect(report.properties.lifecycles?.refused).toEqual([]);
      expect(report.properties.lifecycles?.declared).toEqual([
        { profile: "campaign", property: "campaign-status" },
      ]);
      // WS's overlay is the lifecycle; the other stays, unflagged; no base.
      expect(await statusDefs()).toEqual([
        { workspace_id: WS, is_lifecycle: true },
        { workspace_id: other, is_lifecycle: false },
      ]);
      expect((await lifecycleOf("campaign"))?.propertySlug).toBe(
        "campaign-status"
      );
      // Converged: the other space's re-sync is not refused, adds nothing.
      const again = await reconcileIn(other, [
        profileOf("content-os", "campaign"),
      ]);
      expect(again.properties.lifecycles?.refused).toEqual([]);
      // Nothing flipped, nothing rewritten: WS still holds the lifecycle and
      // the other space's sync leaves its options alone (no churn).
      expect(await statusDefs()).toEqual([
        { workspace_id: WS, is_lifecycle: true },
        { workspace_id: other, is_lifecycle: false },
      ]);
      expect(again.properties.enumsUpdated ?? []).toEqual([]);
    });
  });

  it("a reused profile that already declares a lifecycle keeps it", async () => {
    const [task] = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, scope, workspace_id, user_id, is_active, profile_kind)
       values (gen_random_uuid(), 'task', 'Task', 'system', null, 'system', true, 'kind') returning id`
    );
    const [def] = await q<{ id: string }>(
      `insert into property_defs (id, slug, value_type, profile_id, constraints)
       values (gen_random_uuid(), 'status', 'string', $1, $2::jsonb) returning id`,
      [
        task.id,
        JSON.stringify(
          buildStoredConstraints({
            enumOptions: [
              { key: "todo", category: "open" },
              { key: "done", category: "done" },
            ],
          })
        ),
      ]
    );
    await q(
      `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, true)`,
      [task.id, def.id]
    );

    const report = await reconcile([
      {
        slug: "task",
        displayName: "Task",
        properties: [
          {
            slug: "task-status",
            label: "Status",
            valueType: "string",
            inputType: "select",
            enumValues: ["Backlog", "Done"],
          },
        ],
        lifecycle: {
          property: "task-status",
          options: [
            { key: "Backlog", category: "open" },
            { key: "Done", category: "done" },
          ],
        },
      },
    ]);
    expect(report.properties.lifecycles?.declared).toEqual([]);
    expect(report.properties.lifecycles?.refused).toEqual([]);
    expect((await lifecycleOf("task"))?.propertySlug).toBe("status");
    // Reported, never silent — and NOT a refusal: the pod's own lifecycle
    // wins by design, so it does not withhold the version stamp.
    expect(report.properties.lifecycles?.kept).toEqual([
      { profile: "task", property: "task-status", existing: "status" },
    ]);
    expect(layerOneUnconvergedLines(report)).toEqual([]);
  });
});

describe("reconcile fills the template's initial status", () => {
  const design = (initialStatus?: string): CatalogProfile => ({
    slug: "ui-design",
    displayName: "Design",
    properties: [
      {
        slug: "design-status",
        label: "Status",
        valueType: "string",
        inputType: "select",
        enumValues: ["draft", "in-review", "approved", "implemented"],
      },
    ],
    lifecycle: {
      property: "design-status",
      options: [
        { key: "draft", category: "open" },
        { key: "in-review", category: "active" },
        { key: "approved", category: "active", humanOnly: true },
        { key: "implemented", category: "done" },
      ],
      ...(initialStatus ? { initialStatus } : {}),
    },
  });

  it("a fresh apply: new designs start in the template's initial status", async () => {
    const report = await reconcile([design("draft")]);
    expect(report.properties.lifecycles?.initial).toEqual([
      { profile: "ui-design", status: "draft" },
    ]);
    expect((await lifecycleOf("ui-design"))?.initialStatus).toBe("draft");
  });

  it("a RE-APPLY onto a lifecycle declared with no initial status fills it (every live pod)", async () => {
    await reconcile([design()]);
    expect((await lifecycleOf("ui-design"))?.initialStatus).toBeNull();
    const report = await reconcile([design("draft")]);
    expect(report.profiles.reused).toContain("ui-design");
    expect(report.properties.lifecycles?.initial).toEqual([
      { profile: "ui-design", status: "draft" },
    ]);
    expect((await lifecycleOf("ui-design"))?.initialStatus).toBe("draft");
    // Converged: a third apply writes nothing.
    const again = await reconcile([design("draft")]);
    expect(again.properties.lifecycles?.initial).toBeUndefined();
  });

  it("a pod start changes neither the path nor the first status of a type the space has: both wait", async () => {
    const { lifecycle: _lc, ...before } = design();
    await reconcile([before as CatalogProfile]);
    const start = await reconcile([design()], { accepted: undefined });
    // Its states get the path's categories: a change of its own.
    expect(start.waiting).toEqual([
      'States of "Status" (Design)',
      'The path of "Design"',
    ]);
    expect(await lifecycleOf("ui-design")).toBeNull();

    await reconcile([design()]);
    const next = await reconcile([design("draft")], { accepted: undefined });
    expect(next.waiting).toEqual(['The first status of "Design": draft']);
    expect((await lifecycleOf("ui-design"))?.initialStatus).toBeNull();
  });

  it("an initial status already set (a person's choice) is kept", async () => {
    await reconcile([design()]);
    await q(
      `update profile_properties set default_value = '"in-review"'::jsonb where is_lifecycle`
    );
    const report = await reconcile([design("draft")]);
    expect(report.properties.lifecycles?.initial).toBeUndefined();
    expect((await lifecycleOf("ui-design"))?.initialStatus).toBe("in-review");
  });

  it("an initial status that is not an option is reported, never written", async () => {
    const report = await reconcile([design("nope")]);
    expect(report.properties.lifecycles?.refused).toEqual([
      {
        profile: "ui-design",
        reason: expect.stringMatching(/^initialStatus: "nope" is not one/),
      },
    ]);
    expect((await lifecycleOf("ui-design"))?.initialStatus).toBeNull();
  });
});

describe("an update says which states it adds to a field the space has", () => {
  const deal = (states: Array<[string, string]>): CatalogProfile => ({
    slug: "deal-stages",
    displayName: "Deal",
    properties: [
      {
        slug: "deal-stage",
        label: "Stage",
        valueType: "string",
        inputType: "select",
        enumValues: states.map(([k]) => k),
        enumOptions: states.map(([key, label]) => ({
          key,
          label,
          category: "open",
        })),
      },
    ],
  });
  const first: Array<[string, string]> = [["lead", "Lead"]];
  const more: Array<[string, string]> = [
    ["lead", "Lead"],
    ["booked", "Meeting booked"],
  ];

  it("names each added option in the report and in the waiting line", async () => {
    await reconcile([deal(first)]);
    const start = await reconcile([deal(more)], { accepted: undefined });
    expect(start.waiting).toEqual([
      'States of "Stage" (Deal): adds "Meeting booked"',
    ]);
    const update = await reconcile([deal(more)], { dryRun: true });
    expect(update.properties.enumsUpdated).toEqual([
      {
        profile: "deal-stages",
        slug: "deal-stage",
        added: [{ key: "booked", label: "Meeting booked" }],
      },
    ]);
  });

  it("says at most three names, then how many more", async () => {
    await reconcile([deal(first)]);
    const many: Array<[string, string]> = [
      ["lead", "Lead"],
      ...["a", "b", "c", "d", "e"].map((k): [string, string] => [
        k,
        k.toUpperCase(),
      ]),
    ];
    const start = await reconcile([deal(many)], { accepted: undefined });
    expect(start.waiting).toEqual([
      'States of "Stage" (Deal): adds "A", "B", "C" and 2 more',
    ]);
  });
});
