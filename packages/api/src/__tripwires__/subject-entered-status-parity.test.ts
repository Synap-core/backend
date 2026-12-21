/**
 * `subject_entered_status` (0556) is kept by a trigger whose rule names the
 * transition event types in SQL, twice: the trigger's `WHEN` and the
 * backfill. `lastTransitionAt` reads the projection instead of the log since
 * 0556, so a transition type added to TRANSITION_EVENT_TYPES (@synap/events)
 * and not to the SQL would never project: that subject's "since" would read
 * as unmeasured forever, and no error would say so.
 *
 * WHICH MIGRATION (derived, never named): the newest that attaches
 * `synap_project_subject_entered_status`. Every `type IN (...)` list in it is
 * held equal to TRANSITION_EVENT_TYPES' values.
 *
 * TO FIX A RED: add the type in a NEW migration that re-creates the trigger
 * and backfills that type (never edit a migration that has run on a pod).
 *
 * Cannot see: the rule's other terms (`role`, `from` = `to`); the PGlite test
 * `subject-entered-status.pglite.test.ts` holds those against the log read.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TRANSITION_EVENT_TYPES } from "@synap/events";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations"
);
const sqlOf = (f: string) =>
  readFileSync(resolve(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "");

const FN = "synap_project_subject_entered_status";

/** The newest migration attaching the projection's function to a trigger. */
function newestAttaching(): string | undefined {
  const attaches = new RegExp(
    String.raw`CREATE\s+TRIGGER\s+\w+\s[^;]*?EXECUTE\s+FUNCTION\s+${FN}\s*\(`,
    "i"
  );
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) => attaches.test(sqlOf(f)))
    .at(-1);
}

/** Every `<alias>.type IN ( 'a', 'b', … )` list of `sql`, sorted. */
function typeLists(sql: string): string[][] {
  return [...sql.matchAll(/\b\w+\.type\s+IN\s*\(([^)]*)\)/gi)].map((m) =>
    [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!).sort()
  );
}

describe("subject_entered_status: the SQL's transition types are TRANSITION_EVENT_TYPES", () => {
  const file = newestAttaching();

  it("finds the migration that attaches the projection", () => {
    expect(file).toBeDefined();
  });

  it("every type list in it equals TRANSITION_EVENT_TYPES", () => {
    const lists = typeLists(sqlOf(file!));
    // Non-vacuous: the trigger's WHEN and the backfill.
    expect(lists.length).toBeGreaterThanOrEqual(2);
    // Self-check: the scan still reads a literal list.
    expect(typeLists("WHERE e.type IN ('a.b', 'c.d')")).toEqual([
      ["a.b", "c.d"],
    ]);
    const declared = Object.values(TRANSITION_EVENT_TYPES).sort();
    expect(declared.length).toBeGreaterThanOrEqual(7);
    for (const list of lists) expect(list).toEqual(declared);
  });
});
