/**
 * TRIPWIRE `run-content-one-door`: what an automation run CONTAINS (what
 * started it, what a step received or produced, its outcome, its error texts)
 * leaves the pod through `services/runs/run-content.ts` only, so it follows the
 * reader's rights: ONE run by `readRunContent`, and a list by none of it.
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
 * WHAT IS REQUIRED: none outside that module. Two exceptions: a run's own
 * `errorMessage` whose reader gives it through `listedError(` (a list), in the
 * same function; and the files in INTERNAL, which hand none to a reader, each
 * with its reason (red once it no longer reads).
 *
 * AND THE DECLARATIONS (`run-content-touches.ts`): every kind of step, of
 * output, of start and of event that exists is declared. A kind without a line
 * is hidden from everybody but the rule's owner; this makes it a decision.
 *
 * WHAT IT DOES NOT SEE: a text COPIED out of a run into another table (the
 * sentence a rule is turned off with is held by `run-failure-reason.test.ts`,
 * the run's report by `post-run-summary.no-effect.test.ts`), whether a
 * declaration is TRUE (`run-content.pglite.test.ts` holds the kinds by
 * behaviour), a table passed through a variable, SQL built by concatenation.
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { automations } from "@synap/database/schema";
import { OperationalEventTypes } from "@synap/events";
import { describe, expect, it } from "vitest";
import { listScannedFiles } from "../../../../scripts/ci/read-patterns.mjs";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import {
  EVENT_TOUCHES,
  OUTPUT_TOUCHES,
  START_TOUCHES,
  STEP_TOUCHES,
  UNDECLARED_EVENTS,
} from "../services/runs/run-content-touches.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Reads content and hands none of it to a reader. */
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
    "writes the run's report: no text to a room with other readers (`withoutTexts`)",
  "packages/jobs/src/workers/automation-breaker.ts":
    "compares the reaper's sentence; the rule's sentence carries no cause",
  "packages/jobs/src/workers/automation-executor.ts": "runs it",
  "packages/jobs/src/workers/steps/ledger-query.ts":
    "gives a reason code, never the text (`runErrorShown`)",
  "packages/jobs/src/workers/sync-push-supplementary.ts":
    "copies rows to a pod a person connected; who reads them there is that pod's rule",
};

const TABLE = "(?:automationRuns|automationStepRuns)";
const CONTENT =
  "(?:triggerPayload|outputSummary|errorMessage|resolvedInputs|output)";
const READS = [
  new RegExp(`${TABLE}\\.${CONTENT}\\b`, "g"),
  new RegExp(`\\.select\\(\\)\\s*\\.from\\(\\s*${TABLE}\\b`, "g"),
  new RegExp(`\\bquery\\.${TABLE}\\b`, "g"),
  new RegExp(`\\.find(?:First|Many)(?:<[^()]*>)?\\(\\s*${TABLE}\\b`, "g"),
  /\b(?:trigger_payload|output_summary|resolved_inputs)\b/g,
];
const KEY_ONLY = /^\}\s*(?:->>\s*'eventType'|->\s*'data'\s*->>\s*'channelId')/;
/** The end of a top-level function, or of a router's procedure. */
const END = /\n\}|\n {2}\}\),?\n/;

/** The content reads of `code` that nothing answers for. */
function unguarded(code: string): string[] {
  const found: string[] = [];
  for (const re of READS)
    for (const m of code.matchAll(re)) {
      const after = code.slice(m.index + m[0].length);
      if (KEY_ONLY.test(after)) continue;
      const end = after.search(END);
      const rest = end < 0 ? after : after.slice(0, end);
      if (m[0].endsWith(".errorMessage") && rest.includes("listedError("))
        continue;
      const columns = /\bcolumns:\s*\{([^}]*)\}/.exec(rest.slice(0, 800));
      if (
        /find|query/.test(m[0]) &&
        columns &&
        !new RegExp(`\\b${CONTENT}\\b`).test(columns[1]!)
      )
        continue;
      found.push(m[0]);
    }
  return found;
}

const files = (listScannedFiles(REPO_ROOT) as string[])
  .map((f) => ({ path: relative(REPO_ROOT, f), full: f }))
  .filter(
    (f) =>
      !f.path.startsWith("packages/api/src/services/runs/run-content") &&
      // The tables' own declaration.
      !f.path.startsWith("packages/database/src/schema/")
  );
const source = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");
const readsOf = (path: string) => unguarded(stripComments(source(path), "ts"));

describe("run content has one door", () => {
  it("sees a read of it in each shape, and only those", () => {
    for (const planted of [
      "const a = db.select({ p: automationRuns.triggerPayload });\nlistedError(p);\n}",
      "const a = db.select({ e: automationRuns.errorMessage });\n}\nlistedError(",
      "const a = db.select().from(automationStepRuns);\n}",
      "const a = scopedDb(x).findFirst<Row>(automationRuns, { where: y });\n}",
      "const a = db.query.automationRuns.findMany();\n}",
      "const a = db.query.automationRuns.findFirst({ columns: { id: true, errorMessage: true } });\n}",
      "sql`select output_summary from automation_runs`\n}",
    ])
      expect(unguarded(planted), planted).toHaveLength(1);
    for (const fine of [
      "const a = db.select({ e: automationRuns.errorMessage });\nreturn listedError(a.e);\n}",
      "sql`${automationRuns.triggerPayload}->>'eventType'`\n}",
      "scopedDb(x).findFirst(automationRuns, { columns: { id: true } });\n}",
    ])
      expect(unguarded(fine), fine).toEqual([]);
  });

  it("no other place reads it", () => {
    // The scan reaches the doors we know.
    const paths = files.map((f) => f.path);
    for (const known of [
      "packages/api/src/routers/automations.ts",
      "packages/api/src/services/runs/index.ts",
      "packages/jobs/src/workers/steps/ledger-query.ts",
    ])
      expect(paths).toContain(known);
    const bad = paths
      .filter((p) => !(p in INTERNAL))
      .flatMap((p) => readsOf(p).map((r) => `${p}: ${r}`));
    expect(bad).toEqual([]);
  });

  it("each exception still reads it", () => {
    for (const path of Object.keys(INTERNAL))
      expect(readsOf(path), path).not.toEqual([]);
  });
});

describe("a playbook run's own texts", () => {
  /** Reads them for who already reads the run's session, or for the pod itself. */
  const BEHIND_ITS_SESSION: Record<string, string> = {
    "packages/api/src/services/access-requests/rerun-blocked.ts":
      "matches the refusal's lead; returns no text",
    "packages/api/src/services/focus-sessions/session-holder.ts":
      "who holds a session, for its reader",
    "packages/api/src/services/status/status-work.ts":
      "the sessions its reader was already given",
    "packages/jobs/src/utils/automation-parent-settle.ts":
      "a child's failure on the parent automation's run, which is run content",
  };
  const TEXTS = /\bplaybookRuns\.(?:summary|error)\b/;
  const readers = files
    .map((f) => f.path)
    .filter(
      (p) =>
        p !== "packages/api/src/services/runs/playbook-run-texts.ts" &&
        TEXTS.test(stripComments(source(p), "ts"))
    );

  it("are read through playbookRunTexts, or behind the run's session", () => {
    expect(readers.sort()).toEqual(Object.keys(BEHIND_ITS_SESSION).sort());
    for (const list of [
      "packages/api/src/services/runs/index.ts",
      "packages/api/src/services/activity/list-activity.ts",
    ])
      expect(source(list)).toContain("playbookRunTexts(");
  });
});

describe("every kind says what it can touch", () => {
  const cases = (path: string, indent: number) =>
    [
      ...stripComments(source(path), "ts").matchAll(
        new RegExp(`^ {${indent}}case "(\\w+)":`, "gm")
      ),
    ].map((m) => m[1]!);

  it("every step the executor runs, in a loop or not", () => {
    const EXECUTOR = "packages/jobs/src/workers/automation-executor.ts";
    const steps = cases(EXECUTOR, 12);
    expect(steps.length).toBeGreaterThan(20);
    const body = cases(EXECUTOR, 22);
    expect(body.length).toBeGreaterThan(8);
    expect(
      [...steps, ...body].filter((s) => !Object.hasOwn(STEP_TOUCHES, s))
    ).toEqual([]);
  });

  it("every output", () => {
    const outputs = cases("packages/jobs/src/workers/steps/output.ts", 4);
    expect(outputs.length).toBeGreaterThan(14);
    expect(outputs.filter((o) => !Object.hasOwn(OUTPUT_TOUCHES, o))).toEqual(
      []
    );
  });

  it("every start", () => {
    expect(
      automations.triggerType.enumValues.filter(
        (t) => !Object.hasOwn(START_TOUCHES, t)
      )
    ).toEqual([]);
  });

  it("every event that can start a run, once", () => {
    const families = new Set(
      Object.values(OperationalEventTypes)
        // Only what goes through the fan-out can start an automation, and not
        // all of it (an act outside the pod: no trigger may name it).
        .filter((e) => e.reach === "fan-out" && !e.type.startsWith("*."))
        .map((e) => e.type.split(".")[0]!)
    );
    expect(families.size).toBeGreaterThan(20);
    expect(
      [...families].filter(
        (f) => Object.hasOwn(EVENT_TOUCHES, f) === UNDECLARED_EVENTS.has(f)
      )
    ).toEqual([]);
  });
});
