/**
 * TRIPWIRE: "which records match?" has ONE reader, the view filter compiler
 * (`@synap/database` `ViewFilterCompiler`), behind three doors: the entity list
 * (which goal checks, automation triggers, playbook starts and a find step's
 * `filters` go through), saved views, and the older stored words
 * (`@synap/jobs` utils/stored-filter-words.ts).
 *
 * WHY. There were six: the list, a find step's own language, that language
 * copied into the `entity.query` verb, a playbook start's `only` / `unless`, a
 * playbook's filter judged in memory, and the event filters. They disagreed on
 * a missing field, on case, on a list, and one of them read what it could not
 * understand as "every record".
 *
 * WHAT IT REFUSES, over every non-test source file of the packages and apps/api
 * (derived by walking, never listed):
 *   1. SQL that compares a field NAMED AT RUN TIME (`properties->>${key} = …`),
 *      written in a template or through a drizzle operator;
 *   2. the same comparison in memory (`properties[key] === wanted`);
 *   3. a filter compiler built outside the three doors;
 *   4. the event-fact evaluator (`matchFilters`, `evaluateTriggerFilterValue`)
 *      called anywhere but the trigger matcher and its dry run.
 *
 * WHAT IT CANNOT SEE. A comparison on a FIXED field (a literal, or an
 * UPPER_CASE constant) is a query about that field, not a filter language, and
 * passes. So does a field read into a variable first and compared later, a
 * column behind an alias not called `properties`, a presence test, raw SQL over
 * `e.properties` (the data conversions), and an evaluator in another repo.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (/^(node_modules|dist|__tests__|__tripwires__)$/.test(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(name) && !/\.(test|d)\.ts$/.test(name)) out.push(p);
  }
  return out;
}

const ROOTS = [
  ...readdirSync(join(REPO, "packages")).map((p) => `packages/${p}/src`),
  "apps/api/src",
].filter((r) => existsSync(join(REPO, r)));

/** `entities.properties ->> <a field held in a variable>`, inside a template. */
const FIELD_SQL =
  "\\$\\{\\s*\\w+\\.properties\\s*\\}\\s*->>\\s*\\$\\{\\s*[a-z][\\w.]*\\s*\\}";
const COMPARED_SQL = new RegExp(
  FIELD_SQL +
    "\\s*(?:::\\w+)?\\s*\\)*\\s*" +
    "(?:=|!=|<>|<=?|>=?|(?:NOT\\s+)?(?:IN|LIKE|ILIKE)\\b)" +
    "\\s*\\(?\\s*(?:ANY\\s*\\()?\\$\\{"
);
const COMPARED_DRIZZLE = new RegExp(
  "\\b(?:eq|ne|gte?|lte?|inArray|notInArray|i?like)\\(\\s*" +
    "(?:drizzleSql|sql)(?:<[^>]*>)?`[^`]*" +
    FIELD_SQL
);
const COMPARED_IN_MEMORY =
  /\bproperties\s*(?:\?\.|!)?\s*\[\s*[a-z][\w.]*\s*\]\s*[!=]==?(?!=|\s*(?:undefined\b|null\b|""|true\b|false\b))|\bObject\.is\(\s*(?:\w+\.)?properties\s*(?:\?\.|!)?\s*\[/;
const COMPILER = /\bnew ViewFilterCompiler\(/;
const EVENT_FACTS = /\b(?:matchFilters|evaluateTriggerFilterValue)\(/;

const DOORS = [
  "packages/api/src/routers/views.ts",
  "packages/api/src/utils/entity-list-filters.ts",
  "packages/jobs/src/utils/stored-filter-words.ts",
];
const EVENT_FACT_READERS = [
  "packages/api/src/services/rules/dry-run.ts",
  "packages/jobs/src/workers/automation-trigger-matcher.ts",
  "packages/types/src/automations/filter-operators.ts",
];

const FILES = ROOTS.flatMap((r) => walk(join(REPO, r))).map((path) => ({
  rel: relative(REPO, path),
  src: readFileSync(path, "utf8"),
}));

/** Files whose code (comments out) matches; `hints` skip the rest cheaply. */
function filesWith(re: RegExp, ...hints: string[]): string[] {
  return FILES.filter(
    (f) =>
      hints.some((h) => f.src.includes(h)) &&
      re.test(f.src) &&
      re.test(stripComments(f.src, "ts"))
  )
    .map((f) => f.rel)
    .sort();
}

describe("tripwire: which records match has one reader", () => {
  it("the scan sees the sources, and each pattern sees its own case", () => {
    expect(FILES.length).toBeGreaterThan(2000);
    for (const bad of [
      "drizzleSql`${entities.properties}->>${key} = ${String(value)}`",
      "sql`(${e.properties} ->> ${op.key}::text) IN ${values}`",
    ]) {
      expect(COMPARED_SQL.test(bad), bad).toBe(true);
    }
    expect(
      COMPARED_DRIZZLE.test(
        "inArray(drizzleSql`${entities.properties}->>${slug}`, xs)"
      )
    ).toBe(true);
    for (const bad of [
      "properties?.[key] === want",
      "Object.is(properties?.[k], want)",
    ]) {
      expect(COMPARED_IN_MEMORY.test(bad), bad).toBe(true);
    }
    // A fixed field and a presence test are not a filter language.
    expect(
      COMPARED_SQL.test("sql`${entities.properties}->>${POST_ID} = ${id}`")
    ).toBe(false);
    for (const presence of ["!== undefined", "===null", '!== ""']) {
      expect(COMPARED_IN_MEMORY.test(`properties[key] ${presence}`)).toBe(
        false
      );
    }
  });

  const HOW =
    "Ask through the shared filters: `recordClausesMet` / `recordClauseSql` (@synap/jobs utils/record-clause.ts), or `entityListFiltersWhere` in the api.";

  it("no SQL compares a field named at run time", () => {
    expect(filesWith(COMPARED_SQL, "properties"), HOW).toEqual([]);
    expect(filesWith(COMPARED_DRIZZLE, "properties"), HOW).toEqual([]);
  });

  it("nothing compares one in memory", () => {
    expect(filesWith(COMPARED_IN_MEMORY, "properties"), HOW).toEqual([]);
  });

  it("the compiler is built by its three doors, and only them", () => {
    expect(filesWith(COMPILER, "ViewFilterCompiler"), HOW).toEqual(DOORS);
  });

  it("the event-fact evaluator reads events, never records", () => {
    expect(
      filesWith(EVENT_FACTS, "matchFilters(", "evaluateTriggerFilterValue("),
      HOW
    ).toEqual(EVENT_FACT_READERS);
  });
});
