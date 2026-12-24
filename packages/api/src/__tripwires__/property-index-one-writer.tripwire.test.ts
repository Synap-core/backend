/**
 * ONE WRITER for `entity_property_index` (finding d3cd0451, migration 0479).
 *
 * The index is a projection of `entities.properties` that the DATABASE keeps:
 * a trigger on `entities` re-derives an entity's rows through
 * `synap_index_entity` on every insert and every update of its properties,
 * kind, space or deletion. Before it, application code wrote the index after
 * the entity write, and every writer that changed `entities.properties`
 * another way (the calendar sync's raw-SQL reschedule, conversions, verb
 * write-back, webhooks) left it stale.
 *
 * So the set of property WRITERS no longer needs an allow-list: any writer is
 * covered by construction. What can still re-open the hole is a SECOND writer
 * of the index (application code writing it beside the trigger, as before).
 * This guard DERIVES every source file of the repository (packages/*\/src,
 * apps/*\/src; tests excluded) and fails on any write to the index in it, by
 * the drizzle builder or by SQL text. It also checks the trigger is declared
 * in the migration and in the baseline.
 *
 * A TRIPWIRE (it runs on every PR): it walks the whole repository, so a
 * change anywhere can add the second writer it hunts, and the PR tier's
 * import graph would otherwise select it as a plain test for every change
 * (scripts/ci-changes.tripwire.test.ts row 1). It lives with the API's
 * tripwires: a tripwire in a package that has none adds a whole vitest run to
 * every PR's selection (scripts/test-ratchet-select.tripwire.test.ts).
 *
 * Does NOT cover: a write through a variable table name or a string built at
 * run time (no file here does); the behaviour of the trigger itself, which
 * `declare-temporal-role.pglite.test.ts` and `entities/window.pglite.test.ts`
 * drive on PGlite.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** A write to the index: drizzle's builder, or SQL text. */
const WRITE =
  /\.(insert|update|delete)\(\s*entityPropertyIndex\b|\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE)\s+"?entity_property_index"?\b/i;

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

describe("entity_property_index has one writer: the database", () => {
  it("NON-VACUITY: the scan sees the repository and the matcher sees a write", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(
      files.some((f) => f.endsWith("services/property-index-service.ts"))
    ).toBe(true);
    for (const sample of [
      "await db.insert(entityPropertyIndex).values(row)",
      "tx.delete(entityPropertyIndex).where(x)",
      "INSERT INTO entity_property_index (entity_id) VALUES ($1)",
      'DELETE FROM "entity_property_index" WHERE entity_id = $1',
      "UPDATE entity_property_index SET value_ts = NULL",
    ]) {
      expect(WRITE.test(sample)).toBe(true);
    }
    expect(WRITE.test("db.select().from(entityPropertyIndex)")).toBe(false);
  });

  it("no source file writes the index", () => {
    const writers = files
      .filter((f) => WRITE.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f));
    expect(writers).toEqual([]);
  });

  it("the migration and the baseline declare the trigger and its one door", () => {
    const migrations = join(ROOT, "packages/database/migrations");
    for (const file of [
      "0479_property_index_by_database.sql",
      "0000_baseline_schema.sql",
    ]) {
      const text = readFileSync(join(migrations, file), "utf8");
      expect(text).toMatch(
        /CREATE OR REPLACE TRIGGER entities_property_index_insert\s+AFTER INSERT ON entities/
      );
      expect(text).toMatch(
        /CREATE OR REPLACE TRIGGER entities_property_index_update\s+AFTER UPDATE OF properties, profile_id, workspace_id, deleted_at ON entities/
      );
      expect(text).toMatch(
        /CREATE OR REPLACE FUNCTION synap_index_entity\(p_entity uuid\)/
      );
    }
  });
});
