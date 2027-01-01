/**
 * The infra-suspect shard re-run (scripts/test-ratchet-infra.mjs): a shard
 * whose red is the RUNNER's (a slow migrate step, only timeouts and hook
 * failures) is re-run once in a fresh job, and the judge reads the re-run
 * INSTEAD of the first run. A rule that called a real red "infra" would let a
 * broken change merge after one lucky re-run, so this pins the rule on the
 * REAL artifacts of two main runs (scripts/ci/__fixtures__/ratchet-infra,
 * trimmed: every file that did not pass, every retry report whole, the
 * baseline of 960a8ff68; migrate seconds from the GitHub jobs API):
 *   run-46167404618  red: shard 2 migrate 858 s (job 141048002074), the others
 *                    2-3 s; relations.create-idempotent failed twice there
 *   run-46154539677  green, the same baseline: every shard 2-3 s
 * and the ci.yml wiring (the re-run job does exactly what a shard does).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import {
  MIGRATE_SLOW_FACTOR,
  MIGRATE_SLOW_FLOOR_SECONDS,
  assemble,
  baselineSet,
  classify,
  infraLines,
  infraShape,
  isTimeout,
  parseRerun,
  readShards,
  setupFile,
  slowSetup,
} from "./test-ratchet-infra.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIX = join(REPO, "scripts/ci/__fixtures__/ratchet-infra");
const RED = join(FIX, "run-46167404618");
const GREEN = join(FIX, "run-46154539677");
// The runner's checkout: the reports name files from there.
const CI_ROOT = "/home/runner/work/backend/backend";
const BASELINE = baselineSet(
  readFileSync(join(FIX, "baseline-960a8ff68.txt"), "utf8")
);
const RELATIONS =
  "packages/api/src/routers/relations.create-idempotent.test.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "ratchet-infra-"));
/** A copy of a fixture run, to change without touching the fixture. */
const copyRun = (run: string) => {
  const dir = tmp();
  cpSync(run, dir, { recursive: true });
  return dir;
};
const run = (dir: string) =>
  classify({ shards: readShards(dir), baseline: BASELINE, root: CI_ROOT });
const shard = (r: any, k: number) => r.shards.find((s: any) => s.k === k);

/** A vitest JSON report holding one file. */
const report = (file: string, result: Record<string, unknown>) => ({
  numTotalTests: 1,
  numPassedTests: 0,
  testResults: [{ name: `${CI_ROOT}/${file}`, ...result }],
});
const ASSERTION =
  "AssertionError: expected 'exists' to be 'created' // Object.is equality";
const failedAssertion = {
  status: "failed",
  message: "",
  assertionResults: [
    { status: "passed", failureMessages: [] },
    {
      status: "failed",
      failureMessages: [`${ASSERTION}\n    at x.test.ts:3:1`],
    },
  ],
};

describe("test-ratchet-infra: the real red and green main runs", () => {
  it("the fixtures are the real runs (non-vacuity): 4 shards each, the migrate times read from the jobs API", () => {
    for (const dir of [RED, GREEN])
      expect([...readShards(dir).keys()].sort()).toEqual([1, 2, 3, 4]);
    expect(
      [...readShards(RED)].map(([k, s]: any) => [k, s.migrateSeconds])
    ).toEqual([
      [1, 3],
      [2, 858],
      [3, 3],
      [4, 2],
    ]);
    expect(BASELINE.size).toBe(15);
  });

  it("red run 46167404618: shard 2 ONLY is infra-suspect, on relations.create-idempotent", () => {
    const r = run(RED);
    expect(r.rerun).toEqual([2]);
    const s2 = shard(r, 2);
    expect(s2).toMatchObject({
      slow: true,
      seconds: 858,
      median: 3,
      suspect: true,
    });
    // The four files that passed on the in-job retry are flaky, not counted;
    // the one that failed twice is the only final new failure.
    expect(s2.failures.map((f: any) => [f.file, f.infra])).toEqual([
      [RELATIONS, true],
    ]);
    for (const k of [1, 3, 4])
      expect(shard(r, k), `shard ${k}`).toMatchObject({
        slow: false,
        suspect: false,
      });
    expect(infraLines(r)).toEqual([
      expect.stringMatching(
        /^infra-suspect: shard 2 migrate took 858 s \(median of the other shards 3 s\); every new failure is a timeout or a hook failure: packages\/api\/src\/routers\/relations\.create-idempotent\.test\.ts\. Re-run once in a fresh job\.$/
      ),
    ]);
  });

  it("green run 46154539677: nothing is re-run, no shard is slow, no line is written", () => {
    const r = run(GREEN);
    expect(r.rerun).toEqual([]);
    expect(r.shards.every((s: any) => !s.slow && s.failures.length === 0)).toBe(
      true
    );
    expect(infraLines(r)).toEqual([]);
  });

  it("a genuine assertion failure on a healthy runner is NOT infra (no re-run: a code red)", () => {
    const dir = copyRun(GREEN);
    try {
      writeFileSync(
        join(dir, "ratchet-shard-3", "packages_extra.json"),
        JSON.stringify(
          report("packages/api/src/routers/broken.test.ts", failedAssertion)
        )
      );
      const r = run(dir);
      expect(r.rerun).toEqual([]);
      expect(shard(r, 3).failures).toEqual([
        expect.objectContaining({
          file: "packages/api/src/routers/broken.test.ts",
          infra: false,
          reason: ASSERTION.slice(0, 160),
        }),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a slow migrate WITH a real assertion failure is NOT infra: the sick runner does not excuse code", () => {
    const dir = copyRun(RED);
    try {
      writeFileSync(
        join(dir, "ratchet-shard-2", "packages_extra.json"),
        JSON.stringify(
          report("packages/api/src/routers/broken.test.ts", failedAssertion)
        )
      );
      const r = run(dir);
      expect(r.rerun).toEqual([]);
      expect(shard(r, 2)).toMatchObject({ slow: true, suspect: false });
      expect(shard(r, 2).why).toMatch(
        /^1 new failure\(s\) are not a timeout \(code\): packages\/api\/src\/routers\/broken\.test\.ts/
      );
      // …and the summary still SAYS the runner was slow.
      expect(infraLines(r)).toEqual([
        expect.stringMatching(
          /^shard 2 migrate took 858 s \(median of the other shards 3 s\), not re-run: 1 new failure/
        ),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a retry that fails on a real assertion makes the file code, even after a first-run timeout", () => {
    const dir = copyRun(RED);
    try {
      const p = join(dir, "ratchet-shard-2", "packages_api_shard2_retry.json");
      const retry = JSON.parse(readFileSync(p, "utf8"));
      const rel = retry.testResults.find((t: any) =>
        t.name.endsWith(RELATIONS)
      );
      Object.assign(rel, failedAssertion);
      writeFileSync(p, JSON.stringify(retry));
      expect(run(dir).rerun).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("evidence it cannot read never re-runs: no setup file, or every shard slow (no single sick runner)", () => {
    const dir = copyRun(RED);
    try {
      rmSync(join(dir, "ratchet-shard-2", setupFile(2)));
      expect(run(dir).rerun).toEqual([]);
      for (const k of [1, 2, 3, 4])
        writeFileSync(
          join(dir, `ratchet-shard-${k}`, setupFile(k)),
          JSON.stringify({ shard: k, migrateSeconds: 858 })
        );
      expect(run(dir).rerun).toEqual([]);
      // a setup file that names another shard is not this shard's evidence
      writeFileSync(
        join(dir, "ratchet-shard-2", setupFile(2)),
        JSON.stringify({ shard: 3, migrateSeconds: 858 })
      );
      expect(readShards(dir).get(2).migrateSeconds).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the thresholds are the measured ones (29 Nov 2026: healthy max 5 s over 304 shard jobs, the sick runner 858 s), at their edges", () => {
    expect(MIGRATE_SLOW_FLOOR_SECONDS).toBe(60);
    expect(MIGRATE_SLOW_FACTOR).toBe(10);
    const m = (own: number, other: number) =>
      new Map([
        [1, other],
        [2, own],
        [3, other],
        [4, other],
      ]);
    expect(slowSetup(2, m(59, 3)).slow).toBe(false); // under the floor
    expect(slowSetup(2, m(60, 3)).slow).toBe(true); // the floor, 20x the others
    expect(slowSetup(2, m(60, 7)).slow).toBe(false); // the floor, under 10x the others' median
    expect(slowSetup(2, m(5, 1)).slow).toBe(false); // the largest healthy value measured
    expect(slowSetup(2, new Map([[2, 60]])).slow).toBe(true); // no other shard: the floor alone
    expect(slowSetup(2, new Map([[1, 3]]))).toMatchObject({
      slow: false,
      seconds: null,
    }); // unmeasured
  });
});

describe("test-ratchet-infra: the timeout shape", () => {
  const timeoutTest = {
    status: "failed",
    failureMessages: [
      "Error: STACK_TRACE_ERROR\n    at task (runner/index.js:796:27)",
    ],
  };
  it.each([
    [
      "every failed test a vitest timeout (STACK_TRACE_ERROR)",
      {
        status: "failed",
        message: "",
        assertionResults: [{ status: "passed" }, timeoutTest],
      },
      true,
    ],
    [
      "a file-level hook timeout, its tests skipped",
      {
        status: "failed",
        message: "Hook timed out in 30000ms.\nIf this is…",
        assertionResults: [{ status: "skipped" }],
      },
      true,
    ],
    [
      "a describe-level hook failure (empty message, tests skipped)",
      {
        status: "failed",
        message: "",
        assertionResults: [{ status: "passed" }, { status: "skipped" }],
      },
      true,
    ],
    [
      "a real assertion beside a timeout",
      {
        status: "failed",
        message: "",
        assertionResults: [
          timeoutTest,
          { status: "failed", failureMessages: [ASSERTION] },
        ],
      },
      false,
    ],
    [
      "an import error (file message, no test)",
      {
        status: "failed",
        message: "Failed to load url ./missing.js",
        assertionResults: [],
      },
      false,
    ],
    [
      "a failed file with no message and no test",
      { status: "failed", message: "", assertionResults: [] },
      false,
    ],
    [
      "a file that collected zero tests (status passed)",
      { status: "passed", message: "", assertionResults: [] },
      false,
    ],
    [
      "a failed test with no failure message",
      {
        status: "failed",
        message: "",
        assertionResults: [{ status: "failed", failureMessages: [] }],
      },
      false,
    ],
  ])("%s → %s", (_name, result, expected) => {
    expect(infraShape(result)).toBe(expected);
  });

  it("the timeout texts of vitest's makeTimeoutError, and nothing else", () => {
    expect(isTimeout("Error: STACK_TRACE_ERROR\n at x")).toBe(true);
    expect(isTimeout("Test timed out in 5000ms.\nIf this…")).toBe(true);
    expect(isTimeout("Hook timed out in 30000ms.")).toBe(true);
    expect(isTimeout(ASSERTION)).toBe(false);
    expect(
      isTimeout("Error: duplicate key value violates unique constraint")
    ).toBe(false);
  });
});

describe("test-ratchet-infra: the judge's reports directory", () => {
  const files = (d: string) => readdirSync(d).sort();

  it("a re-run shard's reports come ONLY from its re-run; the others from their first run", () => {
    const from = copyRun(RED);
    const to = tmp();
    try {
      cpSync(
        join(from, "ratchet-shard-2"),
        join(from, "ratchet-rerun-shard-2"),
        { recursive: true }
      );
      const rr = join(from, "ratchet-rerun-shard-2");
      // The re-run passed: no retry report, relations green.
      rmSync(join(rr, "packages_api_shard2_retry.json"));
      writeFileSync(
        join(rr, "packages_api_shard2.json"),
        JSON.stringify(
          report(RELATIONS, {
            status: "passed",
            message: "",
            assertionResults: [{ status: "passed" }],
          })
        )
      );
      const r = assemble({ from, to, rerun: [2] });
      expect(r.missing).toEqual([]);
      // The first run's retry report never vouches for the re-run.
      expect(existsSync(join(to, "packages_api_shard2_retry.json"))).toBe(
        false
      );
      expect(readFileSync(join(to, "packages_api_shard2.json"), "utf8")).toBe(
        readFileSync(join(rr, "packages_api_shard2.json"), "utf8")
      );
      for (const k of [1, 3, 4])
        expect(
          existsSync(join(to, `packages_api_shard${k}.json`)),
          `shard ${k}`
        ).toBe(true);
    } finally {
      rmSync(from, { recursive: true, force: true });
      rmSync(to, { recursive: true, force: true });
    }
  });

  it("a planned re-run with no artifact: nothing of that shard reaches the judge (no-report, red)", () => {
    const from = copyRun(RED);
    const to = tmp();
    try {
      const r = assemble({ from, to, rerun: [2] });
      expect(r.missing).toEqual([2]);
      expect(existsSync(join(to, "packages_api_shard2.json"))).toBe(false);
      expect(existsSync(join(to, "packages_api_shard1.json"))).toBe(true);
    } finally {
      rmSync(from, { recursive: true, force: true });
      rmSync(to, { recursive: true, force: true });
    }
  });

  it("no re-run: the same files merge-multiple gave the judge", () => {
    const to = tmp();
    try {
      assemble({ from: GREEN, to, rerun: [] });
      const merged = new Set<string>();
      for (const k of [1, 2, 3, 4])
        for (const f of files(join(GREEN, `ratchet-shard-${k}`))) merged.add(f);
      expect(files(to)).toEqual([...merged].sort());
    } finally {
      rmSync(to, { recursive: true, force: true });
    }
  });

  it("a lone artifact (download-artifact puts it in `path` with no folder): read as its shard, copied as it is", () => {
    const from = tmp();
    const to = tmp();
    try {
      cpSync(join(RED, "ratchet-shard-2"), from, { recursive: true });
      expect([...readShards(from).keys()]).toEqual([2]);
      // One shard alone (a one-shard PR selection): the floor decides, and
      // its only final new failure is a hook failure.
      expect(run(from).rerun).toEqual([2]);
      expect(assemble({ from, to, rerun: [] })).toEqual({
        copied: files(from).length,
        missing: [],
      });
      expect(files(to)).toEqual(files(from));
      expect(assemble({ from, to: tmp(), rerun: [2] }).missing).toEqual([2]);
    } finally {
      rmSync(from, { recursive: true, force: true });
      rmSync(to, { recursive: true, force: true });
    }
  });

  it("--rerun is a JSON array of shard numbers; anything else throws (never a silent empty)", () => {
    expect(parseRerun("[2]")).toEqual([2]);
    expect(parseRerun("")).toEqual([]);
    expect(() => parseRerun("2")).toThrow();
    expect(() => parseRerun('["2"]')).toThrow();
    expect(() => parseRerun("[0]")).toThrow();
  });

  it("the CLI: classify writes rerun=[2] for the red run and says why in the summary", () => {
    const out = join(tmp(), "out");
    const summary = join(tmp(), "summary");
    writeFileSync(out, "");
    const r = spawnSync(
      "node",
      [
        join(REPO, "scripts/test-ratchet-infra.mjs"),
        "classify",
        `--from=${RED}`,
        `--root=${CI_ROOT}`,
        // The list the recorded run was judged under, never today's: a line
        // that moves on the live list must not change this run's verdict.
        `--baseline=${join(FIX, "baseline-960a8ff68.txt")}`,
      ],
      {
        env: {
          ...process.env,
          GITHUB_OUTPUT: out,
          GITHUB_STEP_SUMMARY: summary,
        },
        encoding: "utf8",
      }
    );
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("rerun=[2]\n");
    expect(readFileSync(summary, "utf8")).toContain(
      "infra-suspect: shard 2 migrate took 858 s (median of the other shards 3 s)"
    );
  });
});

// ci.yml read as text: the jobs block, split per job at two-space indent.
describe("test-ratchet-infra: ci.yml wiring", () => {
  const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  const jobs = ci
    .slice(ci.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[A-Za-z0-9_-]+:\s*\n)/)
    .slice(1)
    .map((block) => ({
      id: /^ {2}([A-Za-z0-9_-]+):/m.exec(block)?.[1] ?? "",
      if: /^ {4}if: (.+)$/m.exec(block)?.[1] ?? "",
      needs: /^ {4}needs: (.+)$/m.exec(block)?.[1] ?? "",
      steps: (block.split(/^ {4}steps:\n/m)[1] ?? "")
        .split(/^ {6}- /m)
        .slice(1),
      block,
    }));
  const job = (id: string) => {
    const j = jobs.find((x) => x.id === id);
    expect(j, id).toBeDefined();
    return j!;
  };
  const step = (id: string, name: RegExp) => {
    const s = job(id).steps.find((x) => name.test(x.split("\n")[0]));
    expect(s, `${id}: ${name}`).toBeDefined();
    return s!;
  };

  // A step's text runs to the next `- `: the comment lines above that next
  // step are not the step's code.
  const code = (s: string) =>
    s
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n")
      .trimEnd();

  it("the re-run job runs a shard's own migrate, selection and Test steps, line for line", () => {
    for (const name of [
      /^name: Start the test database \(in the background\)$/,
      /^name: Wait for the test database$/,
      /^name: Remove the test database$/,
      /^name: Migrate the test database$/,
      /^name: Collect the test selection$/,
      /^name: Test \(shard /,
      /^name: Monorepo layout/,
    ]) {
      const shard = code(step("full-suite-shard", name));
      expect(shard.split("\n").length, String(name)).toBeGreaterThan(2); // non-vacuity
      expect(code(step("full-suite-shard-rerun", name)), String(name)).toBe(
        shard
      );
    }
    // The same Postgres, pinned by the Start and Wait steps above: neither job
    // has a `services:` block (one there would be a second, unpinned database).
    for (const id of ["full-suite-shard", "full-suite-shard-rerun"]) {
      expect(job(id).block, id).not.toMatch(/^ {4}services:/m);
      // started before the install, waited for after it and before the migrate
      const at = [
        /^name: Start the test database/,
        /^name: Monorepo layout/,
        /^name: Wait for the test database/,
        /^name: Migrate the test database/,
      ].map((name) => job(id).steps.indexOf(step(id, name)));
      expect(at, id).toEqual([...at].sort((a, b) => a - b));
    }
  });

  it("each shard writes the setup file the infra check reads, beside its reports", () => {
    const migrate = step(
      "full-suite-shard",
      /^name: Migrate the test database$/
    );
    expect(migrate).toContain(
      '> "coverage/test-ratchet/shard-$SHARD.setup.json"'
    );
    expect(setupFile(2)).toBe("shard-2.setup.json");
    expect(
      step("full-suite-shard", /^name: Upload this shard's reports$/)
    ).toContain("path: coverage/test-ratchet/");
  });

  it("the infra check classifies the first runs; the re-run job takes its matrix from it and uploads under its own name", () => {
    const infra = job("full-suite-infra");
    expect(infra.needs).toContain("full-suite-shard");
    expect(infra.if).toContain("needs.preflight.outputs.hold != 'true'");
    expect(infra.block).toContain("rerun: ${{ steps.classify.outputs.rerun }}");
    expect(infra.block).toContain("pattern: ratchet-shard-*");
    expect(infra.block).not.toMatch(/merge-multiple|secrets\.|permissions:/);
    expect(
      step("full-suite-infra", /^name: Name the infra-suspect shards$/)
    ).toContain("node scripts/test-ratchet-infra.mjs classify");
    const rerun = job("full-suite-shard-rerun");
    expect(rerun.block).toContain(
      "shard: ${{ fromJSON(needs.full-suite-infra.outputs.rerun) }}"
    );
    expect(rerun.if).toContain("needs.full-suite-infra.outputs.rerun != '[]'");
    expect(rerun.if).toContain("needs.full-suite-infra.outputs.rerun != ''");
    expect(rerun.block).toContain(
      "name: ratchet-rerun-shard-${{ matrix.shard }}"
    );
  });

  it("the judge waits for both, assembles from the per-artifact folders, and fails on a broken infra check", () => {
    const judge = jobs.find((j) =>
      /^ {4}name: .*'Full suite' \}\}$/m.test(j.block)
    )!;
    expect(judge.needs).toContain("full-suite-infra");
    expect(judge.needs).toContain("full-suite-shard-rerun");
    const collect = judge.steps.find((s) =>
      s.startsWith("name: Collect the shards' reports")
    )!;
    expect(collect).toContain("pattern: ratchet-*shard-*");
    expect(collect).not.toContain("merge-multiple");
    // the one pattern matches the first runs and the re-runs
    const glob = new RegExp(`^${"ratchet-*shard-*".replaceAll("*", ".*")}$`);
    expect(
      glob.test("ratchet-shard-2") && glob.test("ratchet-rerun-shard-2")
    ).toBe(true);
    const asm = judge.steps.find((s) =>
      s.startsWith("name: Assemble the reports")
    )!;
    expect(asm).toContain('--to="$RUNNER_TEMP/ratchet"');
    expect(asm).toContain(
      "RERUN: ${{ needs.full-suite-infra.outputs.rerun || '[]' }}"
    );
    expect(judge.steps.indexOf(asm)).toBeLessThan(
      judge.steps.findIndex((s) => s.startsWith("name: Test ratchet"))
    );
    const every = judge.steps.find((s) =>
      s.startsWith("name: Every shard job succeeded")
    )!;
    expect(every).toContain(
      '[ "${{ needs.full-suite-infra.result }}" = "success" ]'
    );
    expect(every).toContain("needs.full-suite-shard-rerun.result");
  });
});
