/**
 * .github/workflows/draft-tests.yml gives a DRAFT PR two answers before it is
 * marked ready (scripts/ci/draft-tests.mjs header): every tripwire and every
 * guard of a changed file judged against the Full suite's baseline, and, with the label
 * `run-tests`, the targeted tests against Postgres. Pinned here:
 *   1. ONE targeted selection: a negctl branch (ci-changes.mjs decide()) and
 *      a labelled draft read the same targetedTests(), and the two workflow
 *      loops that run it are the same lines;
 *   2. the early selection is every tripwire of this checkout plus the tests
 *      that read a changed file, in one shard, a plan the ratchet's judge
 *      accepts (selectionProblems);
 *   3. the report reads the judge's own problem list (never a test's output
 *      above it), and an unknown exit code is never green;
 *   4. the workflow can never pass for CI: not named CI, no job named like
 *      a required check, no workflow_run listener wakes on it, ci.yml keeps
 *      no `labeled` trigger, drafts from this repository only, read-only,
 *      no PR comment, a timeout and a per-PR cancelling group on every job;
 *   5. no pod secret where PR code runs: no workflow triggered by
 *      `pull_request` names SYNAP_OBS_KEY or SYNAP_POD_URL, and the red
 *      verdict is posted by draft-tests-post.yml (workflow_run, the default
 *      branch's script only, the verdict file read as untrusted data).
 * NOT COVERED: GitHub's own evaluation of the `if:` and `concurrency`
 * expressions (read as text here; proven by the runs of backend#2111, the PR
 * that added this file), and the run time of the early job (17 min on its
 * first run: setup 4 min, packages/api's 417 tripwires 642 s in one vitest).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  RED_MARKER,
  RUN_TESTS_LABEL,
  earlyHint,
  earlyPostPayload,
  earlyReport,
  guardTests,
  tripwireSelection,
  // @ts-expect-error — plain ESM script, no declarations
} from "./draft-tests.mjs";
// @ts-expect-error — plain ESM script, no declarations
import {
  NODE_TEST_FILE,
  QUEUE_REUSE_CHECKS,
  decide,
  targetedTests,
} from "../ci-changes.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { REQUIRED_CHECKS } from "./release-gate-wait.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { suiteDirs } from "./affected.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { selectionProblems } from "../test-ratchet-shards.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { discoverTripwires } from "../tripwire-discovery.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { buildGraph } from "./import-graph.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(join(REPO, p), "utf8");
const WF = read(".github/workflows/draft-tests.yml");
const POST = read(".github/workflows/draft-tests-post.yml");
const WORKFLOWS = join(REPO, ".github/workflows");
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
const ALL_JOBS = jobsOf(WF);
/** The job that asks whether the merge queue has entries (queue-first.mjs). */
const GATE = ALL_JOBS.find((j) => j.id === "queue-first");
/** The jobs that test the draft. */
const JOBS = ALL_JOBS.filter((j) => j.id !== "queue-first");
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

  it("leaves node:test files to the deploy tests, which still run them", () => {
    // deploy/pod-agent/*.test.js are node --test files: vitest finds no suite
    // in them (a red "No test suite found" on any PR touching pull.js).
    const agent = (f: string) =>
      f === "deploy/pod-agent/pull.js" ? ["deploy/pod-agent/pull.test.js"] : [];
    expect(
      targetedTests(
        ["deploy/pod-agent/pull.js", "deploy/pod-agent/trust.test.js"],
        agent
      )
    ).toEqual([]);
    expect(NODE_TEST_FILE.test("deploy/pod-agent/pull.test.js")).toBe(true);
    expect(NODE_TEST_FILE.test("packages/api/src/a.test.ts")).toBe(false);
    // Left out here only because this runner still runs them.
    expect(read("scripts/ci/deploy-tests.sh")).toContain(
      "node --test deploy/pod-agent/*.test.js"
    );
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

describe("2b. the guards: tests that read a changed file by path", () => {
  // A checkout in memory: `graph` has the shape of import-graph.mjs's.
  const edges = (o: Record<string, string[]>) =>
    new Map(Object.entries(o).map(([k, v]) => [k, new Set(v)]));
  const graph = {
    files: [
      "p/a.test.ts",
      "p/dir.test.ts",
      "p/gone.test.ts",
      "p/helper.test.ts",
      "p/imports-only.test.ts",
      "p/test-utils/read.ts",
      "p/src/x.ts",
    ],
    fileSet: new Set(["p/src/x.ts"]),
    reads: edges({
      "p/a.test.ts": ["p/src/x.ts"],
      "p/test-utils/read.ts": ["p/src/x.ts"],
    }),
    readDirs: edges({ "p/dir.test.ts": ["p/src"] }),
    missingReads: edges({ "p/gone.test.ts": ["p/old.sql"] }),
    imports: edges({
      "p/helper.test.ts": ["p/test-utils/read.ts"],
      "p/imports-only.test.ts": ["p/src/x.ts"],
    }),
  };

  it("by file, by directory, through a test helper; an import is no read", () => {
    expect(guardTests(["p/src/x.ts"], graph)).toEqual([
      "p/a.test.ts",
      "p/dir.test.ts",
      "p/helper.test.ts",
    ]);
  });

  it("a deleted file selects the test that still reads it", () => {
    expect(guardTests(["p/old.sql"], graph)).toEqual(["p/gone.test.ts"]);
    expect(guardTests([], graph)).toEqual([]);
  });

  it("on this checkout: finds a guard that is no tripwire, and the plan runs it", () => {
    const guard = "packages/database/src/__tests__/channel-type-canon.test.ts";
    const guards: string[] = guardTests(
      ["packages/database/src/schema/channels.ts"],
      buildGraph(REPO)
    );
    expect(guards).toContain(guard);
    const sel = tripwireSelection({
      tripwires: [],
      guards,
      suiteDirs: suiteDirs(REPO),
    });
    expect(sel.tests).toContain(guard);
  }, 60_000);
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
      /^::error file=scripts\/agnostic-backend\.tripwire\.test\.ts,title=Early tripwire \(draft\)::/
    );
    expect(r.summary).toContain("### Early tripwires (draft): red");
    expect(r.summary).toContain("fails unless the verdict is green");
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
  it("finds its two jobs, and the one that makes them wait", () => {
    expect(GATE).toBeDefined();
    expect(JOBS.map((j) => j.id)).toEqual([
      "early-tripwires",
      "targeted-tests",
    ]);
  });

  it("is not named CI, and no job is named like a required check", () => {
    expect(/^name: (.+)$/m.exec(WF)?.[1]).toBe("Draft tests");
    expect(REQUIRED_CHECKS.length).toBeGreaterThanOrEqual(5);
    for (const j of ALL_JOBS) {
      expect(j.name, j.id).not.toBe("");
      for (const req of [...REQUIRED_CHECKS, ...QUEUE_REUSE_CHECKS])
        expect(j.name.toLowerCase().startsWith(req.toLowerCase()), j.name).toBe(
          false
        );
    }
  });

  it("no workflow_run listener but draft-tests-post.yml wakes on it (the merge bot, pod observations, red-main, docker-publish)", () => {
    const listeners = readdirSync(WORKFLOWS)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => ({
        f,
        names: [
          ...readFileSync(join(WORKFLOWS, f), "utf8").matchAll(
            /^ {4}workflows: \[([^\]]*)\]/gm
          ),
        ].flatMap((m) =>
          m[1].split(",").map((s) => s.trim().replace(/"/g, ""))
        ),
      }));
    expect(listeners.flatMap((l) => l.names)).toContain("CI");
    expect(
      listeners.filter((l) => l.names.includes("Draft tests")).map((l) => l.f)
    ).toEqual(["draft-tests-post.yml"]);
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
    // A plain draft push (synchronize) does not run the early tripwires; it
    // does while the run-tests label is on (the author opted into per-push runs).
    expect(JOBS.find((j) => j.id === "early-tripwires")?.if).toContain(
      `(github.event.action != 'synchronize' || contains(github.event.pull_request.labels.*.name, '${RUN_TESTS_LABEL}'))`
    );
  });

  it("read-only, no PR comment, and only the secrets ci.yml's setup passes", () => {
    expect(WF).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    for (const j of JOBS)
      expect(j.block, j.id).not.toMatch(/^ {4}permissions:/m);
    expect(WF).not.toMatch(/: write\b/);
    expect(WF).not.toMatch(/gh (pr|issue) comment|\/comments\b|createComment/);
    const secrets = [...WF.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
    // No pod secret: every job here runs the PR branch's code (section 5).
    expect([...new Set(secrets)].sort()).toEqual([
      "CROSS_REPO_TOKEN",
      "SYNAP_READER_APP_KEY",
    ]);
    // The gate reads the merge queue; the jobs that run the PR's tests get none.
    for (const j of JOBS) expect(j.block, j.id).not.toContain("github.token");
  });

  it("the early job's last step keeps the verdict file as an artifact, and holds no secret", () => {
    const early = JOBS.find((j) => j.id === "early-tripwires")?.block ?? "";
    const steps = early.split(/\n(?= {6}- name: )/);
    const keep = steps[steps.length - 1];
    expect(keep).toContain("if: ${{ !cancelled() }}");
    expect(keep).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40} /);
    expect(keep).toContain("name: early-tripwires-verdict");
    expect(keep).toContain("path: ${{ runner.temp }}/early/post.json");
    expect(keep).not.toContain("secrets.");
    expect(early).toContain('--post-out="$RUNNER_TEMP/early/post.json"');
    expect(early).not.toContain("pod-observation.mjs");
  });

  it("the early job fails on a red or crashed verdict", () => {
    const early = JOBS.find((j) => j.id === "early-tripwires")?.block ?? "";
    expect(early).toContain(
      'node scripts/test-ratchet.mjs --select="$RUNNER_TEMP/early/selection.json"'
    );
    // The ratchet step only records the exit code; the report step judges it.
    expect(early).toMatch(
      /echo "exit=\$\{PIPESTATUS\[0\]\}" >> "\$GITHUB_OUTPUT"\n\s+exit 0\n/
    );
    expect(early).not.toContain("continue-on-error");
    expect(early).toContain(
      "BASE_SHA: ${{ github.event.pull_request.base.sha }}"
    );
    const dir = mkdtempSync(join(tmpdir(), "early-report-"));
    const report = (log: string, exit: string) => {
      writeFileSync(join(dir, "log"), log);
      return spawnSync(
        process.execPath,
        [
          join(REPO, "scripts/ci/draft-tests.mjs"),
          "report",
          `--log=${join(dir, "log")}`,
          `--exit=${exit}`,
        ],
        { env: { ...process.env, GITHUB_STEP_SUMMARY: "" } }
      ).status;
    };
    expect(report("ok", "0")).toBe(0);
    expect(report(`${RED_MARKER}\n  [new-failure]\n`, "1")).toBe(1);
    expect(report("boom", "1")).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });
});

// The `on:` block of a workflow: from `on:` to the next top-level key.
const onBlock = (text: string) => {
  const from = text.search(/^on:/m);
  if (from === -1) return "";
  const rest = text.slice(from + 3);
  const end = rest.search(/^[A-Za-z_-]+:/m);
  return `on:${end === -1 ? rest : rest.slice(0, end)}`;
};
// Triggered by `pull_request` (not `pull_request_target`), in any YAML form.
const onPullRequest = (text: string) =>
  /(^ {2}pull_request:|^on:\s*pull_request\s*$|^on:\s*\[[^\]]*\bpull_request\b(?!_target))/m.test(
    onBlock(text).replace(/^\s*#.*$/gm, "")
  );

describe("5. no pod secret where PR code runs", () => {
  it("reads the trigger forms", () => {
    expect(onPullRequest("on:\n  pull_request:\n    types: [opened]\n")).toBe(
      true
    );
    expect(onPullRequest("on: pull_request\n")).toBe(true);
    expect(onPullRequest("on: [push, pull_request]\n")).toBe(true);
    expect(onPullRequest("on:\n  pull_request_target:\n")).toBe(false);
    expect(onPullRequest("on: [pull_request_target]\n")).toBe(false);
    expect(onPullRequest("on:\n  # pull_request:\n  push:\n")).toBe(false);
    expect(onPullRequest(WF)).toBe(true);
  });

  it("no workflow triggered by pull_request names SYNAP_OBS_KEY or SYNAP_POD_URL", () => {
    // A pull_request run executes the PR branch's workflow file, install
    // hooks, scripts and tests: any secret there is readable by whoever can
    // push a branch, and SYNAP_OBS_KEY posts any dev.* / ci.* fact at `keyed`
    // trust (6055d7dd9f; pod-observations.yml #2282). Post from a
    // workflow_run workflow that runs main's script.
    const prWorkflows = readdirSync(WORKFLOWS)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => ({ f, text: readFileSync(join(WORKFLOWS, f), "utf8") }))
      .filter((w) => onPullRequest(w.text));
    expect(prWorkflows.map((w) => w.f)).toContain("draft-tests.yml");
    for (const w of prWorkflows)
      expect(w.text, w.f).not.toMatch(/secrets\.SYNAP_(OBS_KEY|POD_URL)\b/);
  });

  it("no workflow uses pull_request_target: GitHub refuses it on this repository", () => {
    // depends-on.yml's header: every such run ended in startup_failure from
    // 2 Dec; pod-observations.yml's PR events did too (200 of 200, #2282).
    // A PR event goes through a no-secret pull_request workflow whose
    // finished run a workflow_run workflow reads (pr-events.yml).
    const files = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));
    expect(files).toContain("pr-events.yml");
    for (const f of files) {
      const on = onBlock(readFileSync(join(WORKFLOWS, f), "utf8")).replace(
        /^\s*#.*$/gm,
        ""
      );
      expect(on, f).not.toMatch(/\bpull_request_target\b/);
    }
  });

  it("pr-events.yml: on pull_request, so no secret, no checkout, no code", () => {
    const pe = read(".github/workflows/pr-events.yml");
    expect(onPullRequest(pe)).toBe(true);
    const code = pe.replace(/^\s*#.*$/gm, "");
    expect(code).toMatch(/^permissions: \{\}$/m);
    expect(code).not.toMatch(/secrets\.|github\.token|uses:/);
  });

  it("draft-tests-post.yml: workflow_run of Draft tests only, the default branch's script only", () => {
    expect(onBlock(POST)).toMatch(
      /^on:\n {2}workflow_run:\n {4}workflows: \["Draft tests"\]\n {4}types: \[completed\]\n/
    );
    expect(onBlock(POST)).not.toMatch(/^ {2}(?!workflow_run:)[a-z_]+:/m);
    expect(POST).toMatch(
      /^permissions:\n {2}contents: read\n(?:\s*#.*\n)*\s*pull-requests: read\n(?:\s*#.*\n)*\s*actions: read\n\n/m
    );
    expect(POST).not.toMatch(/: write\b/);
    const code = POST.replace(/^\s*#.*$/gm, "");
    // The only checkout: main's copy of the script, no credentials kept.
    expect(code.match(/uses: actions\/checkout@/g)).toHaveLength(1);
    expect(code).toContain(
      "ref: ${{ github.event.repository.default_branch }}\n"
    );
    expect(code).toContain("sparse-checkout: scripts/pod-observation.mjs\n");
    expect(code).toContain("persist-credentials: false");
    // Never the PR's code: no head sha/ref, no PR ref, no install, no build.
    // The head branch only names the concurrency group.
    expect(code.match(/^\s+ref: /gm)).toHaveLength(1);
    expect(code).not.toMatch(/head_sha|head\.(sha|ref)\b|refs\/pull\//);
    expect(code.match(/head_branch/g)).toHaveLength(1);
    expect(code).toContain(
      "group: draft-tests-post-${{ github.event.workflow_run.head_branch }}\n"
    );
    expect(code).not.toMatch(/\b(pnpm|npm|npx|yarn)\b|monorepo-setup/);
    // GitHub's facts gate the job: a pull_request run from this repository.
    expect(code).toContain("github.event.workflow_run.event == 'pull_request'");
    expect(code).toContain(
      "github.event.workflow_run.head_repository.full_name == github.repository"
    );
    expect(code).toContain("vars.SYNAP_EARLY_TRIPWIRE_POST != 'off'");
  });

  it("draft-tests-post.yml: the pod secrets reach only the post step, after the verdict is downloaded as data", () => {
    const steps = POST.slice(POST.indexOf("    steps:\n")).split(
      /\n(?= {6}- (?:name|uses): )/
    );
    const download = steps.findIndex((st) =>
      st.includes("uses: actions/download-artifact@")
    );
    const post = steps.findIndex((st) =>
      st.includes("node scripts/pod-observation.mjs early")
    );
    expect(download).toBeGreaterThan(0);
    expect(post).toBe(steps.length - 1);
    expect(steps[download]).toContain("name: early-tripwires-verdict");
    expect(steps[download]).toContain(
      "run-id: ${{ github.event.workflow_run.id }}"
    );
    expect(steps[download]).toContain(
      "path: ${{ runner.temp }}/early-untrusted"
    );
    expect(steps[post]).toContain(
      'node scripts/pod-observation.mjs early --input="$RUNNER_TEMP/early-untrusted/post.json"'
    );
    expect(steps[post]).toContain(
      "SYNAP_OBS_KEY: ${{ secrets.SYNAP_OBS_KEY }}"
    );
    expect(POST.match(/secrets\.SYNAP_(POD_URL|OBS_KEY)/g)).toHaveLength(2);
    // No untrusted event value is ever expanded into a `run:` line.
    for (const st of steps)
      expect(/^ {8}run: .*\$\{\{/m.test(st), st).toBe(false);
  });
});
