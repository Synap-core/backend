/**
 * A definition may link to a SYSTEM profile it does not declare, through the
 * REAL `createWorkspaceFromDefinition` on PGlite.
 *
 * LIVE BUG (Synap report c2ba1917, Menteo lab pod): installing the official
 * `finance` failed with "Workspace creation failed at step
 * 'relations[revenue-stream->company]': Profile slug 'company' was not found
 * in profileMap after profile creation — this is a bug", leaving a half-built
 * space; `operations` the same at `client-briefing -> company`. The
 * cross-reference check and the preflight accept a system slug ("every pod
 * seeds it"), but the create loop filled `profileMap` from the DECLARED
 * profiles only. `company` was on the pod all along (scope system).
 *
 * The system rows are seeded by hand, as `ensureSystemProfiles` seeds them at
 * boot (scope system, no workspace). Reachability: each link is read back from
 * `profile_relations`, onto the system row's own id.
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
import {
  createWorkspaceFromDefinition,
  type WorkspaceDefinitionInput,
} from "./create-workspace-from-definition.js";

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
const system: Record<string, string> = {};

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
    create unique index if not exists profile_relations_pk
      on profile_relations (source_profile_id, target_profile_id, relation_def_id);
  `);
  await q(`insert into users (id, email) values ($1, 'sys@x.test')`, [USER]);
  // `knowledge` is left out on purpose: the refusal test needs a system slug
  // the pod does not carry.
  for (const slug of ["company", "person", "deal", "file"]) {
    const [row] = await q<{ id: string }>(
      `insert into profiles (id, slug, display_name, scope, entity_scope, workspace_id, user_id, is_active)
       values (gen_random_uuid(), $1, $1, 'system', 'pod', null, null, true) returning id`,
      [slug]
    );
    system[slug] = row!.id;
  }
}, 120_000);

/** Every edge out of a declared kind, as `target slug` (system ids mapped back). */
async function edgesFrom(slug: string): Promise<string[]> {
  const rows = await q<{ target_profile_id: string }>(
    `select pr.target_profile_id from profile_relations pr
       join profiles p on p.id = pr.source_profile_id
      where p.slug = $1`,
    [slug]
  );
  const bySystemId = Object.fromEntries(
    Object.entries(system).map(([s, id]) => [id, s])
  );
  return rows.map((r) => bySystemId[r.target_profile_id] ?? "(other)").sort();
}

const link = (source: string, target: string, type: string) => ({
  sourceProfileSlug: source,
  targetProfileSlug: target,
  type,
});

describe("create door: links to system profiles the definition does not declare", () => {
  it("finance-shaped: revenue-stream -> company and -> person land on the system rows", async () => {
    await createWorkspaceFromDefinition({
      definition: {
        workspaceName: "Finance",
        profiles: [
          { slug: "fin-account", displayName: "Account" },
          { slug: "revenue-stream", displayName: "Revenue stream" },
        ],
        entityLinks: [
          link("revenue-stream", "fin-account", "deposits_to"),
          link("revenue-stream", "company", "billed_to"),
          link("revenue-stream", "person", "billed_to"),
        ],
      },
      userId: USER,
      packageSlug: "finance",
      createdBy: "provisioning",
    });

    expect(await edgesFrom("revenue-stream")).toEqual([
      "(other)",
      "company",
      "person",
    ]);
    // No copy of a system kind is minted.
    const companies = await q(`select id from profiles where slug = 'company'`);
    expect(companies).toHaveLength(1);
  });

  it("operations-shaped (company, person, deal) and content-os-shaped (file)", async () => {
    await createWorkspaceFromDefinition({
      definition: {
        workspaceName: "Operations",
        profiles: [{ slug: "client-briefing", displayName: "Client briefing" }],
        entityLinks: [
          link("client-briefing", "company", "about"),
          link("client-briefing", "person", "prepared_for"),
          link("client-briefing", "deal", "for_deal"),
        ],
      },
      userId: USER,
      packageSlug: "operations",
      createdBy: "provisioning",
    });
    await createWorkspaceFromDefinition({
      definition: {
        workspaceName: "Content OS",
        profiles: [{ slug: "take", displayName: "Take" }],
        entityLinks: [link("take", "file", "has_media")],
      },
      userId: USER,
      packageSlug: "content-os",
      createdBy: "provisioning",
    });

    expect(await edgesFrom("client-briefing")).toEqual([
      "company",
      "deal",
      "person",
    ]);
    expect(await edgesFrom("take")).toEqual(["file"]);
  });

  it("previously-passing shapes are unchanged: declared links, and a redeclared system kind", async () => {
    await createWorkspaceFromDefinition({
      definition: {
        workspaceName: "Declared",
        profiles: [
          { slug: "pipeline-item", displayName: "Pipeline item" },
          { slug: "stage-note", displayName: "Stage note" },
          // Declared on purpose (crm declares person/company/deal): reused.
          { slug: "company", displayName: "Company", scope: "system" },
        ],
        entityLinks: [
          link("stage-note", "pipeline-item", "about"),
          link("pipeline-item", "company", "for_company"),
        ],
      },
      userId: USER,
      packageSlug: "declared",
      createdBy: "provisioning",
    });
    expect(await edgesFrom("pipeline-item")).toEqual(["company"]);
    expect(await edgesFrom("stage-note")).toEqual(["(other)"]);
    expect(
      await q(`select id from profiles where slug = 'company'`)
    ).toHaveLength(1);
  });

  it("a system slug the pod does not carry fails BEFORE the workspace row (no empty space)", async () => {
    const definition: WorkspaceDefinitionInput = {
      workspaceName: "Knowledge base",
      profiles: [{ slug: "source-note", displayName: "Source note" }],
      entityLinks: [link("source-note", "knowledge", "feeds")],
    };
    await expect(
      createWorkspaceFromDefinition({
        definition,
        userId: USER,
        packageSlug: "kb",
        createdBy: "provisioning",
      })
    ).rejects.toThrow(
      "Definition validation failed for 'kb': system profile 'knowledge' not found on this pod"
    );
    expect(
      await q(`select id from workspaces where name = 'Knowledge base'`)
    ).toEqual([]);
  });
});
