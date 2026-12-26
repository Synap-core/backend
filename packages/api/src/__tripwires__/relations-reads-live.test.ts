import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findBlindSpots,
  lexSource,
  scanRelationReads,
  type ReadShape,
} from "./_lib/relation-reads.js";

/**
 * TRIPWIRE (a RATCHET) — a read of `relations` asks whether the link still
 * holds.
 *
 * A link is never deleted to express a change of state (decision 0180ee35):
 * from W4 on a released or voided relation STAYS, with who, when and why. So
 * every read that means "what is linked now" must filter on
 * `liveRelationWhere()` (`@synap/database`, schema/relations.ts), or it reads
 * an ended link as live the day the first one appears. Design "Link state on
 * relations", sections 3 and 5 (pod document b12325fa).
 *
 * WHY A RATCHET: 114 reads in 66 files, and every row is still `active`
 * (migration 0565), so an unfiltered read is not yet wrong. W2 converts them
 * (or lists them as history reads, with a reason) before the first ended row
 * can exist. So today's unfiltered reads stand as an EXACT per-file allowance:
 * a new unfiltered read turns this red, and so does a file whose reads were
 * converted (lower its number in the same PR, or drop the file). Never raise
 * one. W2 ends with only the history reads of design section 3, group D.
 *
 * HOW IT COUNTS (`_lib/relation-reads.ts`): the unit is one STATEMENT, not a
 * file. A read is a Drizzle `.from(relations)` / `Join(relations,` /
 * `.query.relations.`, a `scopedDb(...).findMany(relations, ...)`, or raw SQL
 * (`FROM relations`, `JOIN relations`, `from ${relations}`). It is cancelled by
 * a filter in its OWN statement only, so one filtered read cannot hide an
 * unfiltered one beside it (the `links` guard counts per file and misses the
 * `scopedDb` form: `pod-attached.ts` and `frame-maps.ts` read `links` bare).
 * The set of files is DERIVED by walking the source; only the exceptions are
 * listed.
 *
 * What this does NOT see: see the header of `_lib/relation-reads.ts` (tables
 * passed through a variable, an aliased import, a query built across
 * statements).
 *
 * Ledger:
 * - 22 Dec 2026 (W1): set at 114 reads in 66 files, all unfiltered. The helper
 *   exists, nothing calls it.
 */
const REPO_ROOT = join(import.meta.dirname, "..", "..", "..", "..");

/** Unfiltered reads of `relations`, per file (relative to the repo root). */
const UNFILTERED_READ_ALLOWANCE: Record<string, number> = {
  "packages/api/src/access/proposal-target-place.ts": 1,
  "packages/api/src/routers/graph.ts": 7,
  "packages/api/src/routers/hub-protocol/rest/projects.ts": 2,
  "packages/api/src/routers/projects.ts": 1,
  "packages/api/src/routers/proposals/display.ts": 2,
  "packages/api/src/routers/proposals/executors/entity.ts": 2,
  "packages/api/src/routers/proposals/executors/project.ts": 1,
  "packages/api/src/routers/relations.ts": 11,
  "packages/api/src/routers/views.ts": 1,
  "packages/api/src/services/capabilities/builtin-verbs.ts": 1,
  "packages/api/src/services/capabilities/intent-recipient.ts": 1,
  "packages/api/src/services/channels/space-conversations.ts": 3,
  "packages/api/src/services/definition-seeds.ts": 1,
  "packages/api/src/services/designs/design-door.ts": 1,
  "packages/api/src/services/event-sync/storybook-door.ts": 1,
  "packages/api/src/services/focus-sessions/start-offers.ts": 1,
  "packages/api/src/services/focus-sessions/subject-edge.ts": 1,
  "packages/api/src/services/health/metrics/work/link-use.ts": 1,
  "packages/api/src/services/libraries/discover.ts": 1,
  "packages/api/src/services/libraries/read.ts": 2,
  "packages/api/src/services/links/relation-ends.ts": 1,
  "packages/api/src/services/links/relation-writer.ts": 2,
  "packages/api/src/services/links/required-links.ts": 1,
  "packages/api/src/services/media-copy/backfill-fal-bookmark-media.ts": 1,
  "packages/api/src/services/playbooks/playbook-guidance.ts": 1,
  "packages/api/src/services/pod-hygiene/actions/add-link.ts": 3,
  "packages/api/src/services/projects/file-entities.ts": 1,
  "packages/api/src/services/proposals/revert-creations.ts": 1,
  "packages/api/src/services/reactions/roll-up-effect.ts": 1,
  "packages/api/src/services/retrieval/graph-signal.ts": 1,
  "packages/api/src/services/retrieval/retrieve.ts": 1,
  "packages/api/src/services/reversibility/safe-revert.ts": 2,
  "packages/api/src/services/runs/stage-end-ask.ts": 1,
  "packages/api/src/services/sharing/share-service.ts": 4,
  "packages/api/src/services/sharing/site-members.ts": 1,
  "packages/api/src/services/sharing/site-service.ts": 1,
  "packages/api/src/services/signals/convertible-goals.ts": 1,
  "packages/api/src/services/status/requirement-sources.ts": 1,
  "packages/api/src/services/status/status-read.ts": 1,
  "packages/api/src/services/status/status-rollup.ts": 1,
  "packages/api/src/services/status/watcher.ts": 1,
  "packages/api/src/services/surfaces/attach.ts": 1,
  "packages/api/src/services/surfaces/frame-maps.ts": 2,
  "packages/api/src/services/surfaces/surface-context.ts": 1,
  "packages/api/src/services/tracks/convert-to-goal.ts": 1,
  "packages/api/src/utils/document-edit-access.ts": 1,
  "packages/api/src/utils/entity-link-idempotency.ts": 2,
  "packages/api/src/utils/grant-write-check.ts": 1,
  "packages/api/src/utils/members-of-scope.ts": 1,
  "packages/api/src/utils/project-scope.ts": 3,
  "packages/api/src/utils/stored-file-access.ts": 1,
  "packages/database/src/conversions/engine.ts": 5,
  "packages/database/src/repositories/relation-repository.ts": 8,
  "packages/database/src/services/entity-merge-service.ts": 2,
  "packages/database/src/services/interactions/interaction-evidence.ts": 1,
  "packages/database/src/services/project-resolution-service.ts": 1,
  "packages/database/src/services/repeat/repeat-deps.ts": 1,
  "packages/database/src/utils/create-workspace-from-definition.ts": 1,
  "packages/database/src/utils/listable-entity.ts": 3,
  "packages/jobs/src/utils/lifecycle-move.ts": 1,
  "packages/jobs/src/workers/automation-trigger-matcher.ts": 1,
  "packages/jobs/src/workers/librarian-archiver.ts": 1,
  "packages/jobs/src/workers/pagerank-centrality.ts": 2,
  "packages/jobs/src/workers/relation-backfill.ts": 1,
  "packages/jobs/src/workers/steps/entity-lookup.ts": 1,
  "packages/jobs/src/workers/steps/output.ts": 1,
};

const SCANNED_ROOTS = [
  "packages",
  "apps",
  "scripts",
  "skills",
  "templates",
  "deploy",
];
const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  "__tests__",
  "__tripwires__",
  "migrations",
]);
const SOURCE = /\.(?:ts|tsx|mjs|cjs|js)$/;
const TEST_OR_TYPES = /(?:\.test\.|\.spec\.|\.d\.ts$)/;

function walk(dir: string, out: string[] = []): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (SKIPPED_DIRS.has(name)) continue;
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p, out);
    else if (SOURCE.test(name) && !TEST_OR_TYPES.test(name)) out.push(p);
  }
  return out;
}

function scan() {
  const unfiltered: Record<string, number> = {};
  const shapes: Record<ReadShape, number> = {
    drizzle: 0,
    scopedDb: 0,
    relationsInterp: 0,
    rawSql: 0,
  };
  const unbalanced: string[] = [];
  const blind: string[] = [];
  let scanned = 0;
  let reads = 0;
  let readFiles = 0;
  for (const root of SCANNED_ROOTS) {
    for (const file of walk(join(REPO_ROOT, root))) {
      scanned++;
      const src = readFileSync(file, "utf8");
      if (!/relations/.test(src)) continue;
      const report = scanRelationReads(src);
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (!report.balanced) unbalanced.push(rel);
      for (const what of findBlindSpots(src)) blind.push(`${rel}: ${what}`);
      if (report.reads) {
        readFiles++;
        reads += report.reads;
      }
      for (const k of Object.keys(shapes) as ReadShape[])
        shapes[k] += report.shapeCounts[k];
      if (report.unfiltered) unfiltered[rel] = report.unfiltered;
    }
  }
  return { unfiltered, shapes, unbalanced, blind, scanned, reads, readFiles };
}

const unfilteredIn = (src: string) => scanRelationReads(src).unfiltered;

describe("tripwire: reads of relations ask whether the link still holds (a ratchet)", () => {
  it("self-check: each shape of read is seen, and each filter cancels only its own statement", () => {
    // The four shapes, unfiltered.
    expect(unfilteredIn("db.select().from(relations).where(x);")).toBe(1);
    expect(unfilteredIn("q.innerJoin(relations, eq(a, b));")).toBe(1);
    expect(unfilteredIn("await db.query.relations.findMany({ where });")).toBe(
      1
    );
    expect(
      unfilteredIn(
        "scopedDb(access).findMany<typeof relations.$inferSelect>(relations, { where: w });"
      )
    ).toBe(1);
    expect(
      unfilteredIn(
        "scoped.findMany<\n  typeof relations.$inferSelect\n>(relations, {\n where: w,\n});"
      )
    ).toBe(1);
    expect(unfilteredIn("sql`SELECT id FROM relations WHERE x`;")).toBe(1);
    expect(unfilteredIn("sql`select 1 from ${relations} r`;")).toBe(1);
    expect(unfilteredIn("sql`SELECT 1 FROM x JOIN relations r ON a`;")).toBe(1);
    expect(unfilteredIn('sql`SELECT 1 FROM "relations" r`;')).toBe(1);
    expect(unfilteredIn('db.execute("SELECT 1 FROM relations");')).toBe(1);
    // The same four, filtered.
    expect(
      unfilteredIn(
        "db.select().from(relations).where(and(x, liveRelationWhere()));"
      )
    ).toBe(0);
    expect(
      unfilteredIn(
        'db.select().from(relations).where(and(x, eq(relations.state, "active")));'
      )
    ).toBe(0);
    expect(
      unfilteredIn(
        "scopedDb(a).findMany(relations, { where: and(w, liveRelationWhere()) });"
      )
    ).toBe(0);
    expect(
      unfilteredIn("sql`SELECT 1 FROM relations WHERE state = 'active'`;")
    ).toBe(0);
    expect(
      unfilteredIn(
        "sql`select 1 from ${relations} r where ${liveRelationWhere(r)}`;"
      )
    ).toBe(0);
    // A filter in ONE statement does not cancel a read in the next.
    expect(
      unfilteredIn(
        "a = db.select().from(relations).where(liveRelationWhere());\n" +
          "b = db.select().from(relations).where(x);"
      )
    ).toBe(1);
    expect(
      unfilteredIn(
        "await Promise.all([db.select().from(relations).where(liveRelationWhere()), db.select().from(relations).where(x)]);"
      )
    ).toBe(1);
    expect(
      unfilteredIn(
        "sql`SELECT 1 FROM relations WHERE state = 'active'`; sql`SELECT 1 FROM relations`;"
      )
    ).toBe(1);
    // Not reads: a write, a comment, another table, a bare state column.
    expect(
      unfilteredIn("await tx`DELETE FROM relations WHERE id = ${i}`;")
    ).toBe(0);
    expect(
      unfilteredIn("await db.delete(relations).where(eq(relations.id, i));")
    ).toBe(0);
    expect(
      unfilteredIn("// db.select().from(relations)\n/* FROM relations */")
    ).toBe(0);
    expect(unfilteredIn("db.select().from(profileRelations);")).toBe(0);
    expect(unfilteredIn("sql`SELECT 1 FROM relations_archive`;")).toBe(0);
    expect(
      unfilteredIn(
        'db.update(relations).set({ state: "released" }); db.select().from(relations).where(w);'
      )
    ).toBe(1);
    expect(
      unfilteredIn(
        'db.select().from(relations).where(eq(relations.state, "released"));'
      )
    ).toBe(1);
  });

  it("self-check: the lexer keeps its place across templates, strings, regexes and comments", () => {
    const tricky = [
      "const re = /[`'\"]/g;",
      "const s = 'it`s';",
      "const t = `a ${b ? `x ${c}` : '}'} d`;",
      "// a `backtick in a comment",
      "/* another ` one */",
      "db.select().from(relations);",
    ].join("\n");
    const lexed = lexSource(tricky);
    expect(lexed.balanced).toBe(true);
    expect(scanRelationReads(tricky).unfiltered).toBe(1);
    expect(lexSource("const t = `open").balanced).toBe(false);
  });

  it("self-check: the blind spots are named", () => {
    expect(
      findBlindSpots('import { relations as rel } from "@synap/database";')
    ).toEqual(["relations imported under another name"]);
    expect(findBlindSpots("const r = alias(relations, 'r');")).toEqual([
      "alias(relations, …)",
    ]);
    expect(findBlindSpots("sql`SELECT 1 FROM public.relations`")).toEqual([
      "public.relations in SQL",
    ]);
    expect(findBlindSpots("sql`DELETE FROM x USING relations r`")).toEqual([
      "USING relations in SQL",
    ]);
    // A cast of a local named `relations`, and drizzle's own `relations()`.
    expect(findBlindSpots("(data.relations as Array<unknown>).length")).toEqual(
      []
    );
    expect(findBlindSpots('import { relations } from "drizzle-orm";')).toEqual(
      []
    );
  });

  it("the scan reads the codebase: every shape of read occurs, and no file defeats the lexer", () => {
    const { scanned, reads, readFiles, shapes, unbalanced } = scan();
    expect(scanned).toBeGreaterThan(2000);
    expect(reads).toBeGreaterThan(100);
    expect(readFiles).toBeGreaterThan(50);
    // Reachability, not shape: each of the four kinds of read is found in real
    // source, so a pattern that stopped matching one of them turns this red.
    for (const shape of Object.keys(shapes) as ReadShape[]) {
      expect(shapes[shape], `no ${shape} read found`).toBeGreaterThan(0);
    }
    expect(unbalanced, "the lexer lost its place in these files").toEqual([]);
    expect(
      scan().blind,
      "a form of read of relations this scan cannot follow: read it by its plain name, or teach the scan"
    ).toEqual([]);
  });

  it("unfiltered reads match the allowance exactly", () => {
    expect(
      scan().unfiltered,
      "a read of relations with no liveRelationWhere() in its statement: add one; or you converted a file: lower UNFILTERED_READ_ALLOWANCE"
    ).toEqual(UNFILTERED_READ_ALLOWANCE);
  });
});
