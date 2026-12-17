import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE — every idempotent insert into `links` names the ACTIVE predicate.
 *
 * The unique edge index becomes partial in L2; see `LINK_UNIQUE_EDGE_CONFLICT`
 * (schema/links.ts) for why every edge conflict clause names the predicate
 * from 0495 on.
 *
 *   1. a Drizzle conflict target spelled from `links.` columns is refused
 *      outside `schema/links.ts`: use `LINK_UNIQUE_EDGE_CONFLICT`;
 *   2. a raw SQL `ON CONFLICT (from_type, …, link_type)` in code must be
 *      followed by `WHERE state = 'active'`;
 *   3. so must one in a SQL migration, except 0244, 0301 and 0439, which run
 *      against the full index (`EXEMPT_MIGRATIONS`). Every migration is
 *      scanned, not only those numbered after 0495: a migration merged late
 *      can carry a lower number and still run after the index is partial.
 *
 * The behaviour itself is proven on PGlite in
 * `packages/database/src/migrations-0495.pglite.test.ts`.
 *
 * What this does NOT see: a target array built in a variable and passed by
 * name, a `links` table imported under another name, and SQL assembled from
 * fragments. An untargeted `onConflictDoNothing()` / `ON CONFLICT DO NOTHING`
 * is fine and not scanned: it matches any constraint.
 */
const ROOTS = [
  join(__dirname, ".."),
  join(__dirname, "..", "..", "..", "database", "src"),
  join(__dirname, "..", "..", "..", "jobs", "src"),
];
const MIGRATIONS = join(__dirname, "..", "..", "..", "database", "migrations");
/**
 * Migrations allowed a bare edge clause, by number: they predate the
 * predicate, and run against the full index, on a fresh pod too.
 */
const EXEMPT_MIGRATIONS = ["0244", "0301", "0439"];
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

/** SQL with its `--` comments blanked, so a header that quotes a clause is not code. */
const stripSqlLineComments = (sql: string) => sql.replace(/--[^\n]*/g, "");

function scanMigrations(): {
  offenders: string[];
  scanned: number;
  exemptSeen: string[];
} {
  const offenders: string[] = [];
  const exemptSeen: string[] = [];
  let scanned = 0;
  for (const name of readdirSync(MIGRATIONS).sort()) {
    if (!/^\d{4}.*\.sql$/.test(name)) continue;
    scanned++;
    const found = offendersIn(
      stripSqlLineComments(readFileSync(join(MIGRATIONS, name), "utf8"))
    ).filter((o) => o.startsWith("sql@"));
    if (found.length === 0) continue;
    if (EXEMPT_MIGRATIONS.includes(name.slice(0, 4))) exemptSeen.push(name);
    else for (const o of found) offenders.push(`${name} ${o}`);
  }
  return { offenders, scanned, exemptSeen };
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

describe("tripwire: inserts into links name the active predicate", () => {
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
    // at the conflict sites converted in 0495 (one per converted site).
    expect(scanned).toBeGreaterThan(500);
    // 9 → 8 (L2, 14 Dec 2026): the dependency door's and the attach door's
    // inserts moved INTO the link write door (`insertLinks`), one site each,
    // and the door gained one.
    expect(sharedUses).toBeGreaterThanOrEqual(8);
    expect(
      offenders,
      "links conflict target without the active predicate"
    ).toEqual([]);
  });

  it("no SQL migration adds a bare edge conflict clause (0244, 0301, 0439 exempt)", () => {
    // Self-check: a header comment quoting the clause is not code; the same
    // clause as a statement is an offender.
    const clause = `ON CONFLICT (from_type, from_id, to_type, to_id, link_type) DO NOTHING`;
    expect(
      offendersIn(stripSqlLineComments(`-- ${clause}\nSELECT 1;`))
    ).toEqual([]);
    expect(
      offendersIn(stripSqlLineComments(`SELECT 1 ${clause};`))
    ).toHaveLength(1);
    const { offenders, scanned, exemptSeen } = scanMigrations();
    // Non-vacuity: the directory is the real one, and the scan still sees the
    // three bare clauses it exempts (a scan that sees nothing exempts nothing).
    expect(scanned).toBeGreaterThan(400);
    expect(exemptSeen.map((n) => n.slice(0, 4))).toEqual(EXEMPT_MIGRATIONS);
    expect(
      offenders,
      "migration with an edge ON CONFLICT and no WHERE state = 'active'"
    ).toEqual([]);
  });
});
