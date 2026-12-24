/**
 * TRIPWIRE — `automations.run_count` has ONE writer: the settle door
 * (`settleAutomationRunCounters`, automation-breaker.ts), which every run end
 * path calls once, when that path's terminal write landed (ticket 85133a81;
 * lane 6bd2af5c moved the writer from the executor's finish to the door).
 *
 * The dispatchers (the cron scheduler and the event trigger matcher) also added
 * 1 when they enqueued the run, so every automation read twice its runs (live:
 * 142 runs for 70 outcomes).
 *
 * Scans every non-test source file of the jobs and api packages (derived, not
 * hand-listed) for a `runCount:` write computed from `automations.runCount`
 * (an increment, whether written as raw SQL or through a helper) and expects
 * exactly the settle door. It does not see a write that sets an absolute
 * value (`runCount: values.runCount`, the replica import), on purpose.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" || name === "dist" ? [] : sources(path);
    }
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

/**
 * A `runCount:` value computed FROM `automations.runCount`: raw SQL
 * (`drizzleSql\`…${automations.runCount}…\``) or a helper call
 * (`bump(automations.runCount, …)`). A select projection
 * (`runCount: automations.runCount`) is a read and does not match.
 */
const INCREMENT =
  /runCount:\s*(?:drizzleSql`[^`]*automations\.runCount|\w+\(\s*automations\.runCount)/;

describe("automation runCount — one writer (85133a81)", () => {
  it("SELF-CHECK: the pattern sees both shapes of an increment", () => {
    expect(INCREMENT.test("runCount: bump(automations.runCount, dRun),")).toBe(
      true
    );
    expect(
      INCREMENT.test("runCount: drizzleSql`${automations.runCount} + 1`,")
    ).toBe(true);
    expect(INCREMENT.test("runCount: values.runCount,")).toBe(false);
    // A read: a select projection of the column.
    expect(INCREMENT.test("runCount: automations.runCount,")).toBe(false);
  });

  const writers = ["jobs/src", "api/src"]
    .flatMap((d) => sources(join(PACKAGES, d)))
    .filter((f) => INCREMENT.test(stripComments(readFileSync(f, "utf8"), "ts")))
    .map((f) => relative(PACKAGES, f));

  it("only the settle door increments it", () => {
    expect(
      writers,
      "A second runCount writer doubles every automation's runs. Count a run once, through settleAutomationRunCounters (automation-breaker.ts), when it ends."
    ).toEqual(["jobs/src/workers/automation-breaker.ts"]);
  });
});
