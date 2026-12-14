/**
 * REAL-POSTGRES (PGlite) test for migration 0521: the unique edge index covers
 * ACTIVE links only (plan "Links keep their history" W2 L2, decision
 * 0180ee35).
 *
 * Each case rules a wrong migration out:
 *   - after 0495 then 0521 (twice), both unique indexes carry the active
 *     predicate, under their own names (a migration that drops and forgets to
 *     rename leaves the boot index check red on every pod);
 *   - a released pair is linked again as a NEW row and the old one stays,
 *     while a second ACTIVE row of the same pair is still refused (a
 *     migration that only drops the index passes the first and fails this);
 *   - the shared clause `LINK_UNIQUE_EDGE_CONFLICT` still finds its arbiter
 *     (a no-op on an active duplicate), the bare clause no longer does: why
 *     0495 moved every conflict site to the predicate one release earlier;
 *   - a released assignment does not stop the owner's next agent, and two
 *     active ones on one target are still refused;
 *   - on a fresh pod the baseline (FULL index, for 0244/0301/0439's bare
 *     clause), 0495 then 0521 end partial too.
 *
 * What this CANNOT see: the lock under real contention, and a writer that
 * conflicts on the index without the predicate (that is the tripwire
 * `__tripwires__/links-conflict-target.test.ts` in @synap/api).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { links, LINK_UNIQUE_EDGE_CONFLICT } from "./schema/links.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0521 = read("0521_links_unique_edge_active.sql");
const M0495 = read("0495_links_state_and_history.sql");
const BASELINE = read("0000_baseline_schema.sql");
const M0126 = read("0126_playbooks_capability_substrate.sql");
const M0329 = read("0329_agent_assignment_and_pause.sql");

const EDGE_END = '("from_type", "from_id", "to_type", "to_id", "link_type");';
const PRE_0495_LINKS = M0126.slice(
  M0126.indexOf('CREATE TABLE IF NOT EXISTS "links"'),
  M0126.indexOf(EDGE_END) + EDGE_END.length
);
const ASSIGNMENT_INDEX = M0329.slice(
  M0329.indexOf("CREATE UNIQUE INDEX"),
  M0329.indexOf("'assigned_to';") + "'assigned_to';".length
);
const BASELINE_LINKS = BASELINE.slice(
  BASELINE.indexOf('CREATE TABLE IF NOT EXISTS "links"'),
  BASELINE.indexOf(EDGE_END) + EDGE_END.length
);
const INDEXES = [
  "idx_links_assigned_to_one_per_owner_target",
  "idx_links_unique_edge",
];
const BARE_CONFLICT = `ON CONFLICT (from_type, from_id, to_type, to_id, link_type) DO NOTHING`;

let pg: PGlite;

async function edge(
  client: PGlite,
  from: string,
  to: string,
  tail = ""
): Promise<number> {
  const r = await client.query<{ id: string }>(
    `INSERT INTO links (from_type, from_id, to_type, to_id, link_type)
     VALUES ('session', $1, 'session', $2, 'blocked_by') ${tail} RETURNING id`,
    [from, to]
  );
  return r.rows.length;
}

async function indexDefs(client: PGlite): Promise<Record<string, string>> {
  const r = await client.query<{ indexname: string; indexdef: string }>(
    `SELECT indexname, indexdef FROM pg_indexes
      WHERE indexname = ANY($1) OR indexname LIKE '%\\_l2'`,
    [INDEXES]
  );
  return Object.fromEntries(r.rows.map((x) => [x.indexname, x.indexdef]));
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(PRE_0495_LINKS);
  await pg.exec(ASSIGNMENT_INDEX);
  await pg.exec(M0495);
  await pg.exec(M0521);
  await pg.exec(M0521);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0521 — the unique edge covers active links", () => {
  it("both unique indexes carry the active predicate, under their own names (twice is a no-op)", async () => {
    const defs = await indexDefs(pg);
    expect(Object.keys(defs).sort()).toEqual(INDEXES);
    expect(defs["idx_links_unique_edge"]).toMatch(/UNIQUE/);
    expect(defs["idx_links_unique_edge"]).toMatch(
      /WHERE \(?state = 'active'::text\)?/
    );
    expect(defs["idx_links_assigned_to_one_per_owner_target"]).toMatch(
      /link_type = 'assigned_to'::text\) AND \(state = 'active'::text/
    );
  });

  it("a released pair takes a new row; a second active row is still refused", async () => {
    expect(await edge(pg, "r-a", "r-b")).toBe(1);
    await expect(edge(pg, "r-a", "r-b")).rejects.toThrow(
      /idx_links_unique_edge|duplicate key/
    );
    await pg.query(`UPDATE links SET state = 'released' WHERE from_id = 'r-a'`);
    expect(await edge(pg, "r-a", "r-b")).toBe(1);
    const states = await pg.query<{ state: string }>(
      `SELECT state FROM links WHERE from_id = 'r-a' ORDER BY state`
    );
    expect(states.rows.map((r) => r.state)).toEqual(["active", "released"]);
  });

  it("the shared clause finds its arbiter; the bare clause no longer does", async () => {
    const db = drizzle(pg);
    const insert = () =>
      db
        .insert(links)
        .values({
          fromType: "session",
          fromId: "c-a",
          toType: "session",
          toId: "c-b",
          linkType: "blocked_by",
        })
        .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
        .returning({ id: links.id });
    expect(await insert()).toHaveLength(1);
    expect(await insert()).toHaveLength(0);
    await expect(edge(pg, "c-a", "c-b", BARE_CONFLICT)).rejects.toThrow(
      /no unique or exclusion constraint/
    );
  });

  it("a released assignment does not stop the next one; two active ones are refused", async () => {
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
    const live = await pg.query<{ from_id: string }>(
      `SELECT from_id FROM links WHERE to_id = 'pb-1' AND state = 'active'`
    );
    expect(live.rows).toEqual([{ from_id: "agent-2" }]);
  });

  it("fresh pod: the baseline (full, for the bare clauses), 0495 then 0521 end partial", async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(BASELINE_LINKS);
      await fresh.exec(ASSIGNMENT_INDEX);
      await edge(fresh, "f-a", "f-b");
      // What 0244 / 0301 / 0439 do after the baseline on a fresh pod.
      expect(await edge(fresh, "f-a", "f-b", BARE_CONFLICT)).toBe(0);
      await fresh.exec(M0495);
      await fresh.exec(M0521);
      const defs = await indexDefs(fresh);
      expect(Object.keys(defs).sort()).toEqual(INDEXES);
      for (const name of INDEXES) {
        expect(defs[name], name).toMatch(/state = 'active'/);
      }
    } finally {
      await fresh.close();
    }
  });
});
