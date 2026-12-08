import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE — every idempotent insert into `links` names the ACTIVE predicate.
 *
 * Since 0491 the unique edge index `idx_links_unique_edge` is PARTIAL
 * (`WHERE state = 'active'`; plan "Links keep their history" W2 L1, D4).
 * Postgres infers a partial unique index as the conflict arbiter only when the
 * `ON CONFLICT` clause carries a predicate that implies the index's own. A
 * bare `ON CONFLICT (from_type, from_id, to_type, to_id, link_type)` fails
 * with "there is no unique or exclusion constraint matching the ON CONFLICT
 * specification" — on EVERY call, not only on a duplicate.
 *
 * So:
 *   1. a Drizzle conflict target spelled from `links.` columns is refused
 *      outside `schema/links.ts`: use `LINK_UNIQUE_EDGE_CONFLICT`, which
 *      carries the predicate;
 *   2. a raw SQL `ON CONFLICT (from_type, …, link_type)` must be followed by
 *      `WHERE state = 'active'`.
 *
 * The behaviour itself (bare clause fails, predicate clause is a no-op on a
 * duplicate) is proven on PGlite in
 * `packages/database/src/migrations-0491.pglite.test.ts`.
 *
 * What this does NOT see: a target array built in a variable and passed by
 * name, a `links` table imported under another name, and SQL migrations
 * (0244, 0301 and 0439 keep their bare clause on purpose: they run before
 * 0491, against the full index; see the 0491 header). An untargeted
 * `onConflictDoNothing()` is fine and not scanned: it matches any constraint.
 */
const ROOTS = [
  join(__dirname, ".."),
  join(__dirname, "..", "..", "..", "database", "src"),
  join(__dirname, "..", "..", "..", "jobs", "src"),
];
/** Declares the shared clause, so it spells the columns once. */
const DECLARATION = "schema/links.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules" || name === "dist" || name === "__tripwires__")
      continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** A Drizzle conflict target spelled from the links columns. */
const HAND_TARGET = /target:\s*\[\s*links\.fromType\b/g;
/** A raw SQL conflict clause on the unique edge's five columns. */
const RAW_EDGE_CONFLICT =
  /ON\s+CONFLICT\s*\(\s*"?from_type"?\s*,\s*"?from_id"?\s*,\s*"?to_type"?\s*,\s*"?to_id"?\s*,\s*"?link_type"?\s*\)/gi;
/** What must follow it. */
const ACTIVE_PREDICATE = /^\s*WHERE\s+"?state"?\s*=\s*'active'/i;
/** A use of the shared clause. */
const SHARED_USE = /\.onConflictDoNothing\(\s*LINK_UNIQUE_EDGE_CONFLICT\s*\)/g;

function offendersIn(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(HAND_TARGET)) out.push(`drizzle@${m.index}`);
  for (const m of src.matchAll(RAW_EDGE_CONFLICT)) {
    const after = src.slice(m.index! + m[0].length);
    if (!ACTIVE_PREDICATE.test(after)) out.push(`sql@${m.index}`);
  }
  return out;
}

function scan(): { offenders: string[]; scanned: number; sharedUses: number } {
  const offenders: string[] = [];
  let scanned = 0;
  let sharedUses = 0;
  for (const root of ROOTS) {
    for (const file of walk(root)) {
      scanned++;
      const rel = relative(root, file).replace(/\\/g, "/");
      const src = readFileSync(file, "utf8");
      if (rel.endsWith(DECLARATION)) continue;
      sharedUses += [...src.matchAll(SHARED_USE)].length;
      for (const o of offendersIn(src)) offenders.push(`${rel} ${o}`);
    }
  }
  return { offenders, scanned, sharedUses };
}

describe("tripwire: inserts into links name the partial unique edge's predicate", () => {
  it("self-check: the patterns see a hand target, a bare clause, and accept the predicate", () => {
    expect(
      offendersIn(`.onConflictDoNothing({
        target: [
          links.fromType,
          links.fromId,`)
    ).toHaveLength(1);
    expect(
      offendersIn(
        `ON CONFLICT (from_type, from_id, to_type, to_id, link_type) DO NOTHING`
      )
    ).toHaveLength(1);
    expect(
      offendersIn(
        `ON CONFLICT ("from_type", "from_id", "to_type", "to_id", "link_type")\n  DO NOTHING`
      )
    ).toHaveLength(1);
    expect(
      offendersIn(
        `ON CONFLICT (from_type, from_id, to_type, to_id, link_type)\n            WHERE state = 'active' DO NOTHING`
      )
    ).toEqual([]);
    expect(
      offendersIn(`.onConflictDoNothing(LINK_UNIQUE_EDGE_CONFLICT)`)
    ).toEqual([]);
  });

  it("no hand-spelled links conflict target and no bare edge conflict clause", () => {
    const { offenders, scanned, sharedUses } = scan();
    // Non-vacuity: the walk saw the codebase, and the shared clause is in use
    // at the conflict sites converted in 0491 (nine on 8 Dec 2026).
    expect(scanned).toBeGreaterThan(500);
    expect(sharedUses).toBeGreaterThanOrEqual(9);
    expect(
      offenders,
      "links conflict target without the active predicate"
    ).toEqual([]);
  });
});
