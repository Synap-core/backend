/**
 * A property that DECLARES its relation links its value: the def the apply
 * pass writes (`resolvePropertyRelationDefs`, @synap/database, run by both
 * template doors) is the def the forward sync reads. On PGlite, through the
 * REAL pass and the REAL `syncPropertyToRelations`, with nothing hand-built
 * between them: the property def is born without a relation, as a template
 * apply creates it, and only the pass gives it one.
 *
 * Pinned:
 *  - a post's campaign value creates ONE `part_of_campaign` relation row;
 *    clearing it drops the row;
 *  - control: the same property with no declaration links nothing (so the
 *    link above is the declaration's doing, not a sync that links any
 *    entity_id value).
 * The apply half (both doors, re-apply, refusal) is pinned in @synap/database
 * `utils/property-declares-relation.pglite.test.ts`.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const d = drizzle(client, { schema });
  h.db = d;
  return { ...actual, db: d, getDb: async () => d };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  PropertyDefRepository,
  RelationDefRepository,
  resolvePropertyRelationDefs,
} from "@synap/database";
import { syncPropertyToRelations } from "./property-relation-sync.js";

const USER = randomUUID();
const WS = randomUUID();
const POST_PROFILE = randomUUID();
const POST = randomUUID();
const CAMPAIGN = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? type === "uuid"
        ? " primary key default gen_random_uuid()"
        : " primary key"
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const edges = async (type: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from relations where source_entity_id = $1 and target_entity_id = $2 and type = $3`,
      [POST, CAMPAIGN, type]
    )
  ).rows[0]!.n;

/** The post kind's template declaration, as a template apply passes it. */
const definition = (relation?: string) => ({
  profiles: [
    {
      slug: "post",
      properties: [
        {
          slug: "post-campaign",
          valueType: "entity_id",
          targetProfileSlug: "campaign",
          ...(relation ? { relation } : {}),
        },
      ],
    },
  ],
});

async function applyPass(relation?: string) {
  const db = h.db as never;
  return resolvePropertyRelationDefs({
    definition: definition(relation) as never,
    workspaceId: WS,
    profileMap: { post: POST_PROFILE },
    propDefRepo: new PropertyDefRepository(db),
    relDefRepo: new RelationDefRepository(db),
  });
}

const setCampaign = (from: string | null, to: string | null) =>
  syncPropertyToRelations(
    POST,
    POST_PROFILE,
    WS,
    USER,
    from ? { "post-campaign": from } : {},
    to ? { "post-campaign": to } : {}
  );

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(
    `insert into relation_defs (id, slug, display_name, workspace_id, user_id)
     values ($1, 'part_of_campaign', 'Campaign', $2, $3)`,
    [randomUUID(), WS, USER]
  );
  // Born as a template apply creates it: the profile's own def, no relation.
  await q(
    `insert into property_defs (id, slug, profile_id, workspace_id, value_type)
     values ($1, 'post-campaign', $2, null, 'entity_id')`,
    [randomUUID(), POST_PROFILE]
  );
});

describe("a declared relation links the property's value", () => {
  it("control: with no declaration, a campaign value links nothing", async () => {
    const report = await applyPass();
    expect(report).toEqual({ set: [], refused: [] });
    await setCampaign(null, CAMPAIGN);
    expect(await edges("part_of_campaign")).toBe(0);
    await setCampaign(CAMPAIGN, null);
  });

  it("once the apply declares part_of_campaign, a campaign value creates the link, and clearing it drops it", async () => {
    const report = await applyPass("part_of_campaign");
    expect(report.set).toEqual([
      { profile: "post", slug: "post-campaign", relation: "part_of_campaign" },
    ]);

    await setCampaign(null, CAMPAIGN);
    expect(await edges("part_of_campaign")).toBe(1);
    await setCampaign(null, CAMPAIGN); // the same value again: no twin
    expect(await edges("part_of_campaign")).toBe(1);

    await setCampaign(CAMPAIGN, null);
    expect(await edges("part_of_campaign")).toBe(0);
  });
});
