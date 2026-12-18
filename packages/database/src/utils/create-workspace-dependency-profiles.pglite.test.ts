/**
 * A definition may link to a kind its `require`d dependency declares pod-wide,
 * through the REAL `createWorkspaceFromDefinition` on PGlite.
 *
 * LIVE BUG (Synap report ad4b96dc, Menteo pack on a lab pod): applying an
 * overlay that composes the official `crm` answered 422 "Dependency resolution
 * failed" / "Definition validation failed for 'crm' (1 error): entityLink:
 * targetProfileSlug 'offer' not in definition.profiles or system profiles".
 * `crm` links `outreach-angle → offer`; `offer` is declared (`scope: shared`)
 * by `foundation`, which `crm` declares as a `require` dependency. The publish
 * validator admits a required base's pod-wide kinds
 * (`collectBaseProfileSlugs`); the create door knew only its own and the
 * system kinds, so the official `crm` could not be installed at all, as a
 * compose base or on its own.
 *
 *   Space "Foundation" declares the pod-wide `offer` and a private `mission`.
 *   Space "CRM" declares `outreach-angle` and links it to `offer`.
 *
 * Reachability, not shape: the link is asserted in `profile_relations`, onto
 * the SAME `offer` row Foundation made (no duplicate kind), and CRM's grant
 * on it is the one `space_access` row the pod-wide reuse writes.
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
  type DependencyProfileDeclaration,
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

const USER = "00000000-0000-4000-8000-0000000000bb";

/** foundation-shaped: the pod-wide `offer`, and a kind private to its space. */
const FOUNDATION_PROFILES: DependencyProfileDeclaration[] = [
  {
    slug: "offer",
    displayName: "Offer",
    scope: "shared",
    entityScope: "pod",
    properties: [{ slug: "offer-price", label: "Price", valueType: "text" }],
  },
  { slug: "mission", displayName: "Mission", scope: "WORKSPACE" },
];

/** crm-shaped: its own kind, linked to a kind it does not declare. */
const crmShaped = (target = "offer"): WorkspaceDefinitionInput => ({
  workspaceName: `CRM ${target}`,
  profiles: [{ slug: "outreach-angle", displayName: "Outreach angle" }],
  entityLinks: [
    {
      sourceProfileSlug: "outreach-angle",
      targetProfileSlug: target,
      type: "about",
      label: "About offer",
    },
  ],
});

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
  await q(`insert into users (id, email) values ($1, 'deps@x.test')`, [USER]);

  // `foundation` is installed first (the dependency step is deps-first).
  await createWorkspaceFromDefinition({
    definition: { workspaceName: "Foundation", profiles: FOUNDATION_PROFILES },
    userId: USER,
    packageSlug: "foundation",
    createdBy: "provisioning",
  });
}, 120_000);

describe("create door: a kind declared by a `require`d dependency", () => {
  it("links to the dependency's pod-wide kind (the official crm → foundation's offer)", async () => {
    const result = await createWorkspaceFromDefinition({
      definition: crmShaped(),
      userId: USER,
      packageSlug: "crm",
      createdBy: "provisioning",
      dependencyProfiles: FOUNDATION_PROFILES,
    });

    const offers = await q<{ id: string; workspace_id: string | null }>(
      `select id, workspace_id from profiles where slug = 'offer'`
    );
    // The dependency's row is reused, never a second `offer`.
    expect(offers).toHaveLength(1);
    const offerId = offers[0]!.id;

    const [angle] = await q<{ id: string }>(
      `select id from profiles where slug = 'outreach-angle'`
    );
    const links = await q<{ source_profile_id: string }>(
      `select source_profile_id from profile_relations where target_profile_id = $1`,
      [offerId]
    );
    expect(links.map((l) => l.source_profile_id)).toEqual([angle!.id]);

    // CRM is granted the pod-wide kind it links to (shared kinds are
    // grant-gated): the grant the reuse writes, not a copy.
    const grants = await q<{ object_id: string }>(
      `select object_id from space_access where object_type = 'profile' and workspace_id = $1 and object_id = $2`,
      [result.workspaceId, offerId]
    );
    expect(grants).toHaveLength(1);
    // A reference carries no body: the dependency owns offer's properties.
    const props = await q(
      `select pd.slug from property_defs pd where pd.profile_id = $1 and pd.workspace_id = $2`,
      [offerId, result.workspaceId]
    );
    expect(props).toEqual([]);
  });

  it("still refuses the link when no dependency declares the kind", async () => {
    await expect(
      createWorkspaceFromDefinition({
        definition: crmShaped(),
        userId: USER,
        packageSlug: "crm-no-deps",
        createdBy: "provisioning",
      })
    ).rejects.toThrow(
      "Definition validation failed for 'crm-no-deps' (1 error):\n  • entityLink: targetProfileSlug 'offer' not in definition.profiles or system profiles"
    );
  });

  it("refuses a kind the dependency keeps in its own space (require ⇒ pod-wide kinds only)", async () => {
    await expect(
      createWorkspaceFromDefinition({
        definition: crmShaped("mission"),
        userId: USER,
        packageSlug: "crm-private",
        createdBy: "provisioning",
        dependencyProfiles: FOUNDATION_PROFILES,
      })
    ).rejects.toThrow(
      "entityLink: targetProfileSlug 'mission' not in definition.profiles or system profiles"
    );
  });
});
