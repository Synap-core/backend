/**
 * .github/workflows/draft-tests.yml gives a DRAFT PR two answers before it is
 * marked ready (scripts/ci/draft-tests.mjs header): every tripwire judged
 * against the Full suite's baseline (shadow), and, with the label
 * `run-tests`, the targeted tests against Postgres. Pinned here:
 *   1. ONE targeted selection: a negctl branch (ci-changes.mjs decide()) and
 *      a labelled draft read the same targetedTests(), and the two workflow
 *      loops that run it are the same lines;
 *   2. the early selection is every tripwire of this checkout, in one shard,
 *      a plan the ratchet's judge accepts (selectionProblems);
 *   3. the report reads the judge's own problem list (never a test's output
 *      above it), and an unknown exit code is never green;
 *   4. the workflow can never pass for CI: not named CI, no job named like
 *      a required check, no workflow_run listener wakes on it, ci.yml keeps
 *      no `labeled` trigger, drafts from this repository only, read-only,
 *      no PR comment, a timeout and a per-PR cancelling group on every job.
 * NOT COVERED: GitHub's own evaluation of the `if:` and `concurrency`
 * expressions (read as text here; proven by the runs of backend#2111, the PR
 * that added this file), and the run time of the early job (17 min on its
 * first run: setup 4 min, packages/api's 417 tripwires 642 s in one vitest).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  RED_MARKER,
  RUN_TESTS_LABEL,
  earlyHint,
  earlyPostPayload,
  earlyReport,
  tripwireSelection,
  // @ts-expect-error — plain ESM script, no declarations
} from "./draft-tests.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { QUEUE_REUSE_CHECKS, decide, targetedTests } from "../ci-changes.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { REQUIRED_CHECKS } from "./release-gate-wait.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { suiteDirs } from "./affected.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { selectionProblems } from "../test-ratchet-shards.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { discoverTripwires } from "../tripwire-discovery.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(join(REPO, p), "utf8");
const WF = read(".github/workflows/draft-tests.yml");
const CI = read(".github/workflows/ci.yml");

// A workflow's jobs, split at two-space indent (as ci-changes.tripwire reads ci.yml).
const jobsOf = (text: string) =>
  text
    .slice(text.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[A-Za-z0-9_-]+:\s*\n)/)
    .slice(1)
    .map((block) => ({
      id: /^ {2}([A-Za-z0-9_-]+):/m.exec(block)?.[1] ?? "",
      name: (/^ {4}name: (.+)$/m.exec(block)?.[1] ?? "").replace(/^"|"$/g, ""),
      if: /^ {4}if: (.+)$/m.exec(block)?.[1] ?? "",
      block,
    }));
const JOBS = jobsOf(WF);
// The per-package vitest loop of a `run:` block: from `failed=""` to `done`.
const loopOf = (block: string) => {
  const lines = block.split("\n").map((l) => l.trim());
  const from = lines.indexOf('failed=""');
  const to = lines.indexOf("done", from);
  return from === -1 || to === -1 ? [] : lines.slice(from, to + 1);
};

describe("1. one targeted selection: negctl and a labelled draft", () => {
  const files = [
    "packages/api/src/a.ts",
    "packages/jobs/src/b.test.ts",
    "packages/api/src/a.test.ts",
    "scripts/c.mjs",
  ];
  const siblings = (f: string) =>
    f === "packages/api/src/a.ts"
      ? ["packages/api/src/a.test.ts", "packages/api/src/a.pglite.test.ts"]
      : f === "scripts/c.mjs"
        ? ["scripts/c.tripwire.test.ts"]
        : [];

  it("changed test files and the tests beside changed sources, sorted, once each", () => {
    expect(targetedTests(files, siblings)).toEqual([
      "packages/api/src/a.pglite.test.ts",
      "packages/api/src/a.test.ts",
      "packages/jobs/src/b.test.ts",
      "scripts/c.tripwire.test.ts",
    ]);
    // A test file's own siblings are not asked for.
    expect(
      targetedTests(["x/y.test.ts"], () => {
        throw new Error("asked");
      })
    ).toEqual(["x/y.test.ts"]);
    expect(targetedTests([], siblings)).toEqual([]);
  });

  it("decide() gives a negctl branch exactly targetedTests()", () => {
    const d = decide({
      event: "pull_request",
      headRef: "negctl/x",
      draft: true,
      files,
      siblingTests: siblings,
    });
    expect(d.negctl).toBe(true);
    expect(d.negctlTests).toEqual(targetedTests(files, siblings));
    expect(d.reason).toContain("only its 4 test file(s) run");
  });

  it("the draft job runs ci.yml's 'Targeted tests' loop, line for line", () => {
    const negctl = jobsOf(CI).find((j) => j.id === "targeted-tests");
    const draft = JOBS.find((j) => j.id === "targeted-tests");
    const a = loopOf(negctl?.block ?? "");
    const b = loopOf(draft?.block ?? "");
    expect(a.length).toBeGreaterThan(5);
    expect(b).toEqual(a);
    expect(draft?.block).toContain("node scripts/ci/draft-tests.mjs targeted");
  });
});

describe("2. the early selection: every tripwire, one shard, a plan the judge accepts", () => {
  const tripwires: string[] = discoverTripwires(REPO).map((f: string) =>
    relative(REPO, f)
  );
  const sel = tripwireSelection({ tripwires, suiteDirs: suiteDirs(REPO) });

  it("holds every tripwire (the scripts/ci ones too) and nothing else", () => {
    expect(tripwires.length).toBeGreaterThan(100);
    expect(tripwires).toContain("scripts/ci/draft-tests.tripwire.test.ts");
    expect([...sel.tests].sort()).toEqual([...tripwires].sort());
    expect(sel.dropped).toEqual([]);
  });

  it("is one shard, and the ratchet's judge finds no problem in it", () => {
    expect(sel.shards).toBe(1);
    expect(sel.runs.every((r: { shard: number }) => r.shard === 1)).toBe(true);
    expect(selectionProblems(sel, tripwires)).toEqual([]);
    expect(sel.full).toBeUndefined();
  });
});

describe("3. the report: the judge's own problem list; no exit code is never green", () => {
  const red = [
    "─── scripts (exit 1, 12s) ───",
    "  [new-failure]", // a test printing a header-like line above the judge
    "      packages/api/src/not-this.test.ts",
    `\n${RED_MARKER} — 2 problem(s)\n`,
    "  [new-failure]",
    "      1 file(s) fail that are not in the baseline (failed twice where a retry ran). Fix them; the baseline is not a place to park new red:",
    "      scripts/agnostic-backend.tripwire.test.ts",
    "        ↳ AssertionError: expected 41 to be less than or equal to 40",
    "",
    "  [fixed]",
    "      1 baseline file(s) now pass — remove them from scripts/test-ratchet-baseline.txt so they can never regress unseen:",
    "      packages/api/src/old.tripwire.test.ts",
    "",
  ].join("\n");

  it("a red run names its files, kinds and reasons, with annotations", () => {
    const r = earlyReport({ log: red, exit: "1" });
    expect(r.verdict).toBe("red");
    expect(r.kinds).toEqual(["new-failure", "fixed"]);
    expect(r.files).toEqual([
      {
        file: "scripts/agnostic-backend.tripwire.test.ts",
        kind: "test",
        reason: "AssertionError: expected 41 to be less than or equal to 40",
      },
      {
        file: "packages/api/src/old.tripwire.test.ts",
        kind: "fixed",
        reason: "",
      },
    ]);
    expect(r.annotations[0]).toMatch(
      /^::error file=scripts\/agnostic-backend\.tripwire\.test\.ts,title=Early tripwire \(draft%2C shadow\)::/
    );
    expect(r.summary).toContain("### Early tripwires (draft, shadow): red");
    expect(r.summary).toContain("Shadow stage");
  });

  it("green on exit 0; crashed when the judge printed no verdict or no exit code is known", () => {
    expect(earlyReport({ log: "✓ test ratchet OK", exit: "0" }).verdict).toBe(
      "green"
    );
    expect(earlyReport({ log: "boom", exit: "1" }).verdict).toBe("crashed");
    expect(earlyReport({ log: "", exit: "" }).verdict).toBe("crashed");
    expect(earlyReport({ log: "", exit: undefined }).verdict).toBe("crashed");
    expect(earlyReport({ log: red, exit: "" }).verdict).toBe("red");
  });
});

describe("3b. the early post payload: files, kinds and a fix hint", () => {
  it("hints: pglite DDL ratchet, baseline SQL, baseline lines; none otherwise", () => {
    expect(
      earlyHint({ file: "x/pglite-ddl-ratchet.tripwire.test.ts", kind: "test" })
    ).toContain("schema helper");
    expect(
      earlyHint({
        file: "a.test.ts",
        kind: "test",
        reason: "baseline SQL edit unguarded",
      })
    ).toContain("to_regclass");
    expect(earlyHint({ file: "a.test.ts", kind: "fixed" })).toContain(
      "test-ratchet-baseline.txt"
    );
    expect(earlyHint({ file: "a.test.ts", kind: "test", reason: "x" })).toBe(
      ""
    );
  });

  it("carries the verdict and each failing file with its hint", () => {
    expect(
      earlyPostPayload({
        verdict: "red",
        files: [{ file: "a.test.ts", kind: "stale", reason: "" }],
      })
    ).toEqual({
      verdict: "red",
      files: [
        {
          file: "a.test.ts",
          kind: "stale",
          reason: "",
          hint: "remove its line from scripts/test-ratchet-baseline.txt",
        },
      ],
    });
  });
});

describe("4. the workflow can never pass for CI", () => {
  it("finds its two jobs", () => {
    expect(JOBS.map((j) => j.id)).toEqual([
      "early-tripwires",
      "targeted-tests",
    ]);
  });

  it("is not named CI, and no job is named like a required check", () => {
    expect(/^name: (.+)$/m.exec(WF)?.[1]).toBe("Draft tests");
    expect(REQUIRED_CHECKS.length).toBeGreaterThanOrEqual(5);
    for (const j of JOBS) {
      expect(j.name, j.id).not.toBe("");
      for (const req of [...REQUIRED_CHECKS, ...QUEUE_REUSE_CHECKS])
        expect(j.name.toLowerCase().startsWith(req.toLowerCase()), j.name).toBe(
          false
        );
    }
  });

  it("no workflow_run listener wakes on it (the merge bot, pod observations, red-main, docker-publish)", () => {
    const dir = join(REPO, ".github/workflows");
    const listened = readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f))
      .flatMap((f) =>
        [
          ...readFileSync(join(dir, f), "utf8").matchAll(
            /^ {4}workflows: \[([^\]]*)\]/gm
          ),
        ].flatMap((m) => m[1].split(",").map((s) => s.trim().replace(/"/g, "")))
      );
    expect(listened).toContain("CI");
    expect(listened).not.toContain("Draft tests");
  });

  it("only pull_request, never ready_for_review; ci.yml keeps no `labeled`", () => {
    const on = WF.slice(WF.indexOf("\non:\n"), WF.indexOf("\npermissions:"));
    expect(on).toContain(
      "types: [opened, synchronize, reopened, labeled, converted_to_draft]"
    );
    expect(on).not.toMatch(
      /^ {2}(pull_request_target|push|merge_group|workflow_run|issue_comment|schedule|workflow_dispatch):/m
    );
    expect(CI).toMatch(
      /^ {4}types: \[opened, synchronize, reopened, ready_for_review\]$/m
    );
    expect(CI).not.toMatch(/^ {4}types: \[[^\]]*labeled/m);
  });

  it("every job: a draft from this repository, not negctl, with a timeout and a per-PR cancelling group", () => {
    for (const j of JOBS) {
      expect(j.if, j.id).toContain("github.event.pull_request.draft == true");
      expect(j.if, j.id).toContain(
        "github.event.pull_request.head.repo.full_name == github.repository"
      );
      expect(j.if, j.id).toContain("!startsWith(github.head_ref, 'negctl/')");
      expect(j.block, j.id).toMatch(/^ {4}timeout-minutes: \d+$/m);
      expect(j.block, j.id).toMatch(
        /^ {6}group: draft-tests-[a-z]+-\$\{\{ github\.event\.pull_request\.number \}\}/m
      );
      expect(j.block, j.id).toMatch(/^ {6}cancel-in-progress: true$/m);
    }
    const targeted = JOBS.find((j) => j.id === "targeted-tests");
    expect(targeted?.if).toContain(
      `contains(github.event.pull_request.labels.*.name, '${RUN_TESTS_LABEL}')`
    );
    expect(JOBS.find((j) => j.id === "early-tripwires")?.if).toContain(
      "github.event.action != 'labeled'"
    );
  });

  it("read-only, no PR comment, and only the secrets ci.yml's setup passes", () => {
    expect(WF).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(WF).not.toMatch(/^ {4}permissions:/m);
    expect(WF).not.toMatch(/: write\b/);
    expect(WF).not.toMatch(/gh (pr|issue) comment|\/comments\b|createComment/);
    const secrets = [...WF.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
    // The two pod secrets are the early job's last step only (pinned below).
    expect([...new Set(secrets)].sort()).toEqual([
      "CROSS_REPO_TOKEN",
      "SYNAP_OBS_KEY",
      "SYNAP_POD_URL",
      "SYNAP_READER_APP_KEY",
    ]);
    expect(WF).not.toContain("github.token");
  });

  it("a red verdict is posted by ONE last, optional, non-failing step", () => {
    const early = JOBS.find((j) => j.id === "early-tripwires")?.block ?? "";
    const steps = early.split(/\n(?= {6}- name: )/);
    const post = steps[steps.length - 1];
    expect(post).toContain("continue-on-error: true");
    expect(post).toContain(
      "if: ${{ !cancelled() && vars.SYNAP_EARLY_TRIPWIRE_POST != 'off' }}"
    );
    expect(post).toContain("SYNAP_POD_URL: ${{ secrets.SYNAP_POD_URL }}");
    expect(post).toContain("SYNAP_OBS_KEY: ${{ secrets.SYNAP_OBS_KEY }}");
    expect(post).toContain(
      'node scripts/pod-observation.mjs early --input="$RUNNER_TEMP/early/post.json"'
    );
    // The report step writes what it reads; the pod secrets reach no other step.
    expect(early).toContain('--post-out="$RUNNER_TEMP/early/post.json"');
    expect(early.match(/secrets\.SYNAP_(POD_URL|OBS_KEY)/g)).toHaveLength(2);
    expect(early).not.toContain("github.token");
  });

  it("the early job never fails on the verdict (shadow)", () => {
    const early = JOBS.find((j) => j.id === "early-tripwires")?.block ?? "";
    expect(early).toContain(
      'node scripts/test-ratchet.mjs --select="$RUNNER_TEMP/early/selection.json"'
    );
    expect(early).toContain("set +e");
    expect(early).toMatch(
      /echo "exit=\$\{PIPESTATUS\[0\]\}" >> "\$GITHUB_OUTPUT"\n\s+exit 0\n/
    );
  });
});
