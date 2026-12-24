/**
 * A space-scoped recall answers ONLY from that space (report fd03bd6d).
 *
 * Live defect: `synap ask --workspace <Demo>` cited a LinkedIn post, the
 * founder's rules and personal-brand documents: pod-wide personal rows
 * (`workspace_id IS NULL`). The semantic lane admitted them three ways:
 *  - both recall halves kept `workspace_id = space OR workspace_id IS NULL`;
 *  - the graph signal walks relations with no lens at all;
 *  - the final row read (`fetchOrdered`) had no space condition.
 *
 * "In the space" is the space's browse lens (`space-lens.ts`): rows stored in
 * it, pod-wide rows wearing a live facet in it, pod-wide rows filed for it
 * (home space). Pinned here through the REAL `retrieve` → `hybridRecall` →
 * `accessScopeWhere` → `fetchOrdered` on PGlite:
 *  - with the Demo lens, only those three come back, whatever recall and the
 *    graph offered (the keyword index here admits every row, as the live
 *    index's `OR pod-wide` filter does);
 *  - with no lens, every row the owner can read still comes back.
 *
 * Stubbed, and why: the search index (`@synap/search`, returns every row),
 * the IS (no embedding: the vector half's filter is pinned in
 * `hybrid-recall.workspace-lens.test.ts`), the graph walk (returns two
 * out-of-space neighbours, so the graph gate is what is tested), the rank
 * strategy (baseline).
 *
 * What this CANNOT see: production Postgres constraints (tables are generated
 * from the Drizzle definitions without FKs/NOT NULL/enums).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
  indexHits: [] as string[],
  graphHits: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/search", () => ({
  searchService: {
    search: async () => ({
      results: h.indexHits.map((id) => ({
        collection: "entities",
        document: { id },
      })),
    }),
  },
}));
vi.mock("../../utils/intelligence-routing.js", () => ({
  getDefaultActiveService: async () => {
    throw new Error("no IS in this test");
  },
}));
vi.mock("./graph-signal.js", () => ({
  graphExpand: async () => h.graphHits.map((id) => ({ id, score: 0.5 })),
}));
vi.mock("./rank-strategy.js", () => ({
  resolveRankStrategy: async () => "baseline",
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";

const { retrieve } = await import("./retrieve.js");

const OWNER = "space-lens-owner";
const DEMO = randomUUID();
const OTHER = randomUUID();
const ROLE = randomUUID();

const E_DEMO = randomUUID(); // stored in Demo
const E_FACETED = randomUUID(); // pod-wide, wears a facet in Demo
const E_HOMED = randomUUID(); // pod-wide, filed for Demo (home space)
const E_OTHER = randomUUID(); // stored in another space
const E_PERSONAL = randomUUID(); // pod-wide personal (the LinkedIn post)
const E_LINKED = randomUUID(); // pod-wide personal, reached only by the graph

const IN_DEMO = [E_DEMO, E_FACETED, E_HOMED].sort();
const EVERYTHING = [
  E_DEMO,
  E_FACETED,
  E_HOMED,
  E_OTHER,
  E_PERSONAL,
  E_LINKED,
].sort();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  await q(`insert into users (id, email) values ($1, $2)`, [
    OWNER,
    `${OWNER}@x.test`,
  ]);
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Demo',$3),($2,'Other',$3)`,
    [DEMO, OTHER, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$5,$3,'owner')`,
    [randomUUID(), DEMO, OWNER, randomUUID(), OTHER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, workspace_id) values ($1,'client','Client','role','shared',null)`,
    [ROLE]
  );
  const rows: Array<[string, string | null, string | null, string]> = [
    [E_DEMO, DEMO, null, "Demo launch plan"],
    [E_FACETED, null, null, "Launch client (role in Demo)"],
    [E_HOMED, null, DEMO, "Launch note filed for Demo"],
    [E_OTHER, OTHER, null, "Launch plan of another space"],
    [E_PERSONAL, null, null, "LinkedIn post about the launch"],
    [E_LINKED, null, null, "Personal-brand doc linked to the launch"],
  ];
  for (const [id, ws, home, title] of rows) {
    await q(
      `insert into entities (id, user_id, workspace_id, home_workspace_id, title, type, created_at, updated_at) values ($1,$2,$3,$4,$5,'note',now(),now())`,
      [id, OWNER, ws, home, title]
    );
  }
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, deleted_at) values ($1,$2,$3,$4,$5,null)`,
    [randomUUID(), E_FACETED, ROLE, OWNER, DEMO]
  );
}, 60_000);

async function recalled(workspaceId: string | null): Promise<string[]> {
  h.indexHits = [E_DEMO, E_FACETED, E_HOMED, E_OTHER, E_PERSONAL];
  h.graphHits = [E_LINKED, E_OTHER];
  const r = await retrieve({
    query: "launch",
    userId: OWNER,
    workspaceId,
    catalog: [],
    limit: 10,
  });
  return r.entities.map((e) => e.id as string).sort();
}

describe("retrieve — a space lens answers only from the space", () => {
  it("Demo lens: only what is in Demo (stored, faceted, homed), never pod-wide personal rows, another space's, or a graph neighbour", async () => {
    expect(await recalled(DEMO)).toEqual(IN_DEMO);
  });

  it("no lens: every row the owner reads, graph neighbour included (unchanged)", async () => {
    expect(await recalled(null)).toEqual(EVERYTHING);
  });
});
