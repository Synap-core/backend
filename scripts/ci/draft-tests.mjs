#!/usr/bin/env node
/**
 * draft-tests.mjs — the two answers .github/workflows/draft-tests.yml gives a
 * DRAFT pull request of this repository, before it is marked ready. Neither
 * is a required check, and neither touches ci.yml: a draft's CI run still
 * holds "Full suite" and "API e2e" red ("suites not run: draft",
 * ci-changes.mjs decide()), so nothing here can make a draft mergeable.
 *
 * ── EARLY TRIPWIRES ──────────────────────────────────────────────────────────
 * 16 of 30 ratchet-red PR runs sampled on 2026-12-16/17 were red ONLY on
 * tripwire files, found after the PR was marked ready (pod plan "catch
 * backend test-ratchet reds while the PR is still a draft"). This job runs
 * EVERY tripwire (tripwire-discovery.mjs, the scripts/ci ones included) and
 * every other test file that reads a changed file by path (guardTests()
 * below) through the Full suite's own judge: `test-ratchet.mjs --select` with
 * the same known-red baseline (scripts/test-ratchet-baseline.txt), the same
 * flake retry and the same per-package vitest configs, in ONE shard.
 * The job FAILS unless the verdict is green (until 2026-12-31 it was shadow
 * and always green, so a real red read as a pass). It is not a required
 * check and posts no PR comment. A RED verdict is also sent to the pod: the
 * job keeps the --post-out file as an artifact, and
 * .github/workflows/draft-tests-post.yml (workflow_run: the default branch's
 * pod-observation.mjs `early`, the only place the pod key lives) posts it to
 * the PR author's session (the PR body's `Pod session:` line, read from
 * GitHub's API). Green and crashed post nothing.
 *
 * ── TARGETED TESTS (label `run-tests`, sticky) ───────────────────────────────
 * The test files ci-changes.mjs targetedTests() selects (the changed test
 * files and the tests beside each changed source file: the SAME list a
 * negctl branch runs in ci.yml's "Targeted tests"), against a real migrated
 * Postgres. A file the diff deleted is not run (vitest would find nothing).
 *
 * Usage (draft-tests.yml):
 *   node scripts/ci/draft-tests.mjs tripwires --out=FILE
 *       env BASE_SHA, HEAD_SHA: writes the selection
 *       (test-ratchet-shards.mjs planSelection, version 1) of every tripwire
 *       and every guard of the changed files, in one shard; exits 1 when the
 *       changed files cannot be read
 *   node scripts/ci/draft-tests.mjs report --log=FILE --exit=N [--post-out=FILE]
 *       the ratchet run's job summary and annotations; exits 1 unless the
 *       verdict is green.
 *       --post-out: the verdict and failing files with a fix hint, as JSON,
 *       for `node scripts/pod-observation.mjs early --input=FILE`
 *       (draft-tests-post.yml; untrusted there: this file runs PR code)
 *   node scripts/ci/draft-tests.mjs targeted
 *       env BASE_SHA, HEAD_SHA: `files` (space-separated) and `count` to
 *       GITHUB_OUTPUT; exits 1 when the changed files cannot be read
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { suiteDirs } from "./affected.mjs";
import { failingFiles } from "./culprit-finder.mjs";
import { changedFiles, siblingTests, targetedTests } from "../ci-changes.mjs";
import { planSelection } from "../test-ratchet-shards.mjs";
import { discoverTripwires, isTripwire } from "../tripwire-discovery.mjs";
import { TEST_FILE, buildGraph, isTestCode } from "./import-graph.mjs";

/** The label that turns the targeted tests on for a draft (sticky: every push while it is on). */
export const RUN_TESTS_LABEL = "run-tests";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * The test files that READ a changed file by path: a guard need not be named
 * a tripwire. Derived from import-graph.mjs's read edges (`reads`,
 * `readDirs`, `missingReads` for a deleted file), the test file's own or
 * those of a test helper it imports, however deep. An import is not a read:
 * behaviour tests of a changed module are the targeted and Full suite runs'.
 * NOT MAPPED, so not selected: a path computed at run time from values that
 * are not literals or an anchor (import-graph.mjs "WHAT IT CANNOT SEE"), a
 * read done by a production module the test calls, and a sibling repository.
 * `changed`: repo-relative paths; `graph`: buildGraph(). Pure; sorted.
 */
export function guardTests(changed, graph) {
  const deleted = changed.filter((c) => !graph.fileSet.has(c));
  // "" is the repo root, walked by a test: every change is under it.
  const under = (dir) =>
    changed.some((c) => dir === "" || c.startsWith(`${dir}/`));
  const reads = (f) =>
    changed.some((c) => graph.reads.get(f)?.has(c)) ||
    [...(graph.readDirs.get(f) ?? [])].some(under) ||
    [...(graph.missingReads.get(f) ?? [])].some((m) =>
      deleted.some((c) => c === m || c.startsWith(`${m}/`))
    );
  const readsThroughHelpers = (test) => {
    const seen = new Set([test]);
    // A Set visits what is added while it is iterated.
    for (const f of seen) {
      if (reads(f)) return true;
      for (const d of graph.imports.get(f) ?? [])
        if (isTestCode(d) && !TEST_FILE.test(d)) seen.add(d);
    }
    return false;
  };
  return graph.files
    .filter((f) => TEST_FILE.test(f) && readsThroughHelpers(f))
    .sort();
}

/**
 * The selection of every tripwire and guard, planned in ONE shard: one run per owning
 * package, under its own vitest config, as the PR tier plans them.
 * `tripwires`: the repo-relative tripwire files; `guards`: guardTests();
 * `suiteDirs`: the packages with a `vitest run` test script. A guard outside
 * them that is no tripwire is `dropped`: the Full suite never runs it either.
 * No cost plan: with one shard it decides nothing. Pure.
 */
export function tripwireSelection({ tripwires, guards = [], suiteDirs }) {
  return planSelection({
    tests: [...tripwires, ...guards],
    suiteDirs,
    isTripwire,
    maxShards: 1,
  });
}

/** The line test-ratchet.mjs prints before its problems ("✗ TEST RATCHET — N problem(s)"). */
export const RED_MARKER = "✗ TEST RATCHET";

// GitHub workflow command escaping (the message, then a property value).
const escData = (s) =>
  String(s)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
const escProp = (s) => escData(s).replaceAll(":", "%3A").replaceAll(",", "%2C");

/**
 * The verdict of one `test-ratchet.mjs --select` run from its log and exit
 * code: { verdict: "green" | "red" | "crashed", kinds, files: [{ file,
 * kind, reason }], summary (markdown), annotations (workflow commands) }.
 * The files come from culprit-finder.mjs failingFiles, the one parser of the
 * ratchet's log. Pure.
 */
export function earlyReport({ log, exit }) {
  // The judge's problem list: what it prints after its red marker (a test's
  // own output above it never counts).
  const all = String(log ?? "");
  const at = all.lastIndexOf(RED_MARKER);
  const text = at === -1 ? "" : all.slice(at);
  const kinds = [
    ...new Set([...text.matchAll(/^\s*\[([a-z-]+)\]\s*$/gm)].map((m) => m[1])),
  ];
  const reasons = new Map(
    [...text.matchAll(/^ {6}(\S+)\n {8}↳ (.*)$/gm)].map((m) => [m[1], m[2]])
  );
  const files = failingFiles(text)
    .filter((f) => ["test", "fixed", "stale"].includes(f.kind))
    .map((f) => ({ ...f, reason: reasons.get(f.file) ?? "" }));
  // No exit code (the step never ran) is never green.
  const code = /^\d+$/.test(String(exit ?? "")) ? Number(exit) : null;
  const verdict = code === 0 ? "green" : kinds.length ? "red" : "crashed";
  const what = {
    test: "fails and is not in scripts/test-ratchet-baseline.txt",
    fixed: "is in the baseline and now passes: remove its line",
    stale: "is in the baseline and no longer exists: remove its line",
  };
  const annotations = files.map(
    (f) =>
      `::error file=${escProp(f.file)},title=${escProp("Early tripwire (draft)")}::${escData(
        `${f.file} ${what[f.kind]}. The Full suite will be red on it once this PR is marked ready.${f.reason ? ` ${f.reason}` : ""}`
      )}`
  );
  const head = {
    green:
      "Every selected test passes against the Full suite's baseline. (The Full suite runs more than the tripwires once the PR is ready.)",
    red: `The Full suite's judge is red on the early selection: ${kinds.map((k) => `\`${k}\``).join(", ")}. Fix these before marking the PR ready.`,
    crashed:
      "The ratchet did not reach a verdict (it crashed or was cut off): read the step log. Nothing is known about the tripwires.",
  }[verdict];
  const summary = [
    `### Early tripwires (draft): ${verdict}`,
    "",
    head,
    "",
    ...(files.length
      ? [
          "| file | problem |",
          "|---|---|",
          ...files.map(
            (f) =>
              `| \`${f.file}\` | ${what[f.kind]}${f.reason ? `: ${f.reason.replaceAll("|", "\\|")}` : ""} |`
          ),
          "",
        ]
      : []),
    "Every tripwire (`scripts/tripwire-discovery.mjs`) and every test that reads a changed file by path, one shard, judged by `scripts/test-ratchet.mjs --select` against `scripts/test-ratchet-baseline.txt` (the Full suite's judge and baseline, with its flake retry).",
    "This job fails unless the verdict is green. It posts no PR comment and is not a required check (`scripts/ci/draft-tests.mjs`).",
    "",
  ].join("\n");
  return { verdict, kinds, files, summary, annotations };
}

/**
 * A one-line "how to fix it" per known red, matched on the file and its
 * reason (first match wins). The pod posts it to the PR author's session
 * (pod-observation.mjs `early`), so the author fixes the red while the PR is
 * still a draft. Pure data.
 */
export const EARLY_HINTS = [
  {
    match: /pglite-ddl-ratchet/i,
    hint: "derive the DDL from the schema helper, do not hand-write tables",
  },
  {
    match: /baseline[^\n]*\bsql\b|\bsql\b[^\n]*baseline/i,
    hint: "guard the baseline SQL edit with to_regclass",
  },
];

/** The "Fix:" hint for one failing file (its kind decides the baseline ones), or "". Pure. */
export function earlyHint({ file, kind, reason }) {
  if (kind === "fixed" || kind === "stale")
    return "remove its line from scripts/test-ratchet-baseline.txt";
  const text = `${file} ${reason ?? ""}`;
  return EARLY_HINTS.find((h) => h.match.test(text))?.hint ?? "";
}

/**
 * What the `early` post step reads (`report --post-out=FILE`): the verdict
 * and the failing files with their hint. Pure.
 */
export function earlyPostPayload(report) {
  return {
    verdict: report.verdict,
    files: report.files.map((f) => ({
      file: f.file,
      kind: f.kind,
      reason: f.reason,
      hint: earlyHint(f),
    })),
  };
}

const flag = (args, name) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "tripwires") {
    const out = resolve(
      flag(args, "out") ?? "coverage/early-tripwires/selection.json"
    );
    const tripwires = discoverTripwires(ROOT).map((f) => relative(ROOT, f));
    const changed = changedFiles(
      process.env.BASE_SHA,
      process.env.HEAD_SHA,
      ROOT
    );
    if (!changed) {
      console.log(
        "::error::the changed files could not be read (git diff BASE_SHA...HEAD_SHA): nothing is selected, never a guess"
      );
      process.exit(1);
    }
    const guards = guardTests(changed, buildGraph(ROOT)).filter(
      (f) => !isTripwire(f)
    );
    const sel = tripwireSelection({
      tripwires,
      guards,
      suiteDirs: suiteDirs(ROOT),
    });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(sel, null, 1)}\n`);
    console.log(
      `early tripwires: ${sel.tests.length} test file(s) (${tripwires.length} tripwire(s), ${guards.length} guard(s) that read a changed file) in ${sel.runs.length} run(s) (${sel.runs.map((r) => `${r.dir} ${r.files.length}`).join(", ")}), ${sel.shards} shard -> ${relative(process.cwd(), out)}`
    );
    for (const g of guards) console.log(`  guard: ${g}`);
    for (const d of sel.dropped)
      console.log(`  not run (its package has no suite, as on main): ${d}`);
  } else if (cmd === "report") {
    const logPath = flag(args, "log");
    let log = "";
    try {
      log = logPath ? readFileSync(logPath, "utf8") : "";
    } catch {
      log = "";
    }
    const r = earlyReport({ log, exit: flag(args, "exit") ?? "" });
    for (const a of r.annotations) console.log(a);
    if (r.verdict !== "green")
      console.log(
        `::error title=Early tripwires (draft)::${escData(`verdict ${r.verdict}${r.kinds.length ? ` (${r.kinds.join(", ")})` : ""}: see the job summary.`)}`
      );
    console.log(`early tripwires: ${r.verdict}`);
    const postOut = flag(args, "post-out");
    if (postOut) {
      mkdirSync(dirname(resolve(postOut)), { recursive: true });
      writeFileSync(
        resolve(postOut),
        `${JSON.stringify(earlyPostPayload(r), null, 1)}\n`
      );
    }
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, r.summary);
    // A crashed run is red too: nothing is known about the tripwires.
    if (r.verdict !== "green") process.exitCode = 1;
  } else if (cmd === "targeted") {
    const files = changedFiles(process.env.BASE_SHA, process.env.HEAD_SHA);
    if (!files) {
      console.log(
        "::error::the changed files could not be read (git diff BASE_SHA...HEAD_SHA): nothing is selected, never a guess"
      );
      process.exit(1);
    }
    const selected = targetedTests(files, siblingTests);
    const gone = selected.filter((f) => !existsSync(f));
    const tests = selected.filter((f) => existsSync(f));
    console.log(
      `targeted tests: ${files.length} changed file(s) -> ${tests.length} test file(s)${gone.length ? ` (${gone.length} deleted by this PR, not run: ${gone.join(", ")})` : ""}`
    );
    for (const t of tests) console.log(`  ${t}`);
    const out = [`files=${tests.join(" ")}`, `count=${tests.length}`];
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `${out.join("\n")}\n`);
  } else {
    console.error(
      "usage: draft-tests.mjs tripwires --out=FILE | report --log=FILE --exit=N [--post-out=FILE] | targeted"
    );
    process.exit(2);
  }
}
