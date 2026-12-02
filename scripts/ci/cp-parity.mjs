#!/usr/bin/env node
/**
 * cp-parity.mjs — the control-plane-api half of ci.yml's "Dependent repos
 * typecheck" (founder, 1 Dec 2026, option D of the options document "Backend
 * main reds: measured, five options and a recommendation", proposal 0478d70c).
 *
 * control-plane-api (private, no GitHub CI tests) has parity and drift tests
 * that READ this repo's files from `../synap-backend` (a schema, a migration,
 * a fixture, a byte-for-byte twin). A backend change to one of those files
 * merged with every backend check green and turned control-plane-api main red
 * unseen: 30 Nov, backend#1466 added two keys to the pod's ToolDefSchema and
 * `src/lib/pod-capability-definition.parity.test.ts` went red, fixed after the
 * fact in control-plane-api 05031cdc.
 *
 * So a pull request that changes a file those tests read runs them against
 * its own head, and fails on the failures THE CHANGE introduces:
 *
 *   derive    scan control-plane-api's test files (comments stripped) for the
 *             backend paths each one reads. The set is DERIVED from the
 *             control-plane-api checkout the job tests (its main, or the PR's
 *             `Companion: control-plane-api@<branch>`), never written down
 *             here, so a new reading test joins by existing.
 *   affected  the changed files of this PR against that set: which CP tests
 *             read a file the PR changed. None: a logged "Not affected", no
 *             install.
 *   run       point <root>/synap-backend at one backend tree (head or base)
 *             and run those CP test files with vitest's JSON reporter.
 *   verdict   head vs base: a test (file + full name) that fails at head
 *             (twice: a red head runs again, a failure that does not repeat
 *             is a flake) and did not fail at base is NEW and fails the
 *             check; a failure also at base is the CP's own red, reported,
 *             not blocking. A head run that exited non-zero with no failure
 *             to compare fails closed.
 *
 * Fail-safe: a test that names the backend in a way the scan cannot resolve
 * runs on every PR (`blind`); a non-test module that reads a changed path
 * fails the check (the scan does not follow imports).
 *
 * NOT IN SCOPE, on purpose: tests that read the backend through
 * `src/lib/backend-pin.ts` (mcp-pod-tools-drift, mcp-pod-tool-groups-drift)
 * read it at control-plane-api's OWN pinned backend commit, never at this
 * head, so no backend PR can turn them red; their mirror is regenerated when
 * control-plane-api rolls its pin (finding b9d87443). `derive` lists them as
 * `pinned` so the tripwire can tell "pinned" from "a read the scanner missed".
 * Tests that read synap-app (billing-state.parity, package-wire.parity) are
 * app-bases contracts, not this repo's.
 *
 * Pure parts are exported for scripts/ci/cp-parity.tripwire.test.ts.
 *
 * Usage:
 *   node scripts/ci/cp-parity.mjs derive   --cp DIR [--json]
 *   node scripts/ci/cp-parity.mjs affected --cp DIR --changed FILE
 *   node scripts/ci/cp-parity.mjs run      --root R --backend DIR --out FILE --tests "a b"
 *   node scripts/ci/cp-parity.mjs verdict  --root R --head FILE [--head2 FILE] --base FILE
 */
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../strip-comments.mjs";

/** The directory names of the layout (scripts/layout/layout.json). */
export const BACKEND_DIR = "synap-backend";
export const CP_DIR = "synap-control-plane-api";

/** The roots control-plane-api's vitest.config.ts `include` covers. */
export const CP_TEST_ROOTS = ["src", "templates"];
export const TEST_FILE = /\.(test|spec)\.(ts|mts|cts|js|mjs)$/;
const SOURCE_FILE = /\.(ts|mts|cts|js|mjs)$/;

/** A module specifier that is control-plane-api's pin reader. */
const PIN_IMPORT = /\bfrom\s*["'][^"']*\/backend-pin(?:\.[mc]?[jt]s)?["']/;

/** A path segment run as a test writes it: no space, no `${`, no quote. */
const PATH_TEXT = /^[\w.@+\-/]+$/;

/**
 * The string literals of a comment-stripped source: '…', "…" and `…` with no
 * `${` (a template with a hole is a label such as `synap-backend@${pin}`, not
 * a path). Offsets index the source.
 */
export function stringLiterals(code) {
  const out = [];
  const re = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;
  let m;
  while ((m = re.exec(code))) {
    if (m[1] === "`" && m[2].includes("${")) continue;
    out.push({ value: m[2], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** `a/./b/` → `a/b`; null when nothing is left or it climbs out (`..`). */
export function normalizePath(p) {
  const parts = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

/** The quoted segments right after `pos` (`, "a", "b"` of a join call). */
function followingSegments(code, pos) {
  const segs = [];
  const re = /\s*,\s*(["'])([^"'\n]*)\1/y;
  re.lastIndex = pos;
  let m;
  while ((m = re.exec(code))) segs.push(m[2]);
  return segs;
}

/**
 * The backend paths (from the backend root) one comment-stripped source reads,
 * and whether it reads through the pin reader. Recognised shapes, each seen in
 * control-plane-api:
 *   "../../../synap-backend/packages/x.ts"         a path after the dir name
 *   join(cwd, "..", "synap-backend", "packages", …)  segments after it
 *   const POD = join(cwd, "../synap-backend"); join(POD, "packages/x.ts")
 *   join(BACKEND_DIR, "packages/x.ts")  (BACKEND_DIR from the pin reader)
 * A literal naming the backend that none of these resolve is counted in
 * `roots`: the job runs such a test on every PR (`blind`), the tripwire fails
 * a file whose only reads are roots.
 */
export function backendReads(code) {
  const paths = new Set();
  let roots = 0;
  const lits = stringLiterals(code);
  for (const lit of lits) {
    const m = lit.value.match(/(?:^|\/)synap-backend(?:\/(.*))?$/);
    if (!m) continue;
    if (m[1] !== undefined && m[1] !== "") {
      // Prose ("a copy of synap-backend/x.ts, edit it there") is no read. A
      // glob ("…/migrations/*.sql"): the segments before the first one that
      // is not plain path text, else a root.
      if (/\s/.test(m[1])) continue;
      const segs = m[1].split("/");
      const plain = [];
      for (const seg of segs) {
        if (!PATH_TEXT.test(seg) || seg.length === 0) break;
        plain.push(seg);
      }
      const p = normalizePath(plain.join("/"));
      if (p) paths.add(p);
      else roots++;
      continue;
    }
    // The backend root alone: its path is in the segments after it, or in
    // the joins of the constant it is assigned to.
    const segs = followingSegments(code, lit.end);
    if (segs.length) {
      const p = normalizePath(segs.join("/"));
      if (p) {
        paths.add(p);
        continue;
      }
    }
    const before = code.slice(Math.max(0, lit.start - 400), lit.start);
    const decl = [...before.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=/g)].pop();
    let found = false;
    if (decl && !before.slice(decl.index).includes(";")) {
      const use = new RegExp(`\\b${decl[1]}\\b(?=\\s*,)`, "g");
      let u;
      while ((u = use.exec(code))) {
        const s = followingSegments(code, u.index + decl[1].length);
        const p = s.length ? normalizePath(s.join("/")) : null;
        if (p) {
          paths.add(p);
          found = true;
        }
      }
    }
    if (!found) roots++;
  }
  // The pin reader also exports the WORKING-TREE root as BACKEND_DIR:
  // join(BACKEND_DIR, "packages/x") reads the tested head, not the pin.
  const pinned = PIN_IMPORT.test(code);
  if (pinned) {
    const use = /\bBACKEND_DIR\b(?=\s*,)/g;
    let u;
    while ((u = use.exec(code))) {
      const s = followingSegments(code, u.index + "BACKEND_DIR".length);
      const p = s.length ? normalizePath(s.join("/")) : null;
      if (p) paths.add(p);
    }
  }
  return { paths: [...paths].sort(), roots, pinned };
}

/** Every file under `dir` (relative to `root`), node_modules and dist left out. */
function walk(root, dir, out = []) {
  let entries;
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch (err) {
    if (err.code === "ENOENT") return out;
    throw err;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, rel, out);
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/**
 * Scan a control-plane-api checkout. `tests`: every test file that names the
 * backend in code, with the paths it reads (`pinned`: it reads through the
 * pin reader). `modules`: non-test sources that name a backend path in code
 * (a test importing one reads it too; the tripwire requires there be none, or
 * the scanner would have to follow imports).
 */
export function scanCp(cpRoot) {
  const files = CP_TEST_ROOTS.flatMap((d) => walk(cpRoot, d)).filter(
    (f) => SOURCE_FILE.test(f) && !f.endsWith(".d.ts")
  );
  const tests = [];
  const modules = [];
  for (const file of files.sort()) {
    const code = stripComments(readFileSync(join(cpRoot, file), "utf8"), "ts");
    const r = backendReads(code);
    const named = /synap-backend/.test(code);
    if (!named && !r.pinned) continue;
    if (TEST_FILE.test(file)) tests.push({ file, ...r });
    else if (r.paths.length) modules.push({ file, paths: r.paths });
  }
  return { files: files.length, tests, modules };
}

/**
 * A test that names the backend in a way the scan cannot resolve (`roots`),
 * outside the pin reader (whose fixtures name the directory): it may read
 * any backend file, so the job runs it on every pull request.
 */
export const blind = (t) => t.roots > 0 && !t.pinned;

/** The tests that read the backend at the tested head (not through the pin). */
export const headReaders = (scan) =>
  scan.tests.filter((t) => t.paths.length > 0 || blind(t));

/** The contract: every backend path a head-reading CP test reads. */
export function contractPaths(scan) {
  return [...new Set(headReaders(scan).flatMap((t) => t.paths))].sort();
}

/** A changed file hits a read path when it IS it or lies under it (a directory). */
export const hits = (file, path) =>
  file === path || file.startsWith(`${path}/`);

/** The check's own files: a change to one runs every head-reading CP test. */
export const SELF = ["scripts/ci/cp-parity.mjs", ".github/workflows/ci.yml"];

/** The CP tests to run for these changed files, and the paths that put each one in. */
export function affected(changed, scan) {
  const self = SELF.filter((f) => changed.includes(f));
  if (self.length)
    return headReaders(scan).map((t) => ({
      file: t.file,
      why: [`the check's own file changed (${self.join(", ")})`],
    }));
  // A non-test module that reads a changed path: which tests import it is
  // not derived, so the check cannot answer (fail closed, never "not affected").
  const moduleHits = (scan.modules ?? []).filter((m) =>
    m.paths.some((p) => changed.some((f) => hits(f, p)))
  );
  if (moduleHits.length)
    throw new Error(
      `control-plane-api module(s) ${moduleHits.map((m) => m.file).join(", ")} read a backend file this PR changes, and cp-parity.mjs does not follow imports to the tests that load them: extend scanCp`
    );
  const out = [];
  for (const t of headReaders(scan)) {
    const why = t.paths.filter((p) => changed.some((f) => hits(f, p)));
    if (blind(t))
      why.push("a backend path the scan cannot resolve (runs on every PR)");
    if (why.length) out.push({ file: t.file, why });
  }
  return out;
}

/**
 * vitest's JSON report → Map "<file> > <full name>" → status. A file that did
 * not load has no test rows: it becomes one failed row "<file> > (file did not
 * run: …)". `file` is made relative to `cpRoot`.
 */
export function vitestResults(report, cpRoot) {
  const out = new Map();
  for (const f of report.testResults ?? []) {
    const file = relative(cpRoot, f.name);
    const rows = f.assertionResults ?? [];
    for (const a of rows) {
      const status =
        a.status === "passed"
          ? "passed"
          : a.status === "failed"
            ? "failed"
            : "skipped";
      let key = `${file} > ${a.fullName}`;
      for (let n = 2; out.has(key); n++) key = `${file} > ${a.fullName} #${n}`;
      out.set(key, status);
    }
    if (f.status === "failed" && !rows.some((a) => a.status === "failed")) {
      const msg = String(f.message ?? "")
        .split("\n")[0]
        .slice(0, 160);
      out.set(`${file} > (file did not run: ${msg || "no message"})`, "failed");
    }
  }
  return out;
}

const failed = (m) => [...m].filter(([, s]) => s === "failed").map(([k]) => k);

/**
 * The verdict. `head`/`base`/`head2`: { exit, results: Map } or null (not
 * run). NEW = failed at head (and again at head2 when it ran) and not failed
 * at base. A head run that exited non-zero with no failed row did not answer:
 * red (never read as a pass). Keyed by file + full test name: a test already
 * red at base hides a second break of that same test (stated, not covered).
 */
export function verdict(head, base, head2 = null) {
  // A second head run (only when the first was red): a failure that does not
  // repeat is a flake, not this change's.
  const again = head2 ? new Set(failed(head2.results)) : null;
  const flaky = again ? failed(head.results).filter((k) => !again.has(k)) : [];
  const headFailed = failed(head.results).filter((k) => !flaky.includes(k));
  if (head.exit !== 0 && failed(head.results).length === 0)
    return {
      red: true,
      newFailures: [],
      atBase: [],
      skippedNow: [],
      flaky,
      why: `the CP tests exited ${head.exit} at head with no failed test to compare (they did not run): read the log`,
    };
  const baseFailed = new Set(base ? failed(base.results) : []);
  const newFailures = headFailed.filter((k) => !baseFailed.has(k));
  const atBase = headFailed.filter((k) => baseFailed.has(k));
  const skippedNow = base
    ? [...head.results]
        .filter(([k, s]) => s === "skipped" && base.results.get(k) === "passed")
        .map(([k]) => k)
    : [];
  return {
    red: newFailures.length > 0,
    newFailures,
    atBase,
    skippedNow,
    flaky,
    why: newFailures.length
      ? `${newFailures.length} control-plane-api test(s) fail against this head and did not at its base`
      : atBase.length
        ? `${atBase.length} control-plane-api test(s) fail at head AND at base: control-plane-api's own red, not this change's`
        : "every control-plane-api test that reads a changed file passes against this head",
  };
}

/** Point <root>/synap-backend at `target`. It must be a symlink or absent. */
export function pointBackend(root, target) {
  const link = join(root, BACKEND_DIR);
  let st = null;
  try {
    st = lstatSync(link);
  } catch {
    /* absent */
  }
  if (st && !st.isSymbolicLink())
    throw new Error(
      `${link} is a real directory: cp-parity only re-points a symlink`
    );
  if (st) rmSync(link);
  symlinkSync(resolve(target), link);
}

/** Run the CP test files with <root>/synap-backend → `backend`. */
export function runTests({ root, backend, out, tests }) {
  const cp = join(root, CP_DIR);
  pointBackend(root, backend);
  mkdirSync(dirname(out), { recursive: true });
  rmSync(out, { force: true });
  // The checkout's own vitest (no pnpm on PATH is needed).
  const r = spawnSync(
    join(cp, "node_modules", ".bin", "vitest"),
    [
      "run",
      "--reporter=verbose",
      "--reporter=json",
      `--outputFile.json=${out}`,
      ...tests,
    ],
    { cwd: cp, stdio: "inherit", env: { ...process.env, CI: "true" } }
  );
  const exit = r.status ?? 1;
  const report = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {};
  writeFileSync(`${out}.exit`, `${exit}\n`);
  return { exit, results: vitestResults(report, cp) };
}

function readRun(file, cpRoot) {
  const exit = Number(readFileSync(`${file}.exit`, "utf8").trim());
  const report = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  return { exit, results: vitestResults(report, cpRoot) };
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function need(argv, name) {
  const v = arg(argv, name);
  if (!v) throw new Error(`missing ${name}`);
  return v;
}

function output(lines) {
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "derive": {
      const scan = scanCp(need(rest, "--cp"));
      if (rest.includes("--json")) {
        console.log(JSON.stringify(scan, null, 1));
        return 0;
      }
      for (const t of scan.tests)
        console.log(
          `${t.file}: ${t.pinned && !t.paths.length ? "(pinned: reads the CP's own backend pin)" : t.paths.join(", ")}`
        );
      console.log(
        `${contractPaths(scan).length} backend path(s) read by ${headReaders(scan).length} test file(s)`
      );
      return 0;
    }
    case "affected": {
      const cp = need(rest, "--cp");
      const scan = scanCp(cp);
      const changed = readFileSync(need(rest, "--changed"), "utf8")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const paths = contractPaths(scan);
      if (!paths.length)
        throw new Error(
          `no control-plane-api test reads a backend path (scanned ${scan.files} files under ${cp}): the scan went blind, never "not affected"`
        );
      const hit = affected(changed, scan);
      console.log(
        `contract: ${paths.length} backend path(s) read by ${headReaders(scan).length} control-plane-api test file(s); this PR changes ${changed.length} file(s)`
      );
      for (const h of hit)
        console.log(`  runs ${h.file}: reads ${h.why.join(", ")}`);
      if (!hit.length) {
        const why = `no file a control-plane-api test reads changed (${paths.length} paths derived from ${headReaders(scan).length} tests)`;
        console.log(`Control plane parity not affected: ${why}`);
        summary(`### Control plane parity: not affected\n\n${why}.\n`);
      }
      output([
        `affected=${hit.length > 0}`,
        `tests=${hit.map((h) => h.file).join(" ")}`,
      ]);
      return 0;
    }
    case "run": {
      const tests = need(rest, "--tests").split(/\s+/).filter(Boolean);
      const r = runTests({
        root: need(rest, "--root"),
        backend: need(rest, "--backend"),
        out: need(rest, "--out"),
        tests,
      });
      console.log(
        `exit ${r.exit}: ${failed(r.results).length} failed of ${r.results.size}`
      );
      return 0;
    }
    case "verdict": {
      const cp = join(need(rest, "--root"), CP_DIR);
      const head = readRun(need(rest, "--head"), cp);
      const baseFile = arg(rest, "--base");
      const base = baseFile ? readRun(baseFile, cp) : null;
      const head2File = arg(rest, "--head2");
      const head2 =
        head2File && existsSync(`${head2File}.exit`)
          ? readRun(head2File, cp)
          : null;
      const v = verdict(head, base, head2);
      const lines = [
        `### Control plane parity: ${v.red ? "RED" : "green"}`,
        "",
        `${v.why}.`,
        ...(v.newFailures.length
          ? ["", "New at this head:", ...v.newFailures.map((k) => `- ${k}`)]
          : []),
        ...(v.atBase.length
          ? [
              "",
              "Also red at base (not this change):",
              ...v.atBase.map((k) => `- ${k}`),
            ]
          : []),
        ...(v.flaky.length
          ? [
              "",
              "Failed at head once, passed on the second head run (flaky, not counted):",
              ...v.flaky.map((k) => `- ${k}`),
            ]
          : []),
        ...(v.skippedNow.length
          ? [
              "",
              "Passed at base, skipped at head (a moved file?):",
              ...v.skippedNow.map((k) => `- ${k}`),
            ]
          : []),
        ...(v.red
          ? [
              "",
              "Fix: if the change is right, update control-plane-api on a branch and name it in this PR body (`Companion: control-plane-api@<branch>`); this check then reads that branch, and the companion lands right after this PR.",
            ]
          : []),
      ];
      console.log(lines.join("\n"));
      summary(lines.join("\n"));
      for (const k of v.skippedNow)
        console.log(`::warning::passed at base, skipped at head: ${k}`);
      if (v.red) console.log(`::error::${v.why}`);
      return v.red ? 1 : 0;
    }
    default:
      console.error(
        "usage: cp-parity.mjs derive|affected|run|verdict … (see the header)"
      );
      return 2;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`::error::cp-parity: ${err.message}`);
    process.exitCode = 1;
  }
}
