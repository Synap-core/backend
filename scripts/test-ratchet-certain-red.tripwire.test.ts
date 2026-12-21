/**
 * certainRed (scripts/test-ratchet-infra.mjs): may one Full suite shard, alone,
 * call the judge's verdict red? A false "certain" would eject a merge-queue
 * entry the judge would have let through (a flake, a sick runner the infra
 * re-run heals), so this pins the rule on both sides:
 *   - certain: a new failure (not baseline, not red at base, not passed on the
 *     retry) whose shape is not a timeout or hook failure;
 *   - not certain: timeout-only, hook-timeout-only, baseline, red at base,
 *     flaky, no report (a crashed shard), an empty report;
 *   - equivalence: a certain shard is never in the infra check's re-run list
 *     (classify), on the real artifacts of main run 46167404618
 *     (scripts/ci/__fixtures__/ratchet-infra, shared with
 *     test-ratchet-infra.tripwire.test.ts).
 * Replayed 2026-12-20 on the saved artifacts of the 25 failed queue runs of
 * 12-17..12-19 (17 non-timeout new failures: all certain, in the shard the
 * judge named; 2 `Hook timed out`, 4 crashes, 2 checkout errors: none) and 39
 * green queue runs (none).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import {
  baselineSet,
  certainRed,
  classify,
  main,
  readShards,
} from "./test-ratchet-infra.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = join(REPO, "scripts/ci/__fixtures__/ratchet-infra");
const RED = join(FIX, "run-46167404618");
const GREEN = join(FIX, "run-46154539677");
const CI_ROOT = "/home/runner/work/backend/backend";
const BASELINE = baselineSet(
  "packages/api/src/known-red.test.ts | team | cause | note\n"
);
const FILE = "packages/api/src/__tripwires__/pglite-ddl-ratchet.test.ts";
const SLOW = "apps/api/src/routers/pod-rate-limits.test.ts";

const ASSERTION =
  "AssertionError: Hand-built PGlite DDL rose above main. Derive the tables from the schema";
/** The shapes vitest's JSON reporter writes (seen in queue run artifacts). */
const assertionFail = {
  status: "failed",
  message: "",
  assertionResults: [
    { status: "passed", failureMessages: [] },
    { status: "failed", failureMessages: [`${ASSERTION}\n    at x:1:1`] },
  ],
};
const testTimeout = {
  status: "failed",
  message: "",
  assertionResults: [
    {
      status: "failed",
      failureMessages: ["Error: STACK_TRACE_ERROR\n    at makeTimeoutError"],
    },
  ],
};
// Queue run 50303284080 shard 4, first run AND retry: a beforeAll timed out,
// every test skipped (the false eject of 2026-12-18 13:17Z).
const hookTimeout = {
  status: "failed",
  message:
    "Hook timed out in 30000ms.\nIf this is a long-running hook, pass a timeout value",
  assertionResults: Array.from({ length: 7 }, () => ({
    status: "skipped",
    failureMessages: [],
  })),
};
const passed = {
  status: "passed",
  message: "",
  assertionResults: [{ status: "passed", failureMessages: [] }],
};

type Result = Record<string, unknown>;
/** One report file holding `results` ([file, result] pairs). */
const report = (...results: [string, Result][]) => ({
  file: "select_packages_api_shard4.json",
  json: {
    testResults: results.map(([file, r]) => ({
      name: `${CI_ROOT}/${file}`,
      ...r,
    })),
  },
});
const judge = (args: Record<string, unknown>) =>
  certainRed({ baseline: BASELINE, root: CI_ROOT, ...args });

describe("certainRed: when one shard knows the judge will fail", () => {
  it("a new assertion failure (failed twice) is certain, and names the file", () => {
    const r = judge({
      reports: [report([FILE, assertionFail], ["a.test.ts", passed])],
      retries: [report([FILE, assertionFail])],
    });
    expect(r).toEqual({
      certain: true,
      reasons: [`${FILE}: ${ASSERTION}`],
    });
  });

  it("a file that collected zero tests is certain (the judge counts it red, never infra)", () => {
    const r = judge({
      reports: [report([FILE, { status: "passed", assertionResults: [] }])],
    });
    expect(r.certain).toBe(true);
    expect(r.reasons).toEqual([`${FILE}: collected zero tests`]);
  });

  it("timeout-only is NOT certain: the infra re-run may still rescue it", () => {
    const r = judge({
      reports: [report([SLOW, testTimeout])],
      retries: [report([SLOW, testTimeout])],
    });
    expect(r).toEqual({
      certain: false,
      reasons: [`every new failure is a timeout or a hook failure: ${SLOW}`],
    });
  });

  it("hook-timeout-only is NOT certain (queue run 50303284080, the false eject)", () => {
    const r = judge({
      reports: [report([SLOW, hookTimeout])],
      retries: [report([SLOW, hookTimeout])],
    });
    expect(r.certain).toBe(false);
  });

  it("a timeout whose retry fails on an assertion IS certain: the retry shows code", () => {
    const r = judge({
      reports: [report([FILE, testTimeout])],
      retries: [report([FILE, assertionFail])],
    });
    expect(r.certain).toBe(true);
  });

  it("a mixed shard (a hook timeout AND a real new failure) is certain on the real one only", () => {
    const r = judge({
      reports: [report([SLOW, hookTimeout], [FILE, assertionFail])],
      retries: [report([SLOW, hookTimeout], [FILE, assertionFail])],
    });
    expect(r).toEqual({
      certain: true,
      reasons: [`${FILE}: ${ASSERTION}`],
    });
  });

  it("a failure already in the baseline is NOT certain", () => {
    const known = "packages/api/src/known-red.test.ts";
    expect(judge({ reports: [report([known, assertionFail])] })).toEqual({
      certain: false,
      reasons: ["no new failure"],
    });
  });

  it("a failure main's base also fails (selection redAtBase) is NOT certain: the judge excuses it too", () => {
    expect(
      judge({
        reports: [report([FILE, assertionFail])],
        redAtBase: new Set([FILE]),
      })
    ).toEqual({
      certain: false,
      reasons: [`every new failure is red at base: ${FILE}`],
    });
  });

  it("a file that passed on the retry (flaky) is NOT certain", () => {
    const r = judge({
      reports: [report([FILE, assertionFail])],
      retries: [report([FILE, passed])],
    });
    expect(r.certain).toBe(false);
  });

  it("no report (a crashed shard, infra) is NOT certain", () => {
    expect(judge({ reports: [] })).toEqual({
      certain: false,
      reasons: ["no report"],
    });
    expect(judge({ reports: undefined }).certain).toBe(false);
  });

  it("an empty report is NOT certain", () => {
    expect(judge({ reports: [report()] })).toEqual({
      certain: false,
      reasons: ["no new failure"],
    });
  });
});

describe("certainRed agrees with the infra check on the real main runs", () => {
  // The fixture's own baseline, read as the infra tripwire reads it.
  const FIX_BASELINE = baselineSet(
    readFileSync(join(FIX, "baseline-960a8ff68.txt"), "utf8")
  );
  const verdicts = (dir: string) => {
    const shards = readShards(dir);
    const { rerun } = classify({
      shards,
      baseline: FIX_BASELINE,
      root: CI_ROOT,
    });
    const certain = [...shards]
      .filter(
        ([, s]: any) =>
          certainRed({ ...s, baseline: FIX_BASELINE, root: CI_ROOT }).certain
      )
      .map(([k]) => k);
    return { rerun, certain };
  };

  it("red run 46167404618: the sick-runner shard 2 is re-run, so it is NOT certain; green run: nothing", () => {
    expect(verdicts(RED)).toEqual({ rerun: [2], certain: [] });
    expect(verdicts(GREEN)).toEqual({ rerun: [], certain: [] });
  });

  it("a real assertion failure in the sick shard makes it certain AND drops it from the re-run", () => {
    const dir = mkdtempSync(join(tmpdir(), "certain-red-"));
    try {
      cpSync(RED, dir, { recursive: true });
      writeFileSync(
        join(dir, "ratchet-shard-2", "packages_extra.json"),
        JSON.stringify(report([FILE, assertionFail]).json)
      );
      expect(verdicts(dir)).toEqual({ rerun: [], certain: [2] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ci.yml wires certainRed into the Full suite shards (merge queue only)", () => {
  const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  const shard = ci.split(/^ {2}full-suite-shard:\n/m)[1].split(/^ {2}\S/m)[0];
  const SWITCH =
    "github.event_name == 'merge_group' && vars.QUEUE_FAIL_FAST != 'off'";

  it("fail-fast is on for the merge queue only, behind the kill switch", () => {
    expect(shard).toContain(`fail-fast: \${{ ${SWITCH} }}`);
    expect(shard).not.toMatch(/fail-fast: (true|false)\s*$/m);
  });

  it("the verdict step is last, after the report upload, behind the same switch", () => {
    const steps = shard.split(/^ {6}- /m).slice(1);
    const names = steps.map((s) => s.split("\n")[0]);
    const up = names.indexOf("name: Upload this shard's reports");
    const verdict = names.indexOf("name: Shard verdict (certain red only)");
    expect(up).toBeGreaterThan(-1);
    expect(verdict).toBe(up + 1);
    expect(verdict).toBe(names.length - 1);
    expect(steps[verdict]).toContain(SWITCH);
    expect(steps[verdict]).toContain("test-ratchet-infra.mjs certain-red");
  });

  it("the judge and the infra check still run after a failed shard", () => {
    for (const id of ["full-suite-infra", "full-suite"]) {
      const job = ci.split(new RegExp(`^ {2}${id}:\\n`, "m"))[1];
      expect(job.split(/^ {2}\S/m)[0]).toMatch(
        /\n {4}if: \$\{\{ !cancelled\(\)/
      );
    }
  });
});

describe("the certain-red CLI", () => {
  const run = (args: string[]) =>
    main(["certain-red", ...args], {} as NodeJS.ProcessEnv);
  it("exits 1 on a certain red, 0 on a timeout-only shard, 0 on an unreadable dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "certain-red-cli-"));
    try {
      writeFileSync(
        join(dir, "a.json"),
        JSON.stringify(report([FILE, assertionFail]).json)
      );
      process.exitCode = 0;
      run([`--report=${dir}`]);
      expect(process.exitCode).toBe(1);
      writeFileSync(
        join(dir, "a.json"),
        JSON.stringify(report([SLOW, testTimeout]).json)
      );
      process.exitCode = 0;
      run([`--report=${dir}`]);
      expect(process.exitCode).toBe(0);
      run([`--report=${join(dir, "missing")}`]);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = 0;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
