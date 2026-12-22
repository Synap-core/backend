/**
 * REAL-POSTGRES (PGlite) test for migration 0565 — relations keep their
 * history (design "Link state on relations" W1, decision 0180ee35). The EXPAND
 * step only: columns and a helper, no reader or writer changes.
 *
 * Each case rules a wrong migration out:
 *   - an old row reads `active` with a null `updated_at` and its own
 *     `created_at`: a migration that stamps now() (a default given on ADD
 *     COLUMN, or a backfill) claims every link changed at deploy time;
 *   - a new row is `active` with an `updated_at`;
 *   - `state` refuses a value outside `RELATION_STATES`, and the migration, the
 *     baseline and the schema list the same states;
 *   - the two 0239 unique indexes are UNTOUCHED: an ended row and an active row
 *     of one edge still collide today. This pins what W3 must change, so the
 *     contract step cannot ship by accident inside this one;
 *   - deleting a successor clears `replaced_by_link_id`;
 *   - on a fresh pod the baseline then 0565 leave the same table as 0565 on an
 *     old one, and running it twice is a no-op;
 *   - `liveRelationWhere` returns only active rows with no successor, also on
 *     an aliased table (a self-join);
 *   - the drizzle schema, the baseline and the boot coherence list name every
 *     new column, and the partial index is declared.
 *
 * What this CANNOT see: the lock timeout under real contention, the cost of the
 * check and the foreign key on a large table (size NOT measured), and every
 * reader (there are none yet: the guard `relations-reads-live` in @synap/api).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { alias, getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import {
  relations,
  RELATION_STATES,
  liveRelationWhere,
} from "./schema/relations.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const FILE = "0565_relations_state_and_history.sql";
const M0565 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");
const M0239 = read("0239_relations_edge_unique.sql");

const NEW_COLUMNS = [
  "state",
  "updated_at",
  "released_at",
  "released_by",
  "release_reason",
  "replaced_by_link_id",
] as const;

/** `relations` as it stood before 0565 (the columns the schema had). */
const PRE_0565_RELATIONS = `
CREATE TABLE relations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  workspace_id uuid,
  source_entity_id uuid,
  target_entity_id uuid,
  source_kind text NOT NULL DEFAULT 'entity',
  target_kind text NOT NULL DEFAULT 'entity',
  source_cell_id uuid,
  target_cell_id uuid,
  type text NOT NULL,
  metadata jsonb DEFAULT '{}',
  created_by_kind text,
  created_by_user_id text,
  agent_user_id text,
  source_proposal_id uuid,
  correlation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
${M0239.slice(M0239.indexOf("CREATE UNIQUE INDEX"))}
`;

/** The baseline's `relations` section, up to its first plain index. */
const BASELINE_RELATIONS = BASELINE.slice(
  BASELINE.indexOf('CREATE TABLE IF NOT EXISTS "relations"'),
  BASELINE.indexOf(
    'CREATE INDEX IF NOT EXISTS "relations_source_entity_id_idx"'
  )
);

const OLD_AT = "2026-01-02T03:04:05.000Z";
const U = "u1";
const W = "11111111-1111-1111-1111-111111111111";
const ent = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

let pg: PGlite;
let fresh: PGlite;

async function insertEdge(
  client: PGlite,
  source: string,
  target: string,
  extra = ""
): Promise<string> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO relations (user_id, workspace_id, source_entity_id, target_entity_id, type${extra ? ", state" : ""})
     VALUES ($1, $2, $3, $4, 'belongs_to'${extra ? ", $5" : ""}) RETURNING id`,
    extra ? [U, W, source, target, extra] : [U, W, source, target]
  );
  return r.rows[0]!.id;
}

async function columns(client: PGlite) {
  return (
    await client.query<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_name = 'relations' AND column_name = ANY($1)
        ORDER BY column_name`,
      [NEW_COLUMNS]
    )
  ).rows;
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(PRE_0565_RELATIONS);
  await pg.query(
    `INSERT INTO relations (user_id, workspace_id, source_entity_id, target_entity_id, type, created_at)
     VALUES ($1, $2, $3, $4, 'belongs_to', $5)`,
    [U, W, ent(1), ent(2), OLD_AT]
  );
  await pg.exec(M0565);
  await pg.exec(M0565);

  fresh = new PGlite();
  await fresh.exec(`CREATE TABLE entities (id uuid PRIMARY KEY)`);
  await fresh.exec(BASELINE_RELATIONS);
  await fresh.exec(M0565);
}, 60_000);
afterAll(async () => {
  await pg.close();
  await fresh.close();
});

describe("migration 0565 — relations keep their history", () => {
  it("non-vacuity: the fixtures are the real DDL", () => {
    expect(PRE_0565_RELATIONS).toContain("relations_entity_edge_ws_unique");
    expect(PRE_0565_RELATIONS).toContain("relations_entity_edge_pod_unique");
    expect(BASELINE_RELATIONS).toContain(
      'CREATE TABLE IF NOT EXISTS "relations"'
    );
    expect(BASELINE_RELATIONS).toContain('"relations_state_check"');
    expect(M0565).toContain('ADD COLUMN IF NOT EXISTS "state"');
  });

  it("an old row stays active, with no invented update time", async () => {
    const r = await pg.query<{
      state: string;
      updated_at: string | null;
      created_at: Date;
      released_at: string | null;
      released_by: string | null;
      release_reason: string | null;
      replaced_by_link_id: string | null;
    }>(`SELECT * FROM relations WHERE source_entity_id = $1`, [ent(1)]);
    const row = r.rows[0]!;
    expect(row.state).toBe("active");
    expect(row.updated_at).toBeNull();
    expect(new Date(row.created_at).toISOString()).toBe(OLD_AT);
    expect(row.released_at).toBeNull();
    expect(row.released_by).toBeNull();
    expect(row.release_reason).toBeNull();
    expect(row.replaced_by_link_id).toBeNull();
  });

  it("a new row is active and stamped", async () => {
    const id = await insertEdge(pg, ent(3), ent(4));
    const r = await pg.query<{ state: string; updated_at: string | null }>(
      `SELECT state, updated_at FROM relations WHERE id = $1`,
      [id]
    );
    expect(r.rows[0]!.state).toBe("active");
    expect(r.rows[0]!.updated_at).not.toBeNull();
  });

  it("state refuses a value outside RELATION_STATES, and the three places agree", async () => {
    await expect(insertEdge(pg, ent(5), ent(6), "ended")).rejects.toThrow(
      /relations_state_check/
    );
    for (const [n, state] of RELATION_STATES.entries()) {
      await expect(
        insertEdge(pg, ent(10 + n), ent(20 + n), state)
      ).resolves.toBeTruthy();
    }
    const list = RELATION_STATES.map((s) => `'${s}'`).join(", ");
    expect(M0565).toContain(`CHECK ("state" IN (${list}))`);
    expect(BASELINE_RELATIONS).toContain(`CHECK ("state" IN (${list}))`);
    const check = getTableConfig(relations).checks.find(
      (c) => c.name === "relations_state_check"
    );
    expect(check).toBeDefined();
    expect(new PgDialect().sqlToQuery(check!.value).sql).toBe(
      `state IN (${list})`
    );
  });

  it("the two 0239 unique indexes are untouched: an ended row still collides with an active one", async () => {
    await insertEdge(pg, ent(30), ent(31), "released");
    // Today an ended row blocks a new active row of the same edge. W3 (the
    // contract step) changes this; when it does, this case flips with it.
    await expect(insertEdge(pg, ent(30), ent(31), "active")).rejects.toThrow(
      /relations_entity_edge_ws_unique/
    );
    expect(M0565).not.toMatch(/DROP INDEX|CREATE UNIQUE INDEX/i);
  });

  it("deleting a successor clears replaced_by_link_id, on both paths", async () => {
    for (const [n, client] of [
      [40, pg],
      [50, fresh],
    ] as const) {
      // The baseline's relations keep their foreign keys to entities.
      if (client === fresh) {
        for (const k of [0, 1, 2])
          await fresh.query(`INSERT INTO entities (id) VALUES ($1)`, [
            ent(n + k),
          ]);
      }
      const a = await insertEdge(client, ent(n), ent(n + 1), "released");
      const b = await insertEdge(client, ent(n), ent(n + 2));
      await client.query(
        `UPDATE relations SET replaced_by_link_id = $1 WHERE id = $2`,
        [b, a]
      );
      await client.query(`DELETE FROM relations WHERE id = $1`, [b]);
      const r = await client.query<{ replaced_by_link_id: string | null }>(
        `SELECT replaced_by_link_id FROM relations WHERE id = $1`,
        [a]
      );
      expect(r.rows[0]!.replaced_by_link_id).toBeNull();
    }
  });

  it("the successor column has its partial index, on both paths", async () => {
    for (const client of [pg, fresh]) {
      const r = await client.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_relations_replaced_by'`
      );
      expect(r.rows[0]!.indexdef).toContain("replaced_by_link_id IS NOT NULL");
    }
    expect(
      getTableConfig(relations).indexes.map((i) => i.config.name)
    ).toContain("idx_relations_replaced_by");
  });

  it("the drizzle columns match the database: nullability and default, on both paths", async () => {
    const cols = getTableConfig(relations).columns;
    for (const client of [pg, fresh]) {
      for (const row of await columns(client)) {
        const col = cols.find((c) => c.name === row.column_name)!;
        expect(col, row.column_name).toBeDefined();
        expect(col.notNull, `${row.column_name} not null`).toBe(
          row.is_nullable === "NO"
        );
        expect(col.hasDefault, `${row.column_name} default`).toBe(
          row.column_default !== null
        );
      }
    }
  });

  it("on a fresh pod the baseline then 0565 leave the same new columns, and a second run changes nothing", async () => {
    expect(await columns(fresh)).toEqual(await columns(pg));
    await fresh.exec(M0565);
    expect(await columns(fresh)).toEqual(await columns(pg));
    expect((await columns(pg)).map((c) => c.column_name)).toEqual(
      [...NEW_COLUMNS].sort()
    );
  });

  it("liveRelationWhere returns only active rows with no successor", async () => {
    const client = new PGlite();
    const db = drizzle(client);
    await client.exec(PRE_0565_RELATIONS);
    await client.exec(M0565);
    const ins = (n: number, state: string) =>
      insertEdge(client, ent(100 + n), ent(200 + n), state);
    const active = await ins(1, "active");
    const released = await ins(2, "released");
    const voided = await ins(3, "voided");
    const replaced = await ins(4, "active");
    const successor = await ins(5, "active");
    await client.query(
      `UPDATE relations SET replaced_by_link_id = $1 WHERE id = $2`,
      [successor, replaced]
    );
    const live = await db
      .select({ id: relations.id })
      .from(relations)
      .where(liveRelationWhere());
    expect(live.map((r) => r.id).sort()).toEqual([active, successor].sort());
    expect(live.map((r) => r.id)).not.toContain(released);
    expect(live.map((r) => r.id)).not.toContain(voided);
    expect(live.map((r) => r.id)).not.toContain(replaced);

    // An aliased table (a self-join) filters ITS OWN side: the replaced row
    // joins its successor, and only the alias is asked to be live. A helper
    // that ignored its argument would test the replaced row itself and return
    // nothing.
    const r2 = alias(relations, "r2");
    const joined = await db
      .select({ id: relations.id })
      .from(relations)
      .innerJoin(r2, eq(r2.id, relations.replacedByLinkId))
      .where(liveRelationWhere(r2 as unknown as typeof relations));
    expect(joined.map((r) => r.id)).toEqual([replaced]);
    await client.close();
  });

  it("the schema, the baseline and the boot coherence list name every new column", () => {
    const schemaCols = getTableConfig(relations).columns.map((c) => c.name);
    for (const col of NEW_COLUMNS) {
      expect(schemaCols, `schema: ${col}`).toContain(col);
      expect(M0565, `migration: ${col}`).toContain(`"${col}"`);
      expect(BASELINE_RELATIONS, `baseline: ${col}`).toContain(`"${col}"`);
      expect(
        REQUIRED_COLUMNS.some(
          (r) =>
            r.table === "relations" && r.column === col && r.addedBy === FILE
        ),
        `coherence list: ${col}`
      ).toBe(true);
    }
  });
});
