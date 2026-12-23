/** THROWAWAY PROOF (lane M1): the software template onto a pod that has the old one, on v1.2.13. */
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
  // The settings door writes its event through the raw client: give it one, on
  // the same database, so the event is really stored (it was `undefined`).
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  return { db, sql, getDb: async () => db };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import { lifecycleRefusalLines } from "./lifecycle-convergence.js";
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
    `delete from entities; delete from views; delete from profile_properties; delete from property_defs; delete from space_access; delete from profiles; delete from workspaces;`
  );
  WS = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, 'CRM', $2, '{}'::jsonb, now(), now())`,
    [WS, USER]
  );
});

const reconcile = (profiles: CatalogProfile[]) =>
  reconcileWorkspaceFromDefinition({
    workspaceId: WS,
    userId: USER,
    definition: { profiles } as never,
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

const strip = (def: any) => {
  const old = structuredClone(def);
  const app = old.profiles.find((p: any) => p.slug === "devplane_app");
  delete app.lifecycle;
  app.properties = app.properties.filter((p: any) => p.slug !== "softwareType");
  app.properties.find((p: any) => p.slug === "appStatus").enumValues = ["planning", "active", "deprecated", "archived"];
  old.views = (old.views ?? []).filter((v: any) => v.name !== "Software board");
  old.intent = { ...old.intent, primary: "devplane_feature" };
  return old;
};
const apply = (definition: any) =>
  reconcileWorkspaceFromDefinition({ workspaceId: WS, userId: USER, definition } as never);
const appId = async () => (await q<{ id: string }>(`select id from profiles where slug = 'devplane_app' and is_active`))[0]!.id;

describe("an installed pod takes the software path", () => {
  let next: any;
  beforeAll(async () => {
    const { toPackageDefinition } = (await import("../../../../../synap-app/packages/workspace-templates/src/define.js" as string)) as any;
    const d = toPackageDefinition("builder-workspace");
    next = { profiles: d.profiles.filter((p: any) => ["devplane_app", "devplane_feature"].includes(p.slug)), views: d.views.filter((v: any) => ["devplane_app", "devplane_feature"].includes(v.scopeProfileSlug)), intent: d.intent, workspaceSubtype: d.workspaceSubtype, layoutConfig: d.layoutConfig };
  });

  it("records keep their state; the path, the type and the board arrive; the core app kind is untouched", async () => {
    // The core `app` kind and its pod-wide appStatus.
    const coreDef = randomUUID();
    const core = randomUUID();
    await q(`insert into profiles (id, slug, display_name, scope, is_active, profile_kind) values ($1,'app','App','system',true,'kind')`, [core]);
    await q(`insert into property_defs (id, slug, value_type, constraints) values ($1,'appStatus','string','{"enum":["draft","live","retired"]}'::jsonb)`, [coreDef]);
    await q(`insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1,$2,true)`, [core, coreDef]);

    await apply(strip(next));
    const id = await appId();
    const held: Array<string | null> = ["active", "planning", "deprecated", "archived", null];
    for (const s of held)
      await q(`insert into entities (id, user_id, workspace_id, type, profile_id, title, properties, created_at, updated_at) values ($1,$2,$3,'devplane_app',$4,$5,$6::jsonb, now(), now())`,
        [randomUUID(), USER, WS, id, String(s), JSON.stringify(s ? { appStatus: s } : {})]);
    const before = await q(`select title, properties from entities order by title`);

    const report = await apply(next);
    console.log("PROOF update", JSON.stringify({ declared: report.properties.lifecycles, enums: report.properties.enumsUpdated, added: report.properties.added, views: report.views, settings: report.settings }));
    expect(report.properties.lifecycles?.refused).toEqual([]);
    expect(report.properties.lifecycles?.declared).toContainEqual({ profile: "devplane_app", property: "appStatus" });
    expect(report.properties.added).toEqual([{ profile: "devplane_app", slug: "softwareType" }]);
    expect(report.views.added).toEqual(["Software board"]);
    expect(await q(`select title, properties from entities order by title`)).toEqual(before);
    const lc = await lifecycleOf("devplane_app");
    expect(lc?.options.map((o: any) => o.key)).toEqual(["planning", "design", "building", "active", "deprecated", "archived"]);
    const cols = await q(`select title, status, status_category from entities order by title`);
    console.log("PROOF columns", JSON.stringify(cols));
    expect((await q<any>(`select constraints from property_defs where id = $1`, [coreDef]))[0].constraints.enum).toEqual(["draft", "live", "retired"]);
    const intent = (await q<any>(`select settings from workspaces where id = $1`, [WS]))[0].settings.intent;
    expect(intent.primary).toBe("devplane_app");

    const again = await apply(next);
    expect(again.views.added).toEqual([]);
    expect(again.properties.added).toEqual([]);
    expect(again.properties.lifecycles?.declared).toEqual([]);
  });

  it("a pod that declared its own path on this kind keeps it", async () => {
    const own = structuredClone(strip(next));
    const app = own.profiles.find((p: any) => p.slug === "devplane_app");
    app.properties.push({ slug: "phase", label: "Phase", valueType: "string", inputType: "select" });
    app.lifecycle = { property: "phase", options: [{ key: "todo", category: "open" }, { key: "shipped", category: "done" }] };
    await apply(own);
    const report = await apply(next);
    expect(report.properties.lifecycles?.kept).toContainEqual({ profile: "devplane_app", property: "appStatus", existing: "phase" });
    expect((await lifecycleOf("devplane_app"))?.propertySlug).toBe("phase");
  });

  it("HAZARD: a state label the person changed is written over; a board, side menu entry or field they removed comes back", async () => {
    await apply(next);
    const id = await appId();
    const defOf = async () => (await q<any>(`select id, constraints from property_defs where slug = 'appStatus' and profile_id = $1`, [id]))[0];
    const def = await defOf();
    const options = def.constraints.enumOptions.map((o: any) => (o.key === "active" ? { ...o, label: "In production" } : o)).concat([{ key: "beta", label: "Beta", category: "active" }]);
    await q(`update property_defs set constraints = $2::jsonb where id = $1`, [def.id, JSON.stringify({ ...def.constraints, enumOptions: options, enum: options.map((o: any) => o.key) })]);
    const board = (await q<any>(`select id from views where name = 'Software board'`))[0].id;
    await q(`delete from views where id = $1`, [board]);
    const settings = (await q<any>(`select settings from workspaces where id = $1`, [WS]))[0].settings;
    const before = settings.layout?.sidebarItems ?? [];
    settings.layout.sidebarItems = before.filter((i: any) => i.label !== "Software");
    await q(`update workspaces set settings = $2::jsonb where id = $1`, [WS, JSON.stringify(settings)]);
    const field = (await q<any>(`select id from property_defs where slug = 'softwareType' and profile_id = $1`, [id]))[0].id;
    await q(`delete from profile_properties where property_def_id = $1`, [field]);
    await q(`delete from property_defs where id = $1`, [field]);

    const report = await apply(next);
    const after = (await defOf()).constraints.enumOptions;
    console.log("PROOF hazard", JSON.stringify({ before: before.map((i: any) => i.label), options: after, views: report.views.added, sidebar: report.layout.sidebarItemsAdded, fields: report.properties.added }));
    expect(after.find((o: any) => o.key === "active").label).toBe("Live");
    expect(after.some((o: any) => o.key === "beta")).toBe(true);
    expect(report.views.added).toEqual(["Software board"]);
    expect(report.layout.sidebarItemsAdded.length).toBeGreaterThan(0);
    expect(report.properties.added).toContainEqual({ profile: "devplane_app", slug: "softwareType" });
  });
});
