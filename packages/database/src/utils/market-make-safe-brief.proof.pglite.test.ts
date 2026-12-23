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

describe("Research's declared requests, on a pod that has the space", () => {
  let next: any, old: any;
  beforeAll(async () => {
    const { toPackageDefinition } = (await import("../../../../../synap-app/packages/workspace-templates/src/define.js" as string)) as any;
    const d = toPackageDefinition("research-base");
    next = { profiles: d.profiles, onboarding: d.onboarding, workspaceSubtype: d.workspaceSubtype };
    expect(next.onboarding.intents).toHaveLength(2);
    old = structuredClone(next);
    delete old.onboarding.intents;
  });
  const apply = (definition: any) => reconcileWorkspaceFromDefinition({ workspaceId: WS, userId: USER, definition } as never);
  const brief = async () => (await q<any>(`select settings from workspaces where id = $1`, [WS]))[0].settings;
  const write = async (settings: any) => q(`update workspaces set settings = $2::jsonb where id = $1`, [WS, JSON.stringify(settings)]);
  const mine = [{ phrase: "my own request here", locale: "en" }];

  it("added when the pod has none; nothing else moves", async () => {
    await apply(old);
    const before = (await brief()).onboarding;
    const r = await apply(next);
    expect(r.brief?.outcomes).toEqual({ intents: "written" });
    expect((await brief()).onboarding).toEqual({ ...before, intents: next.onboarding.intents });
    expect(r.profiles.added).toEqual([]);
    expect(r.properties.added).toEqual([]);
    expect(r.properties.enumsUpdated).toEqual([]);
  });
  it("the person wrote their own before the update: kept", async () => {
    await apply(old);
    const st = await brief();
    st.onboarding.intents = mine;
    await write(st);
    await apply(next);
    expect((await brief()).onboarding.intents).toEqual(mine);
  });
  it("edited after the update: kept", async () => {
    await apply(next);
    const st = await brief();
    st.onboarding.intents = mine;
    await write(st);
    await apply(next);
    expect((await brief()).onboarding.intents).toEqual(mine);
  });
  it("CONTROL: when the catalog changes them again, untouched ones follow and edited ones do not", async () => {
    const later = structuredClone(next);
    later.onboarding.intents = [{ phrase: "a later catalog phrase", locale: "en" }];
    await apply(next);
    await apply(later);
    expect((await brief()).onboarding.intents).toEqual(later.onboarding.intents);
    const st = await brief();
    st.onboarding.intents = mine;
    await write(st);
    const r = await apply(next);
    expect((await brief()).onboarding.intents).toEqual(mine);
    expect(r.brief?.conflicts).toContainEqual({ field: "intents", reason: "edited" });
  });
  it("removed after the update: not brought back", async () => {
    await apply(next);
    const st = await brief();
    delete st.onboarding.intents;
    await write(st);
    await apply(next);
    expect((await brief()).onboarding.intents).toBeUndefined();
  });
});
