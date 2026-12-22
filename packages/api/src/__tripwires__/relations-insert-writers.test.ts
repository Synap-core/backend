/**
 * TRIPWIRE — who still writes a row in `relations` outside THE relation writer
 * (POD-GRAPH-CONSOLIDATION wave 1, B1 option A).
 *
 * `services/links/relation-writer.ts` is the one function a link is meant to
 * be written through: type check, placement, declared-kind warning,
 * governance, idempotent insert, undo receipt, reverse sync. Wave 1 routed
 * `relations.create` and the property → relation sync through it. The other
 * writers below still insert on their own, each skipping some of those steps
 * (B1 report §1); later waves route them through the writer and SHRINK these
 * lists. A writer that appears here unlisted is a new door around the writer:
 * route it through `writeRelation` instead of listing it.
 *
 * Two lists, both compared EXACTLY (a writer that leaves must leave the list
 * too, so the list never claims a door that no longer exists):
 *  - RAW_INSERT_WRITERS: a drizzle `.insert(relations)` or SQL
 *    `INSERT INTO relations` in the source.
 *  - REPOSITORY_WRITERS: `new RelationRepository(`, the row primitive with its
 *    event (its create, update or delete). The writer's door path is one of
 *    them; every other is a door that reaches the row without the writer.
 *
 * DERIVED, not hand-listed: every source file of packages/*\/src and
 * apps/*\/src (tests excluded) is scanned, comments stripped by THE stripper.
 *
 * Does NOT cover: a write through a table name built at run time, a
 * `RelationRepository` handed in from elsewhere (no file does that today), or
 * DELETE / UPDATE of `relations` rows (wave 1 is about the insert door).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const THE_WRITER = "packages/api/src/services/links/relation-writer.ts";

/** A row insert into `relations`: drizzle's builder, or SQL text. */
const RAW_INSERT =
  /\.insert\(\s*(?:schema\.)?relations\s*\)|\bINSERT\s+INTO\s+(?:"?public"?\.)?"?relations"?(?=[\s(]|$)/i;
/** The repository row primitive, constructed. */
const REPOSITORY = /\bnew\s+RelationRepository\s*\(/;

/**
 * Every file that still inserts a `relations` row itself. Next wave: route
 * each through `writeRelation` (or say why it stays) and drop it here.
 */
const RAW_INSERT_WRITERS = [
  // THE writer: its "property" path's silent insert (no event, as before).
  THE_WRITER,
  // The row primitive: insert + `relations.create.completed` + provenance.
  "packages/database/src/repositories/relation-repository.ts",
  // Approved relation proposal: no reverse sync, no kind check at approval.
  "packages/jobs/src/workers/materializer.ts",
  // Peer pod sync: "type NOT validated" by its own comment, own placement.
  "packages/database/src/utils/sync-materializer.ts",
  // Project filing (`belongs_to_project`, an exposure edge to a project row).
  "packages/database/src/utils/entity-project-membership.ts",
  // Property → relation backfill job: skips only visible_to.
  "packages/jobs/src/workers/relation-backfill.ts",
  // Conversions (attended_by, works_at): raw SQL inside the conversion's tx.
  "packages/database/src/conversions/engine.ts",
].sort();

/** Every file that builds the repository row primitive to write an edge. */
const REPOSITORY_WRITERS = [
  // THE writer's door path (relations.create).
  THE_WRITER,
  // batchCreate (no governance, auto-creates slugs) + update + delete.
  "packages/api/src/routers/relations.ts",
  // Capture graph: own type validator, no kind warning, no reverse sync.
  "packages/api/src/routers/capture.ts",
  // Cell → entity edges.
  "packages/api/src/routers/cell-instances.ts",
  // Template suggestedRelations at install / re-apply.
  "packages/api/src/routers/workspaces/definition-engine.ts",
  "packages/api/src/services/definition-seeds.ts",
  "packages/database/src/utils/create-workspace-from-definition.ts",
  // Connection sync landing (in its own transaction, notices held).
  "packages/api/src/services/event-sync/connection-sync.ts",
  // The share door: the ONE writer of `visible_to` (and its delete).
  "packages/api/src/services/sharing/share-service.ts",
].sort();

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith("."))
      continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "__tests__" || name === "__tripwires__") continue;
      sourceFiles(path, out);
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !/\.test\./.test(name)) {
      out.push(path);
    }
  }
  return out;
}

const roots = ["packages", "apps"].flatMap((top) =>
  readdirSync(join(ROOT, top))
    .map((name) => join(ROOT, top, name, "src"))
    .filter((p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    })
);
const files = roots.flatMap((r) => sourceFiles(r));
const code = new Map(
  files.map((f) => [
    relative(ROOT, f),
    stripComments(readFileSync(f, "utf8"), "ts") as string,
  ])
);
const matching = (pattern: RegExp) =>
  [...code]
    .filter(([, src]) => pattern.test(src))
    .map(([f]) => f)
    .sort();

describe("tripwire: relations rows are written through THE relation writer", () => {
  it("NON-VACUITY: the scan sees the repository and the matchers see a write", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(code.has(THE_WRITER)).toBe(true);
    for (const sample of [
      "await db.insert(relations).values(row)",
      "tx.insert(\n  relations\n).values(row)",
      "database.insert(schema.relations).values(row)",
      "INSERT INTO relations (user_id, type) VALUES ($1, $2)",
      'insert into "relations"(id) values ($1)',
    ]) {
      expect(RAW_INSERT.test(sample), sample).toBe(true);
    }
    for (const sample of [
      "db.select().from(relations)",
      "db.insert(relationDefs).values(row)",
      "INSERT INTO relation_defs (slug) VALUES ($1)",
      "INSERT INTO relations_archive (id) VALUES ($1)",
    ]) {
      expect(RAW_INSERT.test(sample), sample).toBe(false);
    }
    expect(REPOSITORY.test("new RelationRepository(database, eventRepo)")).toBe(
      true
    );
    // A comment naming the pattern is not a writer (the stripper's job).
    expect(
      RAW_INSERT.test(
        stripComments("// we used to db.insert(relations) here", "ts") as string
      )
    ).toBe(false);
  });

  it("only the listed files insert a relations row themselves", () => {
    expect(
      matching(RAW_INSERT),
      "A new raw insert into `relations`: write the edge through " +
        "`writeRelation` (services/links/relation-writer.ts) instead. A file " +
        "that stopped inserting must leave RAW_INSERT_WRITERS too."
    ).toEqual(RAW_INSERT_WRITERS);
  });

  it("only the listed files build the RelationRepository row primitive", () => {
    expect(
      matching(REPOSITORY),
      "A new RelationRepository writer: write the edge through " +
        "`writeRelation` (services/links/relation-writer.ts) instead. A file " +
        "that stopped using it must leave REPOSITORY_WRITERS too."
    ).toEqual(REPOSITORY_WRITERS);
  });

  it("the property sync and relations.create write through the writer", () => {
    const sync = code.get("packages/api/src/utils/property-relation-sync.ts")!;
    expect(sync).toMatch(/writeRelation\(\{\s*via: "property"/);
    const router = code.get("packages/api/src/routers/relations.ts")!;
    expect(router).toMatch(/writeRelation\(\{\s*via: "relations\.create"/);
  });
});
