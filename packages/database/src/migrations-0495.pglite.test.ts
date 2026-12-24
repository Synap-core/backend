/**
 * REAL-POSTGRES (PGlite) test for migration 0495 — links keep their history
 * (plan "Links keep their history" W2 L1, decision 0180ee35).
 *
 * Each case rules a wrong migration out:
 *   - an old row reads `active` with a null `updated_at` and its own
 *     `created_at` — a migration that stamps now() (a default given on
 *     ADD COLUMN, or a backfill) claims every link changed at deploy time;
 *   - a new row is `active` with an `updated_at`;
 *   - `state` refuses a value outside `LINK_STATES`, and the migration, the
 *     baseline and the schema list the same states;
 *   - the unique edge index stays FULL: the previous release's bare
 *     `ON CONFLICT (cols)` and this release's predicate clause are both no-ops
 *     on a duplicate — a rollback to the previous images keeps writing links;
 *   - `LINK_UNIQUE_EDGE_CONFLICT` through Drizzle is a no-op on a duplicate;
 *   - once the index is partial (L2's change, applied here by hand) the
 *     predicate clause still finds its arbiter, a released pair takes a new
 *     row, and the bare clause fails: why every conflict site changed now;
 *   - deleting a successor clears `replaced_by_link_id`;
 *   - on a fresh pod the baseline then 0495 leave the same table;
 *   - running it twice is a no-op;
 *   - the drizzle schema, the baseline and the boot coherence list name every
 *     new column, and the boot index check finds every declared index.
 *
 * What this CANNOT see: the foreign key under concurrent deletes, the lock
 * timeout under real contention, and whether every writer in the code uses
 * the shared conflict clause (that is the tripwire
 * `__tripwires__/links-conflict-target.test.ts` in @synap/api).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  links,
  LINK_STATES,
  LINK_UNIQUE_EDGE_CONFLICT,
} from "./schema/links.js";
import {
  findMissingIndexes,
  REQUIRED_COLUMNS,
} from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const FILE = "0495_links_state_and_history.sql";
const M0495 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");
const M0126 = read("0126_playbooks_capability_substrate.sql");
const M0329 = read("0329_agent_assignment_and_pause.sql");

const EDGE_END = '("from_type", "from_id", "to_type", "to_id", "link_type");';
/** `links` as 0126 created it (table, three indexes, the full unique edge). */
const PRE_0495_LINKS = M0126.slice(
  M0126.indexOf('CREATE TABLE IF NOT EXISTS "links"'),
  M0126.indexOf(EDGE_END) + EDGE_END.length
);
/** 0329's assignment index (one agent per target per owner). */
const ASSIGNMENT_INDEX = M0329.slice(
  M0329.indexOf("CREATE UNIQUE INDEX"),
  M0329.indexOf("'assigned_to';") + "'assigned_to';".length
);
/** `links` as the baseline creates it on a fresh pod. */
const BASELINE_LINKS = BASELINE.slice(
  BASELINE.indexOf('CREATE TABLE IF NOT EXISTS "links"'),
  BASELINE.indexOf(EDGE_END) + EDGE_END.length
);

const NEW_COLUMNS = [
  "state",
  "updated_at",
  "released_at",
  "released_by",
  "release_reason",
  "settled",
  "replaced_by_link_id",
  "valid_from",
] as const;

const OLD_AT = "2026-01-02T03:04:05.000Z";
const BARE_CONFLICT = `ON CONFLICT (from_type, from_id, to_type, to_id, link_type) DO NOTHING`;
const ACTIVE_CONFLICT = `ON CONFLICT (from_type, from_id, to_type, to_id, link_type) WHERE state = 'active' DO NOTHING`;

let pg: PGlite;

/** Insert one edge between two sessions; `tail` is the conflict clause. */
async function edge(
  client: PGlite,
  from: string,
  to: string,
  tail = "",
  linkType = "blocked_by"
): Promise<number> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO links (from_type, from_id, to_type, to_id, link_type)
     VALUES ('session', $1, 'session', $2, $3) ${tail} RETURNING id`,
    [from, to, linkType]
  );
  return r.rows.length;
}

async function countPair(
  client: PGlite,
  from: string,
  to: string
): Promise<Array<{ state: string }>> {
  return (
    await client.query<{ state: string }>(
      `SELECT state FROM links WHERE from_id = $1 AND to_id = $2 ORDER BY state`,
      [from, to]
    )
  ).rows;
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(PRE_0495_LINKS);
  await pg.exec(ASSIGNMENT_INDEX);
  await pg.query(
    `INSERT INTO links (from_type, from_id, to_type, to_id, link_type, created_at)
     VALUES ('session', 'old-a', 'session', 'old-b', 'blocked_by', $1)`,
    [OLD_AT]
  );
  await pg.exec(M0495);
  await pg.exec(M0495);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0495 — links keep their history", () => {
  it("non-vacuity: the fixtures are the real DDL", () => {
    expect(PRE_0495_LINKS).toContain('CREATE TABLE IF NOT EXISTS "links"');
    expect(PRE_0495_LINKS).toContain('"idx_links_unique_edge"');
    expect(ASSIGNMENT_INDEX).toContain(
      '"idx_links_assigned_to_one_per_owner_target"'
    );
    expect(BASELINE_LINKS).toContain('"idx_links_unique_edge"');
    expect(BASELINE_LINKS).toContain('"state" text NOT NULL');
  });

  it("an old row is active, keeps its created_at, and has no updated_at", async () => {
    const r = await pg.query<{
      state: string;
      updated_at: Date | null;
      created_at: Date;
      released_at: Date | null;
      settled: unknown;
      replaced_by_link_id: string | null;
      valid_from: Date | null;
    }>(
      `SELECT state, updated_at, created_at, released_at, settled,
              replaced_by_link_id, valid_from
         FROM links WHERE from_id = 'old-a'`
    );
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0]!;
    expect(row.state).toBe("active");
    expect(row.updated_at).toBeNull();
    expect(new Date(row.created_at).toISOString()).toBe(OLD_AT);
    expect(row.released_at).toBeNull();
    expect(row.settled).toBeNull();
    expect(row.replaced_by_link_id).toBeNull();
    expect(row.valid_from).toBeNull();
  });

  it("a new row defaults to active with an updated_at; only state is NOT NULL", async () => {
    const r = await pg.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_name = 'links' AND column_name IN ('state', 'updated_at')
        ORDER BY column_name`
    );
    expect(r.rows).toEqual([
      { column_name: "state", is_nullable: "NO" },
      { column_name: "updated_at", is_nullable: "YES" },
    ]);
    await edge(pg, "fresh-a", "fresh-b");
    const [row] = (
      await pg.query<{ state: string; updated_at: Date | null }>(
        `SELECT state, updated_at FROM links WHERE from_id = 'fresh-a'`
      )
    ).rows;
    expect(row).toMatchObject({ state: "active" });
    expect(row!.updated_at).not.toBeNull();
  });

  it("state refuses a value outside LINK_STATES; migration, baseline and schema list the same states", async () => {
    await expect(
      pg.query(
        `INSERT INTO links (from_type, from_id, to_type, to_id, link_type, state)
         VALUES ('session', 'bad-a', 'session', 'bad-b', 'blocked_by', 'settled')`
      )
    ).rejects.toThrow(/links_state_check|check constraint/);
    const check = `CHECK ("state" IN (${LINK_STATES.map((s) => `'${s}'`).join(", ")}))`;
    expect(M0495).toContain(check);
    expect(BASELINE_LINKS).toContain(check);
  });

  it("the unique edge index stays full: the previous release's bare clause and this release's predicate clause both no-op", async () => {
    const idx = await pg.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE indexname IN ('idx_links_unique_edge', 'idx_links_assigned_to_one_per_owner_target')
        ORDER BY indexname`
    );
    expect(idx.rows.map((r) => r.indexname)).toEqual([
      "idx_links_assigned_to_one_per_owner_target",
      "idx_links_unique_edge",
    ]);
    expect(idx.rows[1]!.indexdef).not.toMatch(/WHERE/);
    expect(idx.rows[0]!.indexdef).not.toMatch(/state/);
    expect(await edge(pg, "full-a", "full-b")).toBe(1);
    expect(await edge(pg, "full-a", "full-b", BARE_CONFLICT)).toBe(0);
    expect(await edge(pg, "full-a", "full-b", ACTIVE_CONFLICT)).toBe(0);
    await expect(edge(pg, "full-a", "full-b")).rejects.toThrow(
      /idx_links_unique_edge|duplicate key/
    );
  });

  it("LINK_UNIQUE_EDGE_CONFLICT through Drizzle: a duplicate is a no-op", async () => {
    const db = drizzle(pg);
    const insert = () =>
      db
        .insert(links)
        .values({
          fromType: "session",
          fromId: "dz-a",
          toType: "session",
          toId: "dz-b",
          linkType: "blocked_by",
        })
        .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
        .returning({ id: links.id });
    expect(await insert()).toHaveLength(1);
    expect(await insert()).toHaveLength(0);
  });

  it("once the index is partial (L2), the predicate clause still finds it and the bare clause does not", async () => {
    const partial = new PGlite();
    try {
      await partial.exec(PRE_0495_LINKS);
      await partial.exec(M0495);
      await partial.exec(`
        DROP INDEX "idx_links_unique_edge";
        CREATE UNIQUE INDEX "idx_links_unique_edge"
          ON "links" ("from_type", "from_id", "to_type", "to_id", "link_type")
          WHERE "state" = 'active';`);
      expect(await edge(partial, "p-a", "p-b")).toBe(1);
      await expect(edge(partial, "p-a", "p-b", BARE_CONFLICT)).rejects.toThrow(
        /no unique or exclusion constraint/
      );
      expect(await edge(partial, "p-a", "p-b", ACTIVE_CONFLICT)).toBe(0);
      const db = drizzle(partial);
      const insert = () =>
        db
          .insert(links)
          .values({
            fromType: "session",
            fromId: "p-a",
            toType: "session",
            toId: "p-b",
            linkType: "blocked_by",
          })
          .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
          .returning({ id: links.id });
      expect(await insert()).toHaveLength(0);
      await partial.query(
        `UPDATE links SET state = 'released' WHERE from_id = 'p-a'`
      );
      expect(await insert()).toHaveLength(1);
      expect(await countPair(partial, "p-a", "p-b")).toEqual([
        { state: "active" },
        { state: "released" },
      ]);
    } finally {
      await partial.close();
    }
  });

  it("deleting a successor clears replaced_by_link_id", async () => {
    await edge(pg, "succ-a", "succ-b", "", "replaces");
    await edge(pg, "pred-a", "pred-b");
    await pg.query(
      `UPDATE links SET replaced_by_link_id =
          (SELECT id FROM links WHERE from_id = 'succ-a')
        WHERE from_id = 'pred-a'`
    );
    await pg.query(`DELETE FROM links WHERE from_id = 'succ-a'`);
    const r = await pg.query<{ replaced_by_link_id: string | null }>(
      `SELECT replaced_by_link_id FROM links WHERE from_id = 'pred-a'`
    );
    expect(r.rows).toEqual([{ replaced_by_link_id: null }]);
  });

  it("fresh pod: the baseline then 0495 leave a full index, so 0244/0301/0439's bare clause still works", async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(BASELINE_LINKS);
      await edge(fresh, "f-a", "f-b");
      // What 0244 / 0301 / 0439 do after the baseline on a fresh pod.
      expect(await edge(fresh, "f-a", "f-b", BARE_CONFLICT)).toBe(0);
      await fresh.exec(M0495);
      expect(await edge(fresh, "f-a", "f-b", BARE_CONFLICT)).toBe(0);
      const cols = (
        await fresh.query<{ column_name: string; is_nullable: string }>(
          `SELECT column_name, is_nullable FROM information_schema.columns
            WHERE table_name = 'links'`
        )
      ).rows.filter((r) =>
        (NEW_COLUMNS as readonly string[]).includes(r.column_name)
      );
      expect(cols.map((r) => r.column_name).sort()).toEqual(
        [...NEW_COLUMNS].sort()
      );
      expect(cols.find((r) => r.column_name === "updated_at")).toEqual({
        column_name: "updated_at",
        is_nullable: "YES",
      });
    } finally {
      await fresh.close();
    }
  });

  it("the drizzle schema, the baseline and the boot check name every new column", () => {
    const declared = getTableConfig(links).columns.map((c) => c.name);
    for (const col of NEW_COLUMNS) {
      expect(declared, col).toContain(col);
      expect(BASELINE_LINKS, col).toContain(
        `ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "${col}"`
      );
      expect(M0495, col).toContain(
        `ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "${col}"`
      );
      expect(
        REQUIRED_COLUMNS.filter((c) => c.table === "links" && c.column === col),
        col
      ).toEqual([expect.objectContaining({ addedBy: FILE })]);
    }
  });

  it("the boot index check finds every index declared on links", async () => {
    const queryOn =
      (client: PGlite) =>
      async (strings: TemplateStringsArray, ...values: unknown[]) =>
        (
          await client.query(
            strings.reduce((sql, s, i) => `${sql}$${i}${s}`),
            values
          )
        ).rows;
    const missing =
      (await findMissingIndexes(queryOn(pg) as never)).find(
        (m) => m.table === "links"
      )?.missing ?? [];
    expect(missing).toEqual([]);
    const declared = getTableConfig(links)
      .indexes.map((i) => i.config.name)
      .filter((n): n is string => typeof n === "string");
    expect(declared).toEqual(
      expect.arrayContaining(["idx_links_unique_edge", "idx_links_replaced_by"])
    );
  });
});
