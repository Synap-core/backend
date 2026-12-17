/**
 * REAL-POSTGRES (PGlite) test for migration 0535: the two unique link indexes
 * cover ACTIVE links only (plan "Links keep their history" D4, the contract
 * step of 0495; decision 0180ee35).
 *
 * Each case rules a wrong migration out:
 *   - both indexes end partial on `state = 'active'` (a file that leaves one
 *     full makes a released pair, or an ended assignment, block its own
 *     successor);
 *   - an active duplicate is still refused, and the shared predicate clause
 *     (`LINK_UNIQUE_EDGE_CONFLICT`) is still a no-op on it;
 *   - a released pair takes a new active row beside the old one;
 *   - an ended assignment leaves the owner free to assign again, and two
 *     active assignments of one owner on one target are still refused;
 *   - it is marked the contract step of 0495 (the release floor reads it);
 *   - running it twice is a no-op;
 *   - on a fresh pod (the baseline, 0329, 0495, then 0535) the same indexes
 *     stand, and the boot index check finds every declared index.
 *
 * What this CANNOT see: the lock under real contention, and the previous
 * release's code on this schema (its predicate clause is pinned by
 * `migrations-0495.pglite.test.ts` and tripwire `links-conflict-target`).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { links, LINK_UNIQUE_EDGE_CONFLICT } from "./schema/links.js";
import { findMissingIndexes } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, "../migrations", f), "utf8");
const M0535 = read("0535_links_unique_edge_active.sql");
const M0495 = read("0495_links_state_and_history.sql");
const BASELINE = read("0000_baseline_schema.sql");
const M0126 = read("0126_playbooks_capability_substrate.sql");
const M0329 = read("0329_agent_assignment_and_pause.sql");

const EDGE_END = '("from_type", "from_id", "to_type", "to_id", "link_type");';
/** `links` as 0126 created it (table, three indexes, the full unique edge). */
const PRE_0495_LINKS = M0126.slice(
  M0126.indexOf('CREATE TABLE IF NOT EXISTS "links"'),
  M0126.indexOf(EDGE_END) + EDGE_END.length
);
/** `links` as the baseline creates it on a fresh pod. */
const BASELINE_LINKS = BASELINE.slice(
  BASELINE.indexOf('CREATE TABLE IF NOT EXISTS "links"'),
  BASELINE.indexOf(EDGE_END) + EDGE_END.length
);
/** 0329's assignment index (one agent per target per owner). */
const ASSIGNMENT_INDEX = M0329.slice(
  M0329.indexOf("CREATE UNIQUE INDEX"),
  M0329.indexOf("'assigned_to';") + "'assigned_to';".length
);
const ACTIVE_CONFLICT = `ON CONFLICT (from_type, from_id, to_type, to_id, link_type) WHERE state = 'active' DO NOTHING`;
const INDEXES = [
  "idx_links_assigned_to_one_per_owner_target",
  "idx_links_unique_edge",
];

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

async function assign(client: PGlite, agent: string, target: string) {
  await client.query(
    `INSERT INTO links (from_type, from_id, to_type, to_id, link_type, metadata)
     VALUES ('participant', $1, 'project', $2, 'assigned_to', '{"ownerId":"owner-1"}')`,
    [agent, target]
  );
}

async function indexDefs(client: PGlite): Promise<Record<string, string>> {
  const r = await client.query<{ indexname: string; indexdef: string }>(
    `SELECT indexname, indexdef FROM pg_indexes
      WHERE indexname IN (${INDEXES.map((n) => `'${n}'`).join(", ")})
      ORDER BY indexname`
  );
  return Object.fromEntries(r.rows.map((x) => [x.indexname, x.indexdef]));
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(PRE_0495_LINKS);
  await pg.exec(ASSIGNMENT_INDEX);
  await pg.exec(M0495);
  await edge(pg, "before-a", "before-b");
  await pg.exec(M0535);
  await pg.exec(M0535);
}, 60_000);
afterAll(async () => {
  await pg.close();
});

describe("migration 0535 — the unique link indexes cover active links", () => {
  it("is marked the contract step of 0495", () => {
    expect(M0535).toMatch(
      /^-- synap:contract-of 0495_links_state_and_history\.sql$/m
    );
  });

  it("both indexes are partial on state = 'active' (run twice)", async () => {
    const defs = await indexDefs(pg);
    expect(Object.keys(defs)).toEqual(INDEXES);
    expect(defs.idx_links_unique_edge).toMatch(/WHERE \(?state = 'active'/);
    expect(defs.idx_links_assigned_to_one_per_owner_target).toMatch(
      /link_type = 'assigned_to'.*state = 'active'/
    );
  });

  it("an active duplicate is refused; the predicate clause is a no-op on it", async () => {
    expect(await edge(pg, "before-a", "before-b", ACTIVE_CONFLICT)).toBe(0);
    await expect(edge(pg, "before-a", "before-b")).rejects.toThrow(
      /idx_links_unique_edge|duplicate key/
    );
    const db = drizzle(pg);
    const inserted = await db
      .insert(links)
      .values({
        fromType: "session",
        fromId: "before-a",
        toType: "session",
        toId: "before-b",
        linkType: "blocked_by",
      })
      .onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)
      .returning({ id: links.id });
    expect(inserted).toHaveLength(0);
  });

  it("a released pair is linked again as a new row; the old one stays", async () => {
    await pg.query(
      `UPDATE links SET state = 'released', release_reason = 'done'
        WHERE from_id = 'before-a'`
    );
    expect(await edge(pg, "before-a", "before-b", ACTIVE_CONFLICT)).toBe(1);
    const r = await pg.query<{ state: string }>(
      `SELECT state FROM links WHERE from_id = 'before-a' ORDER BY state`
    );
    expect(r.rows.map((x) => x.state)).toEqual(["active", "released"]);
  });

  it("an ended assignment frees the owner's target; two active ones are refused", async () => {
    await assign(pg, "agent-1", "project-1");
    await expect(assign(pg, "agent-2", "project-1")).rejects.toThrow(
      /idx_links_assigned_to_one_per_owner_target|duplicate key/
    );
    await pg.query(
      `UPDATE links SET state = 'released', release_reason = 'reassigned'
        WHERE from_id = 'agent-1' AND link_type = 'assigned_to'`
    );
    await assign(pg, "agent-2", "project-1");
    const r = await pg.query<{ from_id: string; state: string }>(
      `SELECT from_id, state FROM links
        WHERE to_id = 'project-1' AND link_type = 'assigned_to' ORDER BY from_id`
    );
    expect(r.rows).toEqual([
      { from_id: "agent-1", state: "released" },
      { from_id: "agent-2", state: "active" },
    ]);
  });

  it("fresh pod: the baseline, 0329, 0495 then 0535 leave the same indexes; the boot check finds every declared one", async () => {
    const fresh = new PGlite();
    try {
      await fresh.exec(BASELINE_LINKS);
      await fresh.exec(ASSIGNMENT_INDEX);
      await fresh.exec(M0495);
      await fresh.exec(M0535);
      expect(await indexDefs(fresh)).toEqual(await indexDefs(pg));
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
        (await findMissingIndexes(queryOn(fresh) as never)).find(
          (m) => m.table === "links"
        )?.missing ?? [];
      expect(missing).toEqual([]);
      expect(
        getTableConfig(links).indexes.find(
          (i) => i.config.name === "idx_links_unique_edge"
        )?.config.where
      ).toBeTruthy();
    } finally {
      await fresh.close();
    }
  });
});
