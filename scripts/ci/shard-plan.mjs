#!/usr/bin/env node
/**
 * shard-plan.mjs — balance the Full suite's shards by measured time and write
 * scripts/ci/shard-plan.json (read by scripts/test-ratchet-shards.mjs).
 *
 * ── WHERE THE TIMES COME FROM ────────────────────────────────────────────────
 * The shards' own vitest JSON reports (the `ratchet-shard-*` artifacts, kept
 * 7 days) of the last few merge-queue runs whose 8 or more shard jobs all
 * succeeded: a full suite. (Since a push to main takes the queue's verdict,
 * queue-verdict.mjs, main pushes upload none.) Both report kinds are read: the
 * committed plan's (`packages_api_shard<k>`, a whole package's `<dir with _>`)
 * and a cost-sized plan's (`select_<dir with _>_shard<k>`); a package's wall in
 * a run is the sum over that run's reports of it:
 *   - another package (packages/database, packages/jobs …) runs whole in one
 *     vitest process: its cost is that report's wall clock, from the report's
 *     `startTime` to its last file's `endTime`;
 *   - a packages/api test file: vitest's per-file `startTime`/`endTime` cover
 *     its tests only, not its import and setup, which dominate here (a shard's
 *     per-file sum is ~40 % of its wall). So the file's cost is rebuilt from
 *     the worker timeline: W = the most files ever running at once, and each
 *     file, in start order, follows the worker that freed up last before it
 *     started; its cost is its end minus that worker's previous end (setup and
 *     import included). Measured on run 40768837227: the rebuilt costs sum to
 *     88-93 % of each shard's wall (the rest is vitest start-up and the tail).
 * Each cost is the MEDIAN over the runs read; a file seen in no run gets the
 * median file cost.
 *
 * ── HOW IT SPLITS ────────────────────────────────────────────────────────────
 * Longest processing time first (LPT): items sorted by cost, longest first,
 * ties by name; each goes to the shard with the least load so far, ties to the
 * lowest shard. Items: every packages/api file (cost / W: W workers share the
 * shard's api run) and every other package (its wall). That counts the other
 * packages as if they ran after packages/api; they actually run beside it
 * (TEST_RATCHET_CONCURRENCY=2) on the same 4 vCPUs. Measured 2026-10-28 (old
 * split, shard 1 = a quarter of packages/api + every other package): the model
 * said ~2,020 s, the step took a median 1,531 s; shards 2-4 (api only) took
 * 670-830 s for ~600 s modelled. So the additive model is a ceiling, and its
 * error is largest for the shard holding packages/database (840 s alone): the
 * plan's real balance is read from the CI run, not from `predictedSeconds`.
 * `predictedSeconds` is a shard job's wall: the modelled load plus
 * SHARD_SETUP_SECONDS (a constant per shard, so it moves no assignment).
 * Deterministic: same reports, same plan.
 * The repo-root tripwires stay in shard 1 (1 s).
 * The queue's plan (--shards=12) also splits SPLIT_DIRS file by file (`split`
 * in the plan), priced like packages/api files.
 *
 * ── REFRESH ──────────────────────────────────────────────────────────────────
 * Weekly, with check-scores.json, one plan per full-mode shard count
 * (test-ratchet-shards.mjs COMMITTED_SHARDS, MAIN_SHARDS):
 *   node scripts/ci/shard-plan.mjs              → shard-plan.json (4 shards)
 *   node scripts/ci/shard-plan.mjs --shards=8   → shard-plan-8.json (main)
 *   node scripts/ci/shard-plan.mjs --shards=12  → shard-plan-12.json (queue)
 * The plan also prices a PR's selection (test-ratchet-shards.mjs fileCost,
 * planSelection): a packages/api file by its own cost, another package's file
 * by its package's wall over its test-file count.
 * A file added since is placed by a hash of its path until then.
 *
 * Usage:
 *   node scripts/ci/shard-plan.mjs [--runs=3] [--shards=4] [--repo=Synap-core/backend]
 *   node scripts/ci/shard-plan.mjs --reports=DIR [...]   DIR holds ratchet-shard-*
 *                                                        folders of one or more runs
 *                                                        (DIR/<run>/ratchet-shard-k/)
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMITTED_SHARDS,
  SPLIT_DIRS,
  shardPlanPath,
} from "../test-ratchet-shards.mjs";
import { QUEUE_MAX_SHARDS } from "../ci-changes.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const API_DIR = "packages/api";

/**
 * What every shard job spends outside its Test step, in seconds: checkout,
 * the dependency install and turbo build (the "Monorepo layout +
 * dependencies" step alone is a median 197 s, the build ~148 s of it),
 * containers, the test-database migrate, the report upload. Measured
 * 2026-12-19 as job wall minus the Test step, median of 52 shard jobs of 8
 * main push runs (4-shard runs 50152756670, 50172621914, 50177966962 and
 * 8-shard runs 50281027382, 50290546956, 50294726739, 50364340596,
 * 50439093455): 261 s (min 104, a warm cache; max 731). A shard's wall is
 * this plus its modelled test time, so `predictedSeconds` adds it: without it
 * the plan promised ~375 s shards that took 1.7-2.8x as long.
 */
export const SHARD_SETUP_SECONDS = 261;

export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Most files running at once in one report (the worker count, as observed). */
export function observedWorkers(testResults) {
  const ev = [];
  for (const t of testResults) {
    if (!t.startTime || !t.endTime) continue;
    ev.push([t.startTime, 1], [t.endTime, -1]);
  }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let max = 0;
  for (const [, d] of ev) max = Math.max(max, (cur += d));
  return Math.max(1, max);
}

/**
 * Per-file cost in seconds, setup and import included, rebuilt from the worker
 * timeline of one vitest report (see the header). Map absolute path → seconds.
 */
export function fileCosts(report) {
  const files = (report.testResults ?? [])
    .filter((t) => t.startTime && t.endTime)
    .sort((a, b) => a.startTime - b.startTime || (a.name < b.name ? -1 : 1));
  const W = observedWorkers(files);
  const free = Array(W).fill(report.startTime ?? files[0]?.startTime ?? 0);
  const out = new Map();
  for (const t of files) {
    let best = -1;
    for (let i = 0; i < W; i++)
      if (free[i] <= t.startTime && (best < 0 || free[i] > free[best]))
        best = i;
    if (best < 0) best = free.indexOf(Math.min(...free));
    const from = Math.min(free[best], t.startTime);
    out.set(t.name, (t.endTime - from) / 1000);
    free[best] = t.endTime;
  }
  return { costs: out, workers: W };
}

/** Wall clock of one whole-package report, in seconds (0 for an empty one). */
export function reportWall(report) {
  const ends = (report.testResults ?? []).map((t) => t.endTime).filter(Boolean);
  if (!ends.length || !report.startTime) return 0;
  return (Math.max(...ends) - report.startTime) / 1000;
}

/** LPT: items [{key, cost}] into n shards. Returns { assign: Map key → k, loads }. */
export function lpt(items, n) {
  const loads = Array(n).fill(0);
  const assign = new Map();
  const sorted = [...items].sort(
    (a, b) => b.cost - a.cost || (a.key < b.key ? -1 : 1)
  );
  for (const it of sorted) {
    let k = 0;
    for (let i = 1; i < n; i++) if (loads[i] < loads[k]) k = i;
    loads[k] += it.cost;
    assign.set(it.key, k + 1);
  }
  return { assign, loads };
}

/** The report files of one run's artifacts: Map reportBase → parsed JSON. */
function readRunReports(runDir) {
  const out = new Map();
  for (const shardDir of readdirSync(runDir).filter((d) =>
    d.startsWith("ratchet-shard-")
  )) {
    for (const f of readdirSync(join(runDir, shardDir))) {
      if (
        !f.endsWith(".json") ||
        f.endsWith(".list.json") ||
        f === "api-files.json"
      )
        continue;
      try {
        out.set(
          f.replace(/\.json$/, ""),
          JSON.parse(readFileSync(join(runDir, shardDir, f), "utf8"))
        );
      } catch {
        // a torn report is not a measurement
      }
    }
  }
  return out;
}

/**
 * The plan from the reports of several runs. `runs` is [{ id, reports: Map }].
 * Report ids follow test-ratchet.mjs: `packages_api_shard<k>`, `<dir with _>`,
 * and a cost-sized plan's `select_<dir with _>_shard<k>`. `splitDirs`: the
 * packages priced and placed file by file beside packages/api.
 */
export function buildPlan(
  runs,
  { shards, packageDirs, apiRoot, splitDirs = [] }
) {
  const repoRoot = resolve(apiRoot, "..", "..");
  const byFile = [API_DIR, ...splitDirs];
  const fileSecs = new Map(byFile.map((d) => [d, new Map()])); // rel → [s]
  const workers = new Map(byFile.map((d) => [d, []]));
  const pkgWalls = new Map(); // dir → [seconds per run]
  for (const run of runs) {
    const walls = new Map(); // dir → this run's seconds
    for (const [id, report] of run.reports) {
      if (id.endsWith("_retry")) continue;
      const base =
        /^select_(.+)_shard\d+$/.exec(id)?.[1] ?? id.replace(/_shard\d+$/, "");
      const dir = packageDirs.find(
        (d) => d.replace(/[^a-z0-9]+/gi, "_") === base
      );
      if (!dir) continue;
      if (!byFile.includes(dir)) {
        walls.set(dir, (walls.get(dir) ?? 0) + reportWall(report));
        continue;
      }
      const { costs, workers: w } = fileCosts(report);
      workers.get(dir).push(w);
      const files = fileSecs.get(dir);
      for (const [abs, s] of costs) {
        const rel = relative(join(repoRoot, dir), abs).replaceAll("\\", "/");
        // A CI path (/home/runner/work/backend/backend/packages/api/...) is
        // re-rooted by its "packages/api/" segment.
        const key = rel.startsWith("..") ? abs.split(`/${dir}/`).pop() : rel;
        if (!files.has(key)) files.set(key, []);
        files.get(key).push(s);
      }
    }
    for (const [dir, s] of walls) {
      if (!pkgWalls.has(dir)) pkgWalls.set(dir, []);
      pkgWalls.get(dir).push(s);
    }
  }
  const W = (dir) => (workers.get(dir).length ? median(workers.get(dir)) : 1);
  const items = [
    ...byFile.flatMap((dir) =>
      [...fileSecs.get(dir)].map(([f, xs]) => ({
        key: `${dir}:${f}`,
        dir,
        cost: median(xs) / W(dir),
      }))
    ),
    ...[...pkgWalls].map(([d, xs]) => ({ key: `pkg:${d}`, cost: median(xs) })),
  ];
  const { assign, loads } = lpt(items, shards);
  // Every shard runs a slice of every split package (test-ratchet-shards.mjs
  // runsForShard throws on a shard without one, and the judge expects one
  // report per shard). At 8 shards packages/database alone (~1,426 s) is
  // more than a shard's share, so LPT gives its shard nothing else: move the
  // cheapest file of the shard with the most of them to it.
  for (const dir of byFile)
    for (let k = 1; k <= shards; k++) {
      const of = (s) =>
        items.filter((it) => it.dir === dir && assign.get(it.key) === s);
      if (of(k).length) continue;
      let donor = 1;
      for (let s = 2; s <= shards; s++)
        if (of(s).length > of(donor).length) donor = s;
      const moved = of(donor).sort(
        (a, b) => a.cost - b.cost || (a.key < b.key ? -1 : 1)
      )[0];
      if (!moved) break;
      assign.set(moved.key, k);
      loads[donor - 1] -= moved.cost;
      loads[k - 1] += moved.cost;
    }
  const placed = (dir) =>
    Object.fromEntries(
      [...fileSecs.get(dir)]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([f, xs]) => [
          f,
          [assign.get(`${dir}:${f}`), Number(median(xs).toFixed(2))],
        ])
    );
  const packages = {};
  const packageSeconds = {};
  for (const [d, xs] of [...pkgWalls].sort(([a], [b]) => (a < b ? -1 : 1))) {
    packages[d] = assign.get(`pkg:${d}`);
    packageSeconds[d] = Number(median(xs).toFixed(1));
  }
  const split = Object.fromEntries(
    splitDirs.filter((d) => fileSecs.get(d).size).map((d) => [d, placed(d)])
  );
  return {
    shards,
    apiWorkers: W(API_DIR),
    setupSeconds: SHARD_SETUP_SECONDS,
    predictedSeconds: loads.map((l) => Math.round(l + SHARD_SETUP_SECONDS)),
    packages,
    packageSeconds,
    api: placed(API_DIR),
    ...(Object.keys(split).length ? { split } : {}),
  };
}

function workspaceDirs() {
  const yaml = readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8");
  const globs = [...yaml.matchAll(/^\s+-\s+"?([^"\n]+?)\/\*"?\s*$/gm)].map(
    (m) => m[1]
  );
  const dirs = [];
  for (const g of globs) {
    const base = join(REPO_ROOT, g);
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base, { withFileTypes: true }))
      if (d.isDirectory() && existsSync(join(base, d.name, "package.json")))
        dirs.push(`${g}/${d.name}`);
  }
  return dirs.sort();
}

function gh(argv) {
  return execFileSync("gh", argv, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * The latest successful merge-queue runs that ran a full suite: 8 or more
 * shard jobs, all green (an entry narrowed to pod admin runs fewer). Only the
 * queue: since lane L8 a PR runs a selection, and a push to main takes the
 * queue's verdict, so it uploads no report.
 */
function recentShardRuns(repo, want) {
  const runs = JSON.parse(
    gh([
      "api",
      `repos/${repo}/actions/workflows/ci.yml/runs?event=merge_group&status=success&per_page=50`,
    ])
  ).workflow_runs;
  const out = [];
  for (const r of runs) {
    if (out.length >= want) break;
    const jobs = JSON.parse(
      gh(["api", `repos/${repo}/actions/runs/${r.id}/jobs?per_page=100`])
    ).jobs;
    const shardJobs = jobs.filter((j) =>
      /^Full suite \(shard \d+\/\d+\)$/.test(j.name)
    );
    if (
      shardJobs.length >= 8 &&
      shardJobs.every((j) => j.conclusion === "success")
    )
      out.push(r.id);
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (n, d) =>
    argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
  const shards = Number(flag("shards", String(COMMITTED_SHARDS)));
  const repo = flag("repo", "Synap-core/backend");
  let root = flag("reports");
  let runIds;
  if (!root) {
    runIds = recentShardRuns(repo, Number(flag("runs", "3")));
    if (!runIds.length)
      throw new Error("no recent run with all shard jobs green");
    root = mkdtempSync(join(tmpdir(), "shard-plan-"));
    for (const id of runIds) {
      console.error(`shard-plan: downloading the shard reports of run ${id}`);
      gh([
        "run",
        "download",
        String(id),
        "-R",
        repo,
        "-p",
        "ratchet-shard-*",
        "-D",
        join(root, String(id)),
      ]);
    }
  } else {
    runIds = readdirSync(root).filter(
      (d) => existsSync(join(root, d)) && !d.startsWith("ratchet-shard-")
    );
    if (!runIds.length) runIds = ["."];
  }
  const runs = runIds.map((id) => ({
    id,
    reports: readRunReports(join(root, String(id))),
  }));
  const plan = buildPlan(runs, {
    shards,
    packageDirs: workspaceDirs(),
    apiRoot: join(REPO_ROOT, API_DIR),
    splitDirs: shards === QUEUE_MAX_SHARDS ? SPLIT_DIRS : [],
  });
  const doc = {
    generatedAt: new Date().toISOString(),
    generatedBy: `node scripts/ci/shard-plan.mjs${shards === COMMITTED_SHARDS ? "" : ` --shards=${shards}`}`,
    refresh: "weekly, with scripts/ci/check-scores.json",
    fromRuns: runIds.map(String),
    model:
      "LPT over packages/api files (rebuilt worker-timeline cost / workers) and whole packages (report wall); see the script header",
    ...plan,
  };
  // One line per value: a refresh diffs as one changed line per moved file.
  const block = (v, pad) =>
    `{\n${Object.entries(v)
      .map(([f, x]) => `${pad}  ${JSON.stringify(f)}: ${JSON.stringify(x)}`)
      .join(",\n")}\n${pad}}`;
  const lines = Object.entries(doc).map(([k, v]) => {
    if (k === "split")
      return `  "split": {\n${Object.entries(v)
        .map(
          ([d, files]) => `    ${JSON.stringify(d)}: ${block(files, "    ")}`
        )
        .join(",\n")}\n  }`;
    return v && typeof v === "object" && !Array.isArray(v)
      ? `  ${JSON.stringify(k)}: ${block(v, "  ")}`
      : `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`;
  });
  writeFileSync(shardPlanPath(shards), `{\n${lines.join(",\n")}\n}\n`);
  console.log(
    `shard-plan: ${Object.keys(plan.api).length} ${API_DIR} files, ${Object.keys(plan.packages).length} packages, ${shards} shards; predicted seconds per shard: ${plan.predictedSeconds.join(" / ")}`
  );
  for (const [dir, files] of Object.entries(plan.split ?? {}))
    console.log(
      `  split ${dir}: ${Array.from({ length: shards }, (_, i) => Object.values(files).filter(([s]) => s === i + 1).length).join(" / ")} files per shard`
    );
  for (let k = 1; k <= shards; k++)
    console.log(
      `  shard ${k}: ${Object.values(plan.api).filter(([s]) => s === k).length} api files + ${
        Object.entries(plan.packages)
          .filter(([, s]) => s === k)
          .map(([d]) => d)
          .join(", ") || "no other package"
      }`
    );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
