/**
 * REAL-POSTGRES (PGlite) test for migration 0491 — links keep their history
 * (plan "Links keep their history" W2 L1, decision 0180ee35).
 *
 * Each case rules a wrong migration out:
 *   - an old row reads `active` with `updated_at` = its `created_at` — a
 *     migration that stamps now() claims every link changed at deploy time;
 *   - a released row and a new active row for the SAME pair coexist — a
 *     unique edge index that is still full refuses the second row (plan D4);
 *   - two active rows for one pair still conflict — an index dropped and not
 *     recreated, or a predicate that is too wide, lets a twin in;
 *   - the same two rules on the agent assignment index (0329);
 *   - `state` refuses a value outside active | released | voided;
 *   - the conflict clause the code uses (`LINK_UNIQUE_EDGE_CONFLICT`, through
 *     Drizzle) is a no-op on a duplicate active edge and inserts beside a
 *     released one, while a BARE `ON CONFLICT (cols)` now fails: the reason
 *     every conflict site had to change;
 *   - on a fresh pod the baseline's index is FULL, so 0244 / 0301 / 0439's bare
 *     conflict clause still works when they run after it; 0491 then makes it
 *     partial;
 *   - running it twice is a no-op;
 *   - the drizzle schema, the baseline and the boot coherence list name every
 *     new column, and the boot index check finds every declared index.
 *
 * What this CANNOT see: the foreign key under concurrent deletes, and whether
 * every writer in the code uses the shared conflict clause (that is the
 * tripwire `__tripwires__/links-conflict-target.test.ts` in @synap/api).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { links, LINK_UNIQUE_EDGE_CONFLICT } from "./schema/links.js";
import {
  findMissingIndexes,
  REQUIRED_COLUMNS,
} from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const FILE = "0491_links_state_and_history.sql";
const M0491 = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");
const M0126 = read("0126_playbooks_capability_substrate.sql");
const M0329 = read("0329_agent_assignment_and_pause.sql");

const EDGE_END = '("from_type", "from_id", "to_type", "to_id", "link_type");';
/** `links` as 0126 created it (table, three indexes, the full unique edge). */
const PRE_0491_LINKS = M0126.slice(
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
  await pg.exec(PRE_0491_LINKS);
  await pg.exec(ASSIGNMENT_INDEX);
  await pg.query(
    `INSERT INTO links (from_type, from_id, to_type, to_id, link_type, created_at)
     VALUES ('session', 'old-a', 'session', 'old-b', 'blocked_by', $1)`,
    [OLD_AT]
  );
  await pg.exec(M0491);
  await pg.exec(M0491);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0491 — links keep their history", () => {
  it("non-vacuity: the fixtures are the real DDL", () => {
    expect(PRE_0491_LINKS).toContain('CREATE TABLE IF NOT EXISTS "links"');
    expect(PRE_0491_LINKS).toContain('"idx_links_unique_edge"');
    expect(ASSIGNMENT_INDEX).toContain(
      '"idx_links_assigned_to_one_per_owner_target"'
    );
    expect(BASELINE_LINKS).toContain('"idx_links_unique_edge"');
    expect(BASELINE_LINKS).toContain('"state" text NOT NULL');
  });

  it("an old row is active, and its updated_at is its created_at", async () => {
    const r = await pg.query<{
      state: string;
      updated_at: Date;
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
    expect(new Date(row.updated_at).toISOString()).toBe(OLD_AT);
    expect(new Date(row.created_at).toISOString()).toBe(OLD_AT);
    expect(row.released_at).toBeNull();
    expect(row.settled).toBeNull();
    expect(row.replaced_by_link_id).toBeNull();
    expect(row.valid_from).toBeNull();
  });

  it("a new row defaults to active with an updated_at; updated_at is NOT NULL", async () => {
    const r = await pg.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_name = 'links' AND column_name IN ('state', 'updated_at')
        ORDER BY column_name`
    );
    expect(r.rows).toEqual([
      { column_name: "state", is_nullable: "NO" },
      { column_name: "updated_at", is_nullable: "NO" },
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

  it("a released row and a new active row for the same pair coexist", async () => {
    expect(await edge(pg, "re-a", "re-b")).toBe(1);
    await pg.query(
      `UPDATE links SET state = 'released', released_at = now(),
              released_by = 'user-1', release_reason = 're-planned'
        WHERE from_id = 're-a' AND to_id = 're-b'`
    );
    expect(await edge(pg, "re-a", "re-b")).toBe(1);
    expect(await countPair(pg, "re-a", "re-b")).toEqual([
      { state: "active" },
      { state: "released" },
    ]);
  });

  it("a voided row frees the pair too", async () => {
    await edge(pg, "void-a", "void-b");
    await pg.query(
      `UPDATE links SET state = 'voided' WHERE from_id = 'void-a'`
    );
    expect(await edge(pg, "void-a", "void-b")).toBe(1);
    expect(await countPair(pg, "void-a", "void-b")).toEqual([
      { state: "active" },
      { state: "voided" },
    ]);
  });

  it("two active rows for one pair still conflict", async () => {
    await edge(pg, "twin-a", "twin-b");
    await expect(edge(pg, "twin-a", "twin-b")).rejects.toThrow(
      /idx_links_unique_edge|duplicate key/
    );
    expect(await countPair(pg, "twin-a", "twin-b")).toEqual([
      { state: "active" },
    ]);
  });

  it("the agent assignment index holds one ACTIVE assignment per owner and target", async () => {
    const assign = (agent: string) =>
      pg.query(
        `INSERT INTO links (from_type, from_id, to_type, to_id, link_type, metadata)
         VALUES ('participant', $1, 'playbook', 'pb-1', 'assigned_to', '{"ownerId":"owner-1"}')`,
        [agent]
      );
    await assign("agent-1");
    await expect(assign("agent-2")).rejects.toThrow(
      /idx_links_assigned_to_one_per_owner_target|duplicate key/
    );
    await pg.query(
      `UPDATE links SET state = 'released' WHERE from_id = 'agent-1'`
    );
    await assign("agent-2");
    const rows = await pg.query<{ from_id: string; state: string }>(
      `SELECT from_id, state FROM links WHERE link_type = 'assigned_to' ORDER BY from_id`
    );
    expect(rows.rows).toEqual([
      { from_id: "agent-1", state: "released" },
      { from_id: "agent-2", state: "active" },
    ]);
  });

  it("state refuses a value outside active | released | voided", async () => {
    await expect(
      pg.query(
        `INSERT INTO links (from_type, from_id, to_type, to_id, link_type, state)
         VALUES ('session', 'bad-a', 'session', 'bad-b', 'blocked_by', 'settled')`
      )
    ).rejects.toThrow(/links_state_check|check constraint/);
  });

  it("a bare ON CONFLICT (cols) finds no arbiter now; the active predicate does", async () => {
    await edge(pg, "conf-a", "conf-b");
    await expect(edge(pg, "conf-a", "conf-b", BARE_CONFLICT)).rejects.toThrow(
      /no unique or exclusion constraint/
    );
    expect(await edge(pg, "conf-a", "conf-b", ACTIVE_CONFLICT)).toBe(0);
  });

  it("LINK_UNIQUE_EDGE_CONFLICT through Drizzle: a duplicate is a no-op, a released pair takes a new row", async () => {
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
    await pg.query(
      `UPDATE links SET state = 'released' WHERE from_id = 'dz-a'`
    );
    expect(await insert()).toHaveLength(1);
    expect(await countPair(pg, "dz-a", "dz-b")).toEqual([
      { state: "active" },
      { state: "released" },
    ]);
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

  it("fresh pod: the baseline's index is full (0244/0301/0439 still conflict), 0491 makes it partial", async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(BASELINE_LINKS);
      await edge(fresh, "f-a", "f-b");
      // What 0244 / 0301 / 0439 do after the baseline on a fresh pod.
      expect(await edge(fresh, "f-a", "f-b", BARE_CONFLICT)).toBe(0);
      await fresh.exec(M0491);
      const idx = await fresh.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_links_unique_edge'`
      );
      expect(idx.rows[0]?.indexdef).toMatch(/WHERE \(state = 'active'::text\)/);
      await fresh.query(
        `UPDATE links SET state = 'released' WHERE from_id = 'f-a'`
      );
      expect(await edge(fresh, "f-a", "f-b")).toBe(1);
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
      expect(M0491, col).toContain(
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
