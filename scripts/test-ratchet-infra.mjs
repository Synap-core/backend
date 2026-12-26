#!/usr/bin/env node
/**
 * test-ratchet-infra.mjs — re-run a Full suite shard ONCE, in a fresh job, when
 * its red is the runner's (INFRA-SUSPECT), not the code's.
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * 28 Nov 2026, main run 46167404618 (head 212fc51f): shard 2's runner had a
 * sick Postgres service. Its "Migrate the test database" step took 858 s (job
 * 141048002074) where the other three shards took 2-3 s. In that shard five
 * files timed out (vitest `Error: STACK_TRACE_ERROR` = a test timeout, `Hook
 * timed out in 30000ms`); four passed on the in-job retry
 * (test-ratchet-retry.mjs), one (relations.create-idempotent) failed twice in
 * the SAME sick job, so the judge called it a new test failure. Main stayed
 * red 6.5 h, the merge bot held every PR, and "Re-run failed jobs" only re-ran
 * the judge on the same shard artifacts (pod knowledge d2324d1d). Pod
 * knowledge b4054dd9, finding 24b3d58a. The in-job retry cannot heal a sick
 * runner: only a fresh job (a fresh runner, a fresh Postgres) can.
 *
 * ── THE EVIDENCE IT READS (no API, no token) ─────────────────────────────────
 *   - each shard's `shard-<k>.setup.json` ({ shard, migrateSeconds }), which
 *     the shard's migrate step writes into its ratchet artifact;
 *   - each shard's vitest JSON reports (and `#retry` reports), per artifact
 *     directory `ratchet-shard-<k>/`, as the shard uploaded them.
 *
 * ── THE RULE ─────────────────────────────────────────────────────────────────
 * A shard is INFRA-SUSPECT when ALL hold:
 *   1. SLOW SETUP: its migrate step took at least MIGRATE_SLOW_FLOOR_SECONDS
 *      and at least MIGRATE_SLOW_FACTOR times the median of the OTHER shards'
 *      (no other shard measured: the floor alone). Measured 29 Nov 2026 over
 *      the 100 latest finished CI runs (62 with shard jobs, 304 shard jobs):
 *      min 1 s, median 3 s, p99 4 s, the largest healthy 5 s, and the one sick
 *      runner 858 s. 60 s is 12x the largest healthy value and 14x under the
 *      sick one; 10x the median keeps a run whose every shard is slow (a
 *      GitHub-wide slowdown, no single sick runner) out.
 *   2. RED: it holds at least one FINAL new failure (failed or collected zero
 *      tests, not in the baseline, and not passed on the in-job retry: the
 *      judge's own rule).
 *   3. EVERY final new failure has the TIMEOUT SHAPE (infraShape): vitest
 *      marked the file failed and nothing in it is an assertion failure —
 *        - every failed test's error is a vitest timeout (runner 4.x builds a
 *          timeout's stack from a placeholder `new Error("STACK_TRACE_ERROR")`,
 *          makeTimeoutError(), so its first line is `Error: STACK_TRACE_ERROR`;
 *          or the text says `Test/Hook timed out in Nms`), and
 *        - the file's own message is a hook timeout, or empty with tests
 *          skipped: a describe-level hook failed (vitest's JSON reporter keeps
 *          only file.result.errors[0], so a suite hook's error is not in it).
 *      Its retry result, when there is one, must have the shape too: a retry
 *      that fails on a real assertion is code.
 * A shard whose setup file or report directory is missing is never suspect:
 * evidence that cannot be read never re-runs and never greens anything; the
 * judge then judges what the shard reported, as before (a red stays red).
 *
 * ── WHAT HAPPENS (.github/workflows/ci.yml) ─────────────────────────────────
 *   classify  job "Full suite: infra check", after the shards: writes
 *             `rerun=[k,…]` (the matrix of the re-run job) and says why in its
 *             summary.
 *   (re-run)  job "Full suite (shard k/N, re-run)": the shard's own steps on
 *             a fresh runner, uploads `ratchet-rerun-shard-<k>`.
 *   assemble  the judge ("Full suite") builds its reports directory: every
 *             shard's own reports, except a re-run shard's, which come ONLY
 *             from its re-run artifact (missing → the judge reads no report
 *             for that shard → `no-report`, red). The judge then applies the
 *             ratchet unchanged: a failure on the re-run is a real red, on the
 *             first occurrence after the one re-run.
 * One re-run per shard per run, never a loop: the re-run job has no re-run.
 *
 * ── WHAT IT DOES NOT SEE ─────────────────────────────────────────────────────
 * A runner that turns sick AFTER its migrate step (the migrate is the only
 * setup timing it reads), and a shard job that died before uploading.
 *
 * Self-contained (node built-ins only): the judge and the infra check run it
 * without an install.
 */

import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** A migrate step at least this long (s) is slow (header, THE RULE 1). */
export const MIGRATE_SLOW_FLOOR_SECONDS = 60;
/** …and at least this many times the median of the other shards'. */
export const MIGRATE_SLOW_FACTOR = 10;

/** The setup timing a shard writes beside its reports. */
export const setupFile = (k) => `shard-${k}.setup.json`;
/** The artifact directories (download-artifact without merge-multiple). */
export const SHARD_ARTIFACT_RE = /^ratchet-shard-(\d+)$/;
export const RERUN_ARTIFACT_RE = /^ratchet-rerun-shard-(\d+)$/;

/** A retry report's file name (test-ratchet.mjs reportFile of `<id>#retry`). */
const isRetryFile = (f) => f.endsWith("_retry.json");

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const firstLine = (s) =>
  String(s ?? "")
    .replace(ANSI, "")
    .split("\n")[0];

/** A vitest timeout error (header, THE RULE 3). */
export const TIMEOUT_RE =
  /^(Error: )?STACK_TRACE_ERROR\b|\b(Test|Hook) timed out in \d+ms\b/;
export const isTimeout = (message) => TIMEOUT_RE.test(firstLine(message));

/**
 * The timeout shape of one vitest testResults entry: failed, and nothing in
 * it is an assertion failure (header, THE RULE 3). Pure.
 */
export function infraShape(result) {
  if (!result || result.status !== "failed") return false;
  const tests = result.assertionResults ?? [];
  const failed = tests.filter((t) => t.status === "failed");
  const message = firstLine(result.message);
  if (message !== "" && !isTimeout(message)) return false;
  if (
    failed.some(
      (t) =>
        (t.failureMessages ?? []).length === 0 ||
        !t.failureMessages.every(isTimeout)
    )
  )
    return false;
  if (failed.length > 0) return true;
  // No failed test: a hook timed out at file level, or a describe-level hook
  // failed (its tests skipped). A failed file with no test and no message is
  // nothing we can read: not infra.
  return message !== "" || tests.length > 0;
}

/** The ratchet's per-file verdict: ok = passed with at least one test. */
const fileOk = (r) =>
  r.status !== "failed" && (r.assertionResults ?? []).length > 0;

/** "file | owner | cause | note" lines → Set of files. */
export function baselineSet(text) {
  return new Set(
    String(text ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => l.split("|")[0].trim())
      .filter(Boolean)
  );
}

/** A report path as the ratchet names it: relative to the checkout root. */
const relPath = (name, root) => {
  const r = relative(root, name).replaceAll("\\", "/");
  return r.startsWith("..") ? String(name) : r;
};

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Is shard `k` slow against `migrate` (Map k → seconds, unknown shards
 * absent)? Returns { slow, seconds, median } (median of the other shards, or
 * null when none was measured).
 */
export function slowSetup(k, migrate) {
  const seconds = migrate.get(k);
  const others = [...migrate].filter(([j]) => j !== k).map(([, s]) => s);
  const med = median(others);
  const slow =
    typeof seconds === "number" &&
    seconds >= MIGRATE_SLOW_FLOOR_SECONDS &&
    (med == null || seconds >= MIGRATE_SLOW_FACTOR * Math.max(med, 1));
  return { slow, seconds: seconds ?? null, median: med };
}

/**
 * One shard's final new failures, each with its shape. `reports` are the
 * shard's report files [{ file, json }]; `retries` its retry reports.
 * Returns [{ file, infra, reason }].
 */
export function finalNewFailures({ reports, retries, baseline, root }) {
  const retried = new Map();
  for (const { json } of retries)
    for (const r of json.testResults ?? [])
      retried.set(relPath(r.name, root), r);
  const out = [];
  const seen = new Set();
  for (const { json } of reports)
    for (const r of json.testResults ?? []) {
      const file = relPath(r.name, root);
      if (seen.has(file) || fileOk(r) || baseline.has(file)) continue;
      const second = retried.get(file);
      if (second && fileOk(second)) continue; // flaky: the judge does not count it
      seen.add(file);
      const infra = infraShape(r) && (!second || infraShape(second));
      out.push({
        file,
        infra,
        reason: firstLine(
          r.message ||
            (r.assertionResults ?? []).find((t) => t.status === "failed")
              ?.failureMessages?.[0] ||
            ((r.assertionResults ?? []).length
              ? "failed (a describe-level hook: its error is not in the JSON report)"
              : "collected zero tests")
        ).slice(0, 160),
      });
    }
  return out;
}

/** Read a shard artifact directory: { migrateSeconds|null, reports, retries }. */
export function readShardDir(dir, k) {
  let migrateSeconds = null;
  try {
    const s = JSON.parse(readFileSync(join(dir, setupFile(k)), "utf8"));
    if (Number.isFinite(s?.migrateSeconds) && s.shard === k)
      migrateSeconds = s.migrateSeconds;
  } catch {
    // no setup timing: this shard cannot be judged slow (header)
  }
  const reports = [];
  const retries = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".json")) continue;
    let json;
    try {
      json = JSON.parse(readFileSync(join(dir, f), "utf8"));
    } catch {
      continue; // a torn file is a no-report for the judge, not evidence here
    }
    if (!Array.isArray(json?.testResults)) continue;
    (isRetryFile(f) ? retries : reports).push({ file: f, json });
  }
  return { migrateSeconds, reports, retries };
}

/** The shard artifact dirs under `root`: Map k → dir, for `re`. */
export function artifactDirs(root, re = SHARD_ARTIFACT_RE) {
  const out = new Map();
  if (!existsSync(root)) return out;
  for (const d of readdirSync(root, { withFileTypes: true })) {
    const m = d.isDirectory() && re.exec(d.name);
    if (m) out.set(Number(m[1]), join(root, d.name));
  }
  return out;
}

/**
 * download-artifact puts a LONE matching artifact's files straight into its
 * `path`, with no folder (v8.0.2 src/download-artifact.ts: `artifacts.length
 * === 1`): a one-shard selection's run. Such a root is that one first-run
 * artifact; its shard is the one its setup file names (null when none does).
 * Null when `root` holds artifact folders or no file.
 */
export function loneArtifact(root) {
  if (!existsSync(root)) return null;
  const entries = readdirSync(root, { withFileTypes: true });
  if (
    entries.some(
      (d) =>
        d.isDirectory() &&
        (SHARD_ARTIFACT_RE.test(d.name) || RERUN_ARTIFACT_RE.test(d.name))
    )
  )
    return null;
  const files = entries.filter((d) => d.isFile()).map((d) => d.name);
  if (files.length === 0) return null;
  const ks = files
    .map((f) => /^shard-(\d+)\.setup\.json$/.exec(f)?.[1])
    .filter(Boolean)
    .map(Number);
  return { dir: root, k: ks.length === 1 ? ks[0] : null };
}

/** The first-run artifacts under `root` read as shards: Map k → readShardDir. */
export function readShards(root) {
  const dirs = artifactDirs(root, SHARD_ARTIFACT_RE);
  if (dirs.size === 0) {
    const lone = loneArtifact(root);
    if (lone?.k != null) dirs.set(lone.k, lone.dir);
  }
  return new Map([...dirs].map(([k, dir]) => [k, readShardDir(dir, k)]));
}

/**
 * Classify every shard. `shards`: Map k → { migrateSeconds, reports, retries }.
 * Returns { rerun: [k…], shards: [{ k, slow, seconds, median, failures,
 * suspect, why }] }, sorted by k. Pure.
 */
export function classify({ shards, baseline, root = REPO_ROOT }) {
  const migrate = new Map(
    [...shards]
      .filter(([, s]) => typeof s.migrateSeconds === "number")
      .map(([k, s]) => [k, s.migrateSeconds])
  );
  const out = [];
  for (const [k, s] of [...shards].sort(([a], [b]) => a - b)) {
    const setup = slowSetup(k, migrate);
    const failures = finalNewFailures({ ...s, baseline, root });
    const code = failures.filter((f) => !f.infra);
    const suspect = setup.slow && failures.length > 0 && code.length === 0;
    out.push({
      k,
      ...setup,
      failures,
      suspect,
      why: !setup.slow
        ? null
        : failures.length === 0
          ? "no new failure"
          : code.length
            ? `${code.length} new failure(s) are not a timeout (code): ${code
                .slice(0, 3)
                .map((f) => `${f.file} (${f.reason})`)
                .join("; ")}`
            : `every new failure is a timeout or a hook failure: ${failures
                .map((f) => f.file)
                .join(", ")}`,
    });
  }
  return { rerun: out.filter((s) => s.suspect).map((s) => s.k), shards: out };
}

/**
 * CERTAIN RED (fail-fast design, 2026-12-19): may ONE shard, alone, know that
 * the judge ("Full suite") will fail? Yes when, after its in-job retry, it
 * holds a final new failure (finalNewFailures: not in the baseline, not
 * passed on the retry) that main's base does not also fail (`redAtBase`,
 * the selection's list, which the judge also excuses) and that is NOT the
 * timeout shape (infraShape). Such a shard is never infra-suspect (classify
 * re-runs a shard only when every failure has the timeout shape), so its own
 * reports reach the judge, which counts the file as `new-failure`: the
 * verdict is the judge's, only earlier. A timeout or hook failure keeps the
 * slow path (the infra re-run may rescue it); no report (a crash) or an
 * empty one is not certain. Same inputs as finalNewFailures; one shard.
 * Returns { certain, reasons: string[] }: the certain failures as
 * "file: first line", else why not. Pure.
 *
 * Consumers (to come): a shard step "Shard verdict (certain red only)" in
 * .github/workflows/ci.yml, merge_group only, behind QUEUE_FAIL_FAST.
 */
export function certainRed({
  reports,
  retries = [],
  baseline,
  redAtBase = new Set(),
  root = REPO_ROOT,
}) {
  if (!reports?.length) return { certain: false, reasons: ["no report"] };
  const failures = finalNewFailures({ reports, retries, baseline, root });
  const fresh = failures.filter((f) => !redAtBase.has(f.file));
  const code = fresh.filter((f) => !f.infra);
  if (code.length)
    return {
      certain: true,
      reasons: code.map((f) => `${f.file}: ${f.reason}`),
    };
  return {
    certain: false,
    reasons: [
      fresh.length
        ? `every new failure is a timeout or a hook failure: ${fresh.map((f) => f.file).join(", ")}`
        : failures.length
          ? `every new failure is red at base: ${failures.map((f) => f.file).join(", ")}`
          : "no new failure",
    ],
  };
}

const med = (s) =>
  s.median == null
    ? "no other shard measured"
    : `median of the other shards ${s.median} s`;

/** The lines a human reads (the infra check's and the judge's summary). */
export function infraLines(result) {
  const lines = [];
  for (const s of result.shards) {
    if (s.suspect)
      lines.push(
        `infra-suspect: shard ${s.k} migrate took ${s.seconds} s (${med(s)}); ${s.why}. Re-run once in a fresh job.`
      );
    else if (s.slow)
      lines.push(
        `shard ${s.k} migrate took ${s.seconds} s (${med(s)}), not re-run: ${s.why}.`
      );
  }
  return lines;
}

/**
 * Build the judge's reports directory `to` from the per-shard artifacts under
 * `from`: each shard's own files, except a shard in `rerun`, whose files come
 * only from `ratchet-rerun-shard-<k>/`. Returns { copied, missing: [k…] }:
 * a planned re-run with no artifact copies nothing for that shard (the judge
 * reads no report for it: red).
 */
export function assemble({ from, to, rerun }) {
  mkdirSync(to, { recursive: true });
  const firsts = artifactDirs(from, SHARD_ARTIFACT_RE);
  const reruns = artifactDirs(from, RERUN_ARTIFACT_RE);
  const missing = [];
  let copied = 0;
  const lone = firsts.size + reruns.size === 0 ? loneArtifact(from) : null;
  if (lone) {
    // One first-run artifact and no re-run artifact (loneArtifact): its files
    // as they are; every planned re-run is missing.
    for (const d of readdirSync(from, { withFileTypes: true }))
      if (d.isFile()) {
        copyFileSync(join(from, d.name), join(to, d.name));
        copied++;
      }
    return { copied, missing: [...rerun] };
  }
  const ks = [...new Set([...firsts.keys(), ...rerun])].sort((a, b) => a - b);
  for (const k of ks) {
    const dir = rerun.includes(k) ? reruns.get(k) : firsts.get(k);
    if (!dir) {
      if (rerun.includes(k)) missing.push(k);
      continue;
    }
    for (const f of readdirSync(dir)) {
      copyFileSync(join(dir, f), join(to, f));
      copied++;
    }
  }
  return { copied, missing };
}

/** `--rerun=` value: a JSON array of shard numbers; anything else throws. */
export function parseRerun(value) {
  const v = JSON.parse(value === undefined || value === "" ? "[]" : value);
  if (!Array.isArray(v) || !v.every((k) => Number.isInteger(k) && k >= 1))
    throw new Error(
      `--rerun must be a JSON array of shard numbers, got ${value}`
    );
  return v;
}

/**
 * `certain-red --report=<shard report dir> [--selection=<selection.json>]
 * [--shard=k]`: the shard step's verdict. Returns the exit code: 1 only when
 * certainRed says so (the file and reason are printed as errors), else 0. Any
 * error reading the reports or the selection is 0: the checker never fails a
 * shard itself (the judge still judges every report).
 */
export function certainRedCli(argv, env = process.env) {
  const flag = (name) =>
    argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  try {
    const dir = flag("report");
    if (!dir) throw new Error("--report=<shard report dir> is required");
    const baseline = baselineSet(
      readFileSync(
        join(REPO_ROOT, "scripts", "test-ratchet-baseline.txt"),
        "utf8"
      )
    );
    let redAtBase = new Set();
    const selection = flag("selection");
    if (selection && existsSync(selection))
      redAtBase = new Set(
        JSON.parse(readFileSync(selection, "utf8")).redAtBase ?? []
      );
    const { reports, retries } = readShardDir(dir, Number(flag("shard")) || 0);
    const r = certainRed({
      reports,
      retries,
      baseline,
      redAtBase,
      root: flag("root") ?? REPO_ROOT,
    });
    if (!r.certain) {
      console.log(`certain-red: no (${r.reasons.join("; ")})`);
      return 0;
    }
    for (const reason of r.reasons)
      console.log(`::error::certain red in this shard: ${reason}`);
    const lines = [
      "### Full suite: certain red (fail-fast)",
      "This shard holds a new failure the judge will also fail (not a timeout, not in the baseline, not red at base, not passed on the retry). The other shards were cancelled by fail-fast; the judge names this one.",
      ...r.reasons.map((x) => `- ${x}`),
    ];
    if (env.GITHUB_STEP_SUMMARY)
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join("\n\n")}\n`);
    return 1;
  } catch (e) {
    console.log(`certain-red: not checked (${e.message}); shard unchanged`);
    return 0;
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
export function main(argv = process.argv.slice(2), env = process.env) {
  if (argv[0] === "certain-red") {
    process.exitCode = certainRedCli(argv, env);
    return;
  }
  const flag = (name) =>
    argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const mode = argv[0];
  const from = flag("from");
  if (!from)
    throw new Error("--from=<dir of ratchet-shard-* artifacts> is required");
  const summary = (lines) => {
    if (env.GITHUB_STEP_SUMMARY && lines.length)
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join("\n\n")}\n`);
  };
  // --baseline=<file>: judge recorded artifacts against the list they ran
  // under (a fixture); CI passes none and reads the repository's own list.
  const readBaseline = () =>
    baselineSet(
      readFileSync(
        flag("baseline") ??
          join(REPO_ROOT, "scripts", "test-ratchet-baseline.txt"),
        "utf8"
      )
    );
  if (mode === "classify") {
    const baseline = readBaseline();
    const shards = readShards(from);
    const result = classify({
      shards,
      baseline,
      root: flag("root") ?? REPO_ROOT,
    });
    const lines = infraLines(result);
    for (const s of result.shards)
      console.log(
        `shard ${s.k}: migrate ${s.seconds ?? "unmeasured"} s, ${s.failures.length} new failure(s)${s.suspect ? ", INFRA-SUSPECT" : ""}`
      );
    for (const l of lines) console.log(l);
    summary(lines.length ? ["### Full suite: infra check", ...lines] : []);
    if (env.GITHUB_OUTPUT)
      appendFileSync(
        env.GITHUB_OUTPUT,
        `rerun=${JSON.stringify(result.rerun)}\n`
      );
    return result;
  }
  if (mode === "assemble") {
    const to = flag("to");
    if (!to) throw new Error("--to=<the judge's reports dir> is required");
    const rerun = parseRerun(flag("rerun"));
    // The evidence again, from the same first artifacts the infra check read
    // (same pure rule, same input): the judge's own summary names it, so a
    // person opening the red "Full suite" check reads INFRA before a test name.
    const evidence = infraLines(
      classify({
        shards: readShards(from),
        baseline: readBaseline(),
        root: flag("root") ?? REPO_ROOT,
      })
    );
    const r = assemble({ from, to, rerun });
    const lines = [
      ...evidence,
      ...rerun.map((k) =>
        r.missing.includes(k)
          ? `::error::shard ${k} was planned for a re-run (infra-suspect) but its re-run uploaded no reports: it is judged as no report (red)`
          : `shard ${k} was re-run once in a fresh job (infra-suspect, "Full suite: infra check"): it is judged on the re-run's reports only; a failure there is a real red.`
      ),
    ];
    for (const l of lines) console.log(l);
    summary(
      lines.length
        ? [
            "### Full suite: infra check",
            ...lines.map((l) => l.replace(/^::error::/, "**Red:** ")),
          ]
        : []
    );
    console.log(`test-ratchet-infra: ${r.copied} report file(s) assembled`);
    return r;
  }
  throw new Error(
    "usage: test-ratchet-infra.mjs classify|assemble --from=DIR …"
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (e) {
    console.log(`::error::test-ratchet-infra: ${e.message}`);
    process.exit(1);
  }
}
