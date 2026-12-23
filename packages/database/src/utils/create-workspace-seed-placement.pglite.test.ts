/**
 * A template's SEED records land where the create door would put them, through
 * the REAL `createWorkspaceFromDefinition` on PGlite: a record of a pod-wide
 * kind sits pod-wide (`workspace_id` NULL) filed FOR the space it was installed
 * into (`home_workspace_id`), and only a workspace-scope kind is stamped with
 * the space. Before, every seed was stamped with the space, so a new pod
 * installing a template with pod-wide seeds was asked to agree to correct them.
 *
 * Reachability, not shape: the two kinds are real `profiles` rows with the
 * entity_scope the definition declares, read back by the one resolver
 * (`ProfileResolutionService.getEntityScope`); a re-run (resume) adopts the
 * pod-wide seed instead of writing a second one.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";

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
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { createWorkspaceFromDefinition } from "./create-workspace-from-definition.js";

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

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const USER = "00000000-0000-4000-8000-0000000000cc";

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one this path writes.
      }
    }
  }
  await h.client!.exec(`
    create unique index if not exists profile_properties_link
      on profile_properties (profile_id, property_def_id);
    create unique index if not exists relation_defs_slug_pod_unique
      on relation_defs (slug) where workspace_id is null;
    create unique index if not exists relation_defs_slug_workspace_unique
      on relation_defs (slug, workspace_id) where workspace_id is not null;
  `);
  await q(`insert into users (id, email) values ($1, 'seeds@x.test')`, [USER]);
}, 120_000);

const definition = {
  workspaceName: "Seeds",
  profiles: [
    { slug: "open-question", displayName: "Open question", entityScope: "pod" },
    { slug: "plan-step", displayName: "Plan step", entityScope: "workspace" },
  ],
  suggestedEntities: [
    { profileSlug: "open-question", title: "Who pays?" },
    { profileSlug: "plan-step", title: "Draft the plan" },
  ],
} as never;

describe("create door: where a template's seed records land", () => {
  it("a pod-wide kind's seed is pod-wide and filed for the space; a workspace kind's is stamped with it", async () => {
    const result = await createWorkspaceFromDefinition({
      definition,
      userId: USER,
      packageSlug: "seeds",
      createdBy: "provisioning",
    });
    const rows = await q<{
      title: string;
      workspace_id: string | null;
      home_workspace_id: string | null;
      created_by_kind: string;
    }>(
      `select title, workspace_id, home_workspace_id, created_by_kind from entities where user_id = $1 order by title`,
      [USER]
    );
    expect(rows).toEqual([
      {
        title: "Draft the plan",
        workspace_id: result.workspaceId,
        home_workspace_id: null,
        created_by_kind: "system",
      },
      {
        title: "Who pays?",
        workspace_id: null,
        home_workspace_id: result.workspaceId,
        created_by_kind: "system",
      },
    ]);
  });

  it("nothing the update page would count: no pod-wide kind has a row stamped with a space", async () => {
    const stamped = await q(
      `select e.id from entities e join profiles p on p.id = e.profile_id
       where p.entity_scope = 'pod' and e.workspace_id is not null and e.user_id = $1`,
      [USER]
    );
    expect(stamped).toEqual([]);
  });
});
