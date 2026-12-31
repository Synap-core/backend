/**
 * A MERGE-QUEUE ENTRY RUNS EVERY TEST A PUSH TO MAIN RUNS (founder, 2 Dec
 * 2026: option A of lane M2's options document 0478d70c; finding 5d17588f).
 * On 30 Nov #1466 and #1460, each green alone, broke main together on a
 * normal test file (145 red minutes): the queue re-ran only the tripwires and
 * took the rest of the Full suite from each PR's own SELECTED run against an
 * older main. Since this change a queue entry runs the whole Full suite on
 * the combined tree it will land.
 *
 * DERIVED, never hand-listed:
 *   1. the test STEPS: every step of ci.yml whose `run:` starts a test runner
 *      (TEST_RUNNER), with the conditions that gate it: its job's `if:`, its
 *      own `if:`, and the job `env:` value of each `env.X` it reads;
 *   2. the outputs those conditions read (`needs.changes.outputs.<name>`),
 *      valued from a decision through the SAME expressions ci-changes.mjs
 *      writes to GITHUB_OUTPUT (its `out` list, read from its source);
 *   3. the PUSH set: the test steps a push to main runs (its decision).
 * Then, for a corpus of queue entries (several change shapes, the PR's own
 * suites passed or not, every reuse shape), each step of the push set must
 * run too, and the Full suite must be the FULL tier: every test file.
 *
 * The exceptions are named here and nowhere else, each with why it is sound:
 *   image   the Docker image and deploy tests, when no IMAGE_INPUTS path
 *           changed (the deploy tests read only image inputs: the derived
 *           guard in ci-changes.tripwire.test.ts);
 *   e2e     API e2e, taken from the PR's own run when that run's Full suite
 *           and API e2e both passed (the approved option A keeps it);
 *   docs    a docs-only entry (its whole diff from the base): no test reads
 *           a docs-only path (the derived guard in ci-changes.tripwire.test.ts);
 *   podadmin an entry whose whole diff is under apps/pod-admin/ (decision D3 of
 *           the UI loop, 2026-12-21): the PR's SELECTED tier (every tripwire
 *           included), no API e2e, the Release gate in full. A push to main
 *           never takes the Full suite from it (queue-verdict.mjs).
 *   reuse   the same tree as an all-green PR run of the FULL tier (or no
 *           suite: docs only), which already ran every test file on it.
 * An exception no push-set step needs is stale, and fails.
 *
 * The gate reader takes `&&` of atoms; every atom it neither reads nor knows
 * (KNOWN_ATOMS) fails `unread()`, so a new gate (`github.ref == …`,
 * `fromJSON(…)`, a folded `>-` block) must be classified, never read as true.
 * NOT COVERED: a runner started under another name than TEST_RUNNER (a
 * wrapper script, a composite `uses:`); a remap in the `changes` job's
 * `outputs:` block (the guard values each output from ci-changes.mjs's own
 * expression, never from that block); what a planned full tier does not
 * collect that main's full mode does (compiled dist tests, the per-package
 * floors: header of ci-changes.mjs).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import { TEST_FILE, loadGraph, selectTier, suiteDirs } from "./affected.mjs";
import {
  QUEUE_MAX_SHARDS,
  REUSABLE_SCOPES,
  decide,
  isDocsOnly,
  isImageInput,
  isPodAdminPath,
  queueFull,
  shardMatrix,
  withPlan,
  // @ts-expect-error — plain ESM script, no declarations
} from "../ci-changes.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { loadShardPlan, ownerDir } from "../test-ratchet-shards.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { isTripwire } from "../tripwire-discovery.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const CI = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
const CHANGES = readFileSync(join(REPO, "scripts/ci-changes.mjs"), "utf8");

/** A step that starts a test runner. */
const TEST_RUNNER =
  /\bnode scripts\/test-ratchet\.mjs\b|\bvitest run\b|scripts\/ci\/deploy-tests\.sh/;

// ── 1. the test steps of ci.yml and what gates them ──────────────────────────
type Step = { job: string; name: string; conditions: string[] };
const jobs = CI.slice(CI.indexOf("\njobs:\n"))
  .split(/\n(?= {2}[A-Za-z0-9_-]+:\s*\n)/)
  .slice(1)
  .map((block) => ({
    id: /^ {2}([A-Za-z0-9_-]+):/m.exec(block)?.[1] ?? "",
    if: /^ {4}if: (.+)$/m.exec(block)?.[1] ?? "",
    env: Object.fromEntries(
      [
        ...(/^ {4}env:\n((?: {6}.*\n)+)/m.exec(block)?.[1] ?? "").matchAll(
          /^ {6}([A-Z_]+): (.+)$/gm
        ),
      ].map((m) => [m[1], m[2]])
    ),
    steps: (block.split(/^ {4}steps:\n/m)[1] ?? "").split(/^ {6}- /m).slice(1),
  }));

const testSteps: Step[] = jobs.flatMap((j) =>
  j.steps
    .filter((s) => {
      // The `run:` value (one line, or a block indented deeper), comments out.
      const run = /^ {8}run: (.*(?:\n(?: {10,}.*|[ \t]*$))*)/m
        .exec(s)?.[1]
        .replace(/^\s*#.*$/gm, "");
      return !!run && TEST_RUNNER.test(run);
    })
    .map((s) => {
      const stepIf = /^ {8}if: (.+)$/m.exec(s)?.[1] ?? "";
      const envReads = [...stepIf.matchAll(/\benv\.([A-Z_]+)\b/g)].map(
        (m) => j.env[m[1]] ?? `MISSING env.${m[1]}`
      );
      return {
        job: j.id,
        name: (/^name: (.+)$/m.exec(s)?.[1] ?? "").trim(),
        conditions: [j.if, stepIf, ...envReads].filter(Boolean),
      };
    })
);

// The fail-safe disjunct (`changes` crashed: run everything) only widens.
const FAIL_SAFE = /needs\.changes\.result\s*!=\s*'success'\s*\|\|\s*/g;
const OUTPUT_ATOM = /needs\.changes\.outputs\.(\w+)\s*(==|!=)\s*'([^']*)'/g;
const EVENT_ATOM = /github\.event_name\s*(==|!=)\s*'(\w+)'/g;
type Atom = { output: string; op: "==" | "!="; value: string };
const outputAtoms = (c: string): Atom[] =>
  [...c.replace(FAIL_SAFE, "").matchAll(OUTPUT_ATOM)].map((m) => ({
    output: m[1],
    op: m[2] as Atom["op"],
    value: m[3],
  }));
const eventAtoms = (c: string) =>
  [...c.matchAll(EVENT_ATOM)].map((m) => ({ op: m[1], value: m[2] }));

/**
 * The atoms a test step's gate may hold besides the two the guard reads
 * (OUTPUT_ATOM, EVENT_ATOM). Each one is read and cannot turn a test step off
 * for a queue entry alone: the job's own status functions, the preflight hold
 * (a red preflight fails the required checks, never skips them), an `env.X`
 * whose value the scan reads in its place, and the infra re-run's trigger.
 * Anything else left in a gate (a `github.ref` test, `fromJSON(...)`, a
 * folded `>-` block, an output read another way) fails `unread()`: classify
 * it here, with why, or teach the guard to read it.
 */
const KNOWN_ATOMS = [
  /!cancelled\(\)/g,
  /\balways\(\)/g,
  /\bsuccess\(\)/g,
  /needs\.preflight\.outputs\.hold\s*!=\s*'true'/g,
  /\benv\.[A-Z_]+\s*==\s*'true'/g,
  /needs\.full-suite-infra\.result\s*==\s*'success'/g,
  /needs\.full-suite-infra\.outputs\.rerun\s*!=\s*'(\[\])?'/g,
];
/** What a gate holds that the guard neither reads nor knows ("" = all read). */
const unread = (c: string) =>
  [FAIL_SAFE, OUTPUT_ATOM, EVENT_ATOM, ...KNOWN_ATOMS]
    .reduce((rest, re) => rest.replace(re, " "), c)
    .replace(/\$\{\{|\}\}|&&|[()]/g, " ")
    .trim();

const runsOnEvent = (s: Step, event: string) =>
  s.conditions
    .flatMap(eventAtoms)
    .every((a) => (a.op === "==" ? a.value === event : a.value !== event));

// ── 2. the outputs a decision writes (ci-changes.mjs `out`, its source) ─────
const outBlock = /const out = \[\n([\s\S]*?)\n {2}\];/.exec(CHANGES)?.[1] ?? "";
const OUTPUTS: Record<string, (d: unknown) => string> = Object.fromEntries(
  [...outBlock.matchAll(/^ {4}`(\w+)=\$\{(.+)\}`,$/gm)].map((m) => [
    m[1],
    // The expression ci-changes.mjs itself writes to GITHUB_OUTPUT.
    (d: unknown) =>
      String(
        new Function("d", "shardMatrix", `return (${m[2]});`)(d, shardMatrix)
      ),
  ])
);
// The one output `changes` writes beside the decision: a DRAFT's run waits for
// the merge queue (queue-first.mjs). Only a pull_request run can set it (the
// first test below), so for a push and a queue entry it is always empty.
OUTPUTS.held = () => "";
const HELD_ONLY_ON_A_DRAFT =
  "if: ${{ github.event_name == 'pull_request' && steps.decide.outputs.hold == 'draft' }}";
const holds = (a: Atom, d: unknown) => {
  const v = OUTPUTS[a.output]?.(d);
  return a.op === "==" ? v === a.value : v !== a.value;
};
const failing = (s: Step, d: unknown) =>
  s.conditions.flatMap(outputAtoms).filter((a) => !holds(a, d));

// ── the decision, exactly as CI makes it (tierOfCheckout's composition) ─────
const graph = loadGraph(REPO, isTripwire);
const SUITES: string[] = suiteDirs(REPO);
const everyTest = (graph.imports.files as string[]).filter((f) =>
  TEST_FILE.test(f)
);
const countByDir: Record<string, number> = {};
for (const f of everyTest)
  countByDir[ownerDir(f)] = (countByDir[ownerDir(f)] ?? 0) + 1;
const allSuiteTests = everyTest.filter(
  (f) => isTripwire(f) || SUITES.includes(ownerDir(f))
);
const shardPlan = loadShardPlan();
const tier = (files: string[], { queue = false } = {}) => {
  const t = selectTier(files, graph);
  return withPlan(queue ? queueFull(t) : t, {
    everyTest,
    suiteDirs: SUITES,
    plan: shardPlan,
    countByDir,
    ...(queue ? { maxShards: QUEUE_MAX_SHARDS } : {}),
  });
};
const none = () => [];
const T = "a".repeat(40);
const U = "b".repeat(40);

// ── 3. the push set ──────────────────────────────────────────────────────────
const push = decide({
  event: "push",
  headRef: "main",
  draft: false,
  files: ["packages/api/src/x.ts"],
  siblingTests: none,
  tier,
});
const pushSet = testSteps.filter(
  (s) => runsOnEvent(s, "push") && failing(s, push).length === 0
);

// The corpus: change shapes x the PR's own suites x every reuse shape.
const SHAPES: (string[] | null)[] = [
  ["packages/types/src/x.ts"],
  ["packages/api/src/routers/x.ts"],
  ["apps/pod-admin/app/x.tsx"],
  ["apps/pod-admin/app/x.tsx", "packages/types/src/x.ts"],
  ["apps/pod-admin/app/x.tsx", "docs/guides/queue-fixture.md"],
  ["packages/api/src/routers/x.test.ts"],
  ["scripts/ci/merge-bot.mjs"],
  ["packages/database/migrations/0400_x.sql"],
  ["deploy/Dockerfile"],
  ["pnpm-lock.yaml"],
  ["packages/types/src/x.ts", "docs/guides/queue-fixture.md"],
  ["docs/guides/queue-fixture.md"],
  [],
  null,
];
const REUSES = [
  null,
  {
    runId: 1,
    testedCommit: "c",
    testedScope: "full",
    testedTree: T,
    queueTree: U,
  },
  {
    runId: 1,
    testedCommit: "c",
    testedScope: "selected",
    testedTree: T,
    queueTree: T,
  },
  {
    runId: 1,
    testedCommit: "c",
    testedScope: undefined,
    testedTree: T,
    queueTree: T,
  },
];
const corpus = SHAPES.flatMap((files) =>
  [true, false].flatMap((suitesPassed) =>
    REUSES.map((reuse) => ({
      files,
      suitesPassed,
      reuse,
      d: decide({
        event: "merge_group",
        headRef: "",
        draft: false,
        files,
        siblingTests: none,
        tier,
        queue: { pr: 1466, headSha: "f00", suitesPassed, reuse },
      }),
    }))
  )
);

/** Why a push-set output may be off for this queue entry, or null. */
const EXCEPTIONS: Record<string, (e: (typeof corpus)[number]) => boolean> = {
  image: (e) => !!e.files && !e.files.some(isImageInput),
  e2e: (e) => e.suitesPassed === true,
};

describe("the merge queue runs every test step a push to main runs", () => {
  it("the scan finds the test steps and their gates", () => {
    // Self-checks: the runner pattern still sees each runner, the output
    // reader still reads ci-changes.mjs's list.
    for (const run of [
      "node scripts/test-ratchet.mjs --shard=1/4",
      "npx vitest run $rel",
      "bash scripts/ci/deploy-tests.sh",
    ])
      expect(TEST_RUNNER.test(run), run).toBe(true);
    expect(
      TEST_RUNNER.test("node scripts/test-ratchet-infra.mjs classify")
    ).toBe(false);
    for (const o of [
      "gate",
      "image",
      "suites",
      "scope",
      "e2e",
      "negctl",
      "reuse",
    ])
      expect(Object.keys(OUTPUTS), o).toContain(o);
    expect(OUTPUTS.suites(push)).toBe("true");
    // `held` needs the queue-first step, which only a draft's run reaches.
    const ask = CI.split(/^ {6}- /m).find((x) =>
      /\n {8}id: queue-first\n/.test(x)
    );
    expect(ask).toContain(HELD_ONLY_ON_A_DRAFT);
    // ... and the gate reader still sees what it must, in any spacing, and
    // refuses what it cannot read.
    expect(eventAtoms("github.event_name!='merge_group'")).toEqual([
      { op: "!=", value: "merge_group" },
    ]);
    expect(outputAtoms("needs.changes.outputs.e2e!='false'")).toHaveLength(1);
    for (const gate of [
      "${{ github.ref == 'refs/heads/main' && needs.changes.outputs.suites == 'true' }}",
      "${{ !fromJSON(needs.changes.outputs.reuse) }}",
      "${{ needs.changes.outputs['e2e'] != 'false' }}",
      ">-",
    ])
      expect(unread(gate), gate).not.toBe("");
    expect(
      unread(
        "${{ !cancelled() && needs.preflight.outputs.hold != 'true' && (needs.changes.result != 'success' || needs.changes.outputs.suites == 'true') }}"
      )
    ).toBe("");
    const names = testSteps.map((s) => `${s.job} › ${s.name}`);
    // The shards, the infra re-run, the judge, API e2e, the deploy tests.
    for (const job of [
      "full-suite-shard",
      "full-suite-shard-rerun",
      "full-suite",
      "api-e2e",
      "gate-deploy",
    ])
      expect(
        names.some((n) => n.startsWith(`${job} ›`)),
        job
      ).toBe(true);
    for (const s of testSteps) {
      expect(s.conditions.join(" "), s.name).not.toContain("MISSING env.");
      // Every atom of every gate is read or known: `&&` of atoms only (plus
      // the fail-safe disjunct), nothing the reader would treat as true.
      for (const c of s.conditions)
        expect(unread(c), `${s.job} › ${s.name}: ${c}`).toBe("");
    }
    // Every output a gate reads is one ci-changes.mjs writes (or `held`).
    for (const a of testSteps.flatMap((s) => s.conditions.flatMap(outputAtoms)))
      expect(Object.keys(OUTPUTS), a.output).toContain(a.output);
  });

  it("a push to main runs the Full suite, API e2e and the deploy tests", () => {
    const jobsRun = new Set(pushSet.map((s) => s.job));
    for (const job of [
      "full-suite-shard",
      "full-suite",
      "api-e2e",
      "gate-deploy",
    ])
      expect(jobsRun.has(job), job).toBe(true);
    expect(push.scope).toBe("full");
  });

  it("no test step a push runs is turned off for a queue entry by its event", () => {
    for (const s of pushSet)
      expect(runsOnEvent(s, "merge_group"), `${s.job} › ${s.name}`).toBe(true);
  });

  it.each(
    corpus.map((e) => [
      JSON.stringify([
        e.files,
        e.suitesPassed,
        e.reuse?.testedScope ?? null,
        e.reuse?.queueTree === T,
      ]),
      e,
    ])
  )(
    "queue entry %s: every push-set test step runs, the Full suite whole",
    (_label, e) => {
      const docsOnly =
        !!e.files && e.files.length > 0 && e.files.every(isDocsOnly);
      const reused =
        e.reuse?.testedTree === e.reuse?.queueTree &&
        REUSABLE_SCOPES.includes(e.reuse?.testedScope);
      expect(e.d.reuse === true, "reuse only on a FULL-tier run").toBe(reused);
      if (docsOnly) {
        // The docs exception, and only it: no suite, the Release gate runs.
        expect([e.d.gate, e.d.suites, e.d.scope]).toEqual([
          true,
          false,
          "none",
        ]);
        return;
      }
      if (reused) return;
      if (e.files && e.files.length > 0 && e.files.every(isPodAdminPath)) {
        // The pod-admin exception, and only it: the selected tier with every
        // tripwire, no API e2e; the Release gate still runs.
        expect([e.d.gate, e.d.suites, e.d.scope, e.d.e2e], e.d.reason).toEqual([
          true,
          true,
          "selected",
          false,
        ]);
        expect(e.d.reason).toContain("queue entry narrowed");
        expect(e.d.selection.tests).toEqual(
          expect.arrayContaining(everyTest.filter(isTripwire))
        );
        return;
      }
      for (const s of pushSet)
        for (const a of failing(s, e.d))
          expect(
            EXCEPTIONS[a.output]?.(e) ?? false,
            `${s.job} › ${s.name}: ${a.output} ${a.op} '${a.value}' is false for this entry (${e.d.reason})`
          ).toBe(true);
      // The Full suite runs EVERY test file, never a selection.
      expect(e.d.scope, e.d.reason).toBe("full");
      if (e.d.selection) {
        expect(e.d.selection.full, e.d.reason).toBe(true);
        expect(e.d.selection.tests).toEqual(
          expect.arrayContaining(allSuiteTests)
        );
        expect(e.d.selection.shards).toBeLessThanOrEqual(QUEUE_MAX_SHARDS);
      } else expect(shardMatrix(e.d)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    }
  );

  it("each exception is one a push-set step needs (none stale)", () => {
    const read = new Set(
      pushSet
        .flatMap((s) => s.conditions.flatMap(outputAtoms))
        .map((a) => a.output)
    );
    for (const k of Object.keys(EXCEPTIONS)) expect(read.has(k), k).toBe(true);
  });

  it("the corpus reaches every exception and the docs-only and reuse passes", () => {
    const used = new Set<string>();
    for (const e of corpus)
      for (const s of pushSet)
        for (const a of failing(s, e.d)) used.add(a.output);
    expect([...used].sort()).toEqual(
      expect.arrayContaining(Object.keys(EXCEPTIONS).sort())
    );
    expect(corpus.some((e) => e.d.reuse === true)).toBe(false);
    const fullReuse = decide({
      event: "merge_group",
      headRef: "",
      draft: false,
      files: ["packages/types/src/x.ts"],
      siblingTests: none,
      tier,
      queue: {
        pr: 1466,
        headSha: "f00",
        suitesPassed: true,
        reuse: {
          runId: 1,
          testedCommit: "c",
          testedScope: "full",
          testedTree: T,
          queueTree: T,
        },
      },
    });
    expect(fullReuse.reuse).toBe(true);
  });
});
