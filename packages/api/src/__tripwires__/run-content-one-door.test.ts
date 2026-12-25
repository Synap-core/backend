/**
 * TRIPWIRE `run-content-one-door`: every place of the API that reads what an
 * automation run CONTAINS (what started it, what a step received or produced,
 * its outcome, its error texts) hands it out through `runContentFor`
 * (`services/runs/run-content.ts`), so it follows the reader's rights.
 *
 * WHAT IT SCANS (derived: `listScannedFiles`, every package and app; comments
 * stripped). A CONTENT READ is:
 *   - a content column of either table (`automationRuns.triggerPayload`, …);
 *   - a whole row: `.select().from(<table>)`, or the relational API / a scoped
 *     find on the table, unless its `columns` name none of them;
 *   - one of the columns named in SQL text (`trigger_payload`, …).
 * A read of one KEY that names no content (`->>'eventType'`, a channel's id)
 * is not one.
 *
 * WHAT IS REQUIRED: `runContentFor(` later in the same top-level function or
 * procedure. A file that reads content and hands none to a reader is in
 * INTERNAL, with its reason (outside `packages/api` nothing can call the
 * function: a flow's own step gives a reason code, `runErrorShown`); an entry
 * that no longer reads is red.
 *
 * WHAT IT DOES NOT SEE: a text COPIED out of a run into another table (the
 * sentence a rule is turned off with is held by `run-failure-reason.test.ts`),
 * whether the result is used (the doors' own test does:
 * `services/runs/run-content.pglite.test.ts`), a table passed through a
 * variable, SQL built by concatenation.
 *
 * And every event family that can start a run says which record it is about.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { OperationalEventTypes } from "@synap/events";
import { describe, expect, it } from "vitest";
import { listScannedFiles } from "../../../../scripts/ci/read-patterns.mjs";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import {
  FAMILIES_WITHOUT_RECORD,
  PERSONAL_FAMILIES,
  RECORD_OF_FAMILY,
} from "../services/runs/run-content.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const DOOR = "packages/api/src/services/runs/run-content.ts";

/** Reads content and returns none of it. */
const INTERNAL: Record<string, string> = {
  "packages/api/src/access/registry.ts":
    "declares the tables' relational query; it reads nothing",
  "packages/api/src/services/proposals/approval-patterns.ts":
    "takes the event type out of the payload, nothing else",
  "packages/database/src/utils/worker-enablement.ts":
    "starts a worker's held runs again with what they were given",
  "packages/jobs/src/utils/link-lineage.ts":
    "follows the chain a run was started in; returns ids",
  "packages/jobs/src/utils/post-run-summary.ts":
    "writes the run's own line in its room, which has its own readers",
  "packages/jobs/src/workers/automation-breaker.ts":
    "compares the reaper's sentence; the rule's sentence carries no cause",
  "packages/jobs/src/workers/automation-executor.ts": "runs it",
  "packages/jobs/src/workers/steps/ledger-query.ts":
    "gives a reason code, never the text (`runErrorShown`)",
  "packages/jobs/src/workers/sync-push-supplementary.ts":
    "copies whole tables to the owner's other pod",
};

const TABLE = "(?:automationRuns|automationStepRuns)";
const READS = [
  /automationRuns\.(?:triggerPayload|outputSummary|errorMessage)\b/g,
  /automationStepRuns\.(?:resolvedInputs|output|errorMessage)\b/g,
  new RegExp(`\\.select\\(\\)\\s*\\.from\\(\\s*${TABLE}\\b`, "g"),
  new RegExp(`\\bquery\\.${TABLE}\\b`, "g"),
  new RegExp(`\\.find(?:First|Many)(?:<[^()]*>)?\\(\\s*${TABLE}\\b`, "g"),
  /\b(?:trigger_payload|output_summary|resolved_inputs)\b/g,
];
const KEY_ONLY = /^\}\s*(?:->>\s*'eventType'|->\s*'data'\s*->>\s*'channelId')/;
/** The end of a top-level function, or of a router's procedure. */
const END = /\n\}|\n {2}\}\),?\n/;

/** Offsets of the content reads of `code` that no `runContentFor(` follows. */
function unguarded(code: string): string[] {
  const found: string[] = [];
  for (const re of READS)
    for (const m of code.matchAll(re)) {
      const after = code.slice(m.index + m[0].length);
      if (KEY_ONLY.test(after)) continue;
      const end = after.search(END);
      const rest = end < 0 ? after : after.slice(0, end);
      const columns = /\bcolumns:\s*\{([^}]*)\}/.exec(rest.slice(0, 800));
      if (
        /find|query/.test(m[0]) &&
        columns &&
        !/\b(?:triggerPayload|outputSummary|errorMessage|resolvedInputs|output)\b/.test(
          columns[1]!
        )
      )
        continue;
      if (!rest.includes("runContentFor(")) found.push(m[0]);
    }
  return found;
}

const files = (listScannedFiles(REPO_ROOT) as string[])
  .map((f) => ({ path: relative(REPO_ROOT, f), full: f }))
  .filter(
    (f) =>
      f.path !== DOOR &&
      // The tables' own declaration.
      !f.path.startsWith("packages/database/src/schema/")
  );
const readsOf = (full: string) =>
  unguarded(stripComments(readFileSync(full, "utf8"), "ts"));

describe("run content has one door", () => {
  it("sees a read that forgets it, in each shape, and one that does not", () => {
    for (const planted of [
      "const a = db.select({ p: automationRuns.triggerPayload }).from(automationRuns);\n}\nrunContentFor(",
      "const a = db.select().from(automationStepRuns);\n}",
      "const a = scopedDb(x).findFirst<Row>(automationRuns, { where: y });\n}",
      "const a = db.query.automationRuns.findMany();\n}",
      "const a = db.query.automationRuns.findFirst({ columns: { id: true, errorMessage: true } });\n}",
      "sql`select output_summary from automation_runs`\n}",
    ])
      expect(unguarded(planted), planted).toHaveLength(1);
    for (const fine of [
      "const a = db.select().from(automationRuns);\nawait runContentFor(x, y);\n}",
      "sql`${automationRuns.triggerPayload}->>'eventType'`\n}",
      "scopedDb(x).findFirst(automationRuns, { columns: { id: true } });\n}",
    ])
      expect(unguarded(fine), fine).toEqual([]);
  });

  it("every read of it goes through runContentFor", () => {
    // The scan reaches the doors we know.
    const paths = files.map((f) => f.path);
    expect(paths).toContain("packages/api/src/routers/automations.ts");
    expect(paths).toContain("packages/api/src/services/runs/index.ts");
    expect(paths).toContain("packages/jobs/src/workers/steps/ledger-query.ts");
    const bad = files
      .filter((f) => !(f.path in INTERNAL))
      .flatMap((f) => readsOf(f.full).map((r) => `${f.path}: ${r}`));
    expect(bad).toEqual([]);
  });

  it("each exception still reads it", () => {
    for (const path of Object.keys(INTERNAL))
      expect(readsOf(join(REPO_ROOT, path)), path).not.toEqual([]);
  });

  it("every event family says what its run is about, once", () => {
    const kinds = [
      new Set(Object.keys(RECORD_OF_FAMILY)),
      FAMILIES_WITHOUT_RECORD,
      PERSONAL_FAMILIES,
    ];
    const families = new Set(
      Object.values(OperationalEventTypes)
        // Only what goes through the fan-out can start an automation.
        .filter((e) => e.reach === "fan-out")
        .map((e) => e.type.split(".")[0]!)
    );
    expect(families.size).toBeGreaterThan(20);
    const wrong = [...families].filter(
      (f) => kinds.filter((k) => k.has(f)).length !== 1
    );
    expect(wrong).toEqual([]);
  });
});
