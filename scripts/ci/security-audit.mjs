#!/usr/bin/env node
/**
 * security-audit — `pnpm audit --prod --audit-level=high`, with an advisory
 * owned by MAIN, never by every pull request (founder, 2 Dec 2026).
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────
 * Until 2026-12-02 Preflight (scripts/preflight.mjs) and the Full suite
 * (ci.yml, step "Security Audit") ran a bare `pnpm audit` on every run. When
 * GHSA-37g9-w4hg-h9qr (ws, high) was published on 2026-12-01 18:12 UTC, every
 * pull request went red at "Preflight red (security-audit)" (runs 46796289997,
 * 46870980683, 46890787174) although none of them touched a dependency, until
 * one PR moved the ws override (#1503). An advisory published against main's
 * lockfile is main's red: ONE owner fixes it, nobody else is blocked.
 *
 * ── THE THREE MODES (one rule, one file) ─────────────────────────────────────
 *   compare  Preflight and the Full suite step, on a PR, a merge-queue entry
 *            and a push: red ONLY for a high/critical advisory the change ADDS,
 *            i.e. one the head reports and the base (the event's base sha, or
 *            locally the merge base with origin/main) does not. One already on
 *            the base is printed as main's (a warning), never red. No base (a
 *            new branch's zero sha) or a base that cannot be read: every head
 *            advisory counts (fail closed).
 *   full     docker-publish.yml release-checks, on EVERY release door (nightly,
 *            per commit, tag, Run workflow): red for ANY high/critical
 *            advisory on the commit to release. This is where the guarantee
 *            holds: nothing with an open high advisory reaches a pod.
 *   own      security-audit.yml, on a schedule, on main: ONE open issue per
 *            advisory, titled `main red: security advisory <GHSA>`, labelled
 *            `security` (the owner "one owner per red" looks for); the issue
 *            is closed once main no longer reports the advisory.
 *
 * The advisory set is `pnpm audit --prod --json` (pnpm 10.28.0, the repo's
 * packageManager; source read in dist/pnpm.cjs, handler of `audit`): the
 * advisories AFTER auditConfig.ignoreGhsas / ignoreCves (pnpm-workspace.yaml,
 * untouched by this script), NOT filtered by --audit-level, and an exit code
 * that counts every vulnerability before the ignores. So the level is applied
 * here (LEVELS = what --audit-level=high keeps) and the exit code is ignored:
 * a stdout that is not the report is "could not audit".
 * A tree at a ref is audited in a temp dir holding only TREE_FILES: pnpm reads
 * the lockfile, the ignore list and the registry config, and reads importer
 * manifests only for a version (missing = 0.0.0, safeReadProjectManifestOnly).
 *
 * ── USAGE ────────────────────────────────────────────────────────────────────
 *   node scripts/ci/security-audit.mjs compare [--base=<ref>] [--head=<ref>]
 *        base: --base, else env AUDIT_BASE_SHA (set and empty or all zeros =
 *        no base), else `git merge-base origin/main HEAD`
 *   node scripts/ci/security-audit.mjs full [--head=<ref>]
 *   node scripts/ci/security-audit.mjs own --repo=<owner/name> [--dry-run]
 *   Offline (tests): --head-json=<file> --base-json=<file> read a saved
 *   `pnpm audit --json` report; own --issues-json=<file> reads the open issues.
 *   Exit: 0 green, 1 red, 2 could not audit (a failed audit is never green).
 */
import { spawn } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const BACKEND_REPO = "Synap-core/backend";
/** The severities `--audit-level=high` keeps (pnpm AUDIT_LEVEL_NUMBER). */
export const LEVELS = ["high", "critical"];
export const AUDIT_ARGS = ["audit", "--prod", "--json"];
/** What a tree needs to be audited: the lockfile, the ignore list, the registry. */
export const TREE_FILES = [
  "pnpm-lock.yaml",
  "package.json",
  "pnpm-workspace.yaml",
  ".npmrc",
];
export const ISSUE_PREFIX = "main red: security advisory ";
export const ISSUE_LABEL = "security";

// ── process helpers ──────────────────────────────────────────────────────────
function sh(
  cmd,
  argv,
  { cwd = ROOT, env = process.env, timeoutMs = 120_000 } = {}
) {
  return new Promise((done) => {
    let out = "";
    let err = "";
    let child;
    try {
      child = spawn(cmd, argv, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      done({ code: -1, out: "", err: String(e) });
      return;
    }
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: -1, out, err: `${err}${e.message}` });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      done({ code: signal ? -1 : code, out, err });
    });
  });
}

const tail = (s, n = 3) =>
  String(s).trim().split("\n").filter(Boolean).slice(-n).join(" | ");
// No leading "-" (never read as an option).
const SAFE_REF = /^(?!-)[A-Za-z0-9._/~^-]+$/;
const ZERO_SHA = /^0+$/;

// ── the advisory set ─────────────────────────────────────────────────────────
/**
 * The high/critical advisories of a `pnpm audit --json` report, by key (the
 * GHSA id; an npm-only advisory by `npm:<id>`). Throws when the text is not
 * a report: an error printed instead of JSON is never an empty set.
 */
export function parseAudit(text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    throw new Error(
      `not a pnpm audit report: ${tail(text, 2) || "(empty output)"}`
    );
  }
  if (
    !report ||
    typeof report.advisories !== "object" ||
    report.advisories === null
  )
    throw new Error("not a pnpm audit report: no `advisories`");
  const out = new Map();
  for (const a of Object.values(report.advisories)) {
    if (!LEVELS.includes(a.severity)) continue;
    const key = a.github_advisory_id || `npm:${a.id}`;
    out.set(key, {
      key,
      severity: a.severity,
      module: a.module_name,
      title: a.title,
      url: a.url,
      vulnerable: a.vulnerable_versions,
      patched: a.patched_versions,
      versions: [...new Set((a.findings ?? []).map((f) => f.version))],
      paths: [...new Set((a.findings ?? []).flatMap((f) => f.paths ?? []))],
    });
  }
  return out;
}

/**
 * The verdict of `compare`: what the head ADDS against the base is red, what
 * the base already had is main's. `base === null` (no base, or unreadable):
 * every head advisory is the change's (fail closed).
 */
export function compareSets(head, base) {
  const introduced = [];
  const preexisting = [];
  for (const [key, a] of head)
    (base && base.has(key) ? preexisting : introduced).push(a);
  return { red: introduced.length > 0, introduced, preexisting };
}

/** `pnpm audit --prod --json` in `dir`: the advisory set, or `{ error }`. */
export async function auditDir(dir, env = process.env) {
  const r = await sh("pnpm", AUDIT_ARGS, { cwd: dir, env });
  try {
    return { advisories: parseAudit(r.out) };
  } catch (e) {
    return {
      error: `could not audit (exit ${r.code}): ${e.message}${r.err ? ` — ${tail(r.err, 2)}` : ""}`,
    };
  }
}

/** A file of this repo at `ref`: git if the commit is here, else GitHub. 404 = null. */
async function fileAt(ref, path, { repo, env, local }) {
  if (local) {
    const r = await sh("git", ["show", `${ref}:${path}`], {
      timeoutMs: 20_000,
    });
    if (r.code === 0) return r.out;
    if (/does not exist in|exists on disk, but not in/.test(r.err)) return null;
    throw new Error(`git show ${ref}:${path}: ${tail(r.err, 1)}`);
  }
  const r = await sh(
    "gh",
    [
      "api",
      `repos/${repo}/contents/${path}?ref=${ref}`,
      "-H",
      "Accept: application/vnd.github.raw",
    ],
    { env, timeoutMs: 30_000 }
  );
  if (r.code === 0) return r.out;
  if (/HTTP 404/.test(r.err)) return null;
  throw new Error(
    `gh api ${path}@${ref}: ${tail(r.err, 1) || `exit ${r.code}`}`
  );
}

/** Audit the tree at `ref` (TREE_FILES in a temp dir). Throws when it cannot be read. */
export async function auditRef(
  ref,
  { repo = BACKEND_REPO, env = process.env } = {}
) {
  if (!SAFE_REF.test(ref))
    throw new Error(`refusing ref ${JSON.stringify(ref)}`);
  const local =
    (
      await sh("git", ["cat-file", "-e", `${ref}^{commit}`], {
        timeoutMs: 10_000,
      })
    ).code === 0;
  const dir = mkdtempSync(join(tmpdir(), "security-audit-"));
  try {
    for (const path of TREE_FILES) {
      const text = await fileAt(ref, path, { repo, env, local });
      // Only .npmrc may be absent: a base read without its lockfile, root
      // manifest or ignore list would not be the base's audit.
      if (text === null && path !== ".npmrc")
        throw new Error(`${ref} has no ${path}`);
      if (text !== null) writeFileSync(join(dir, path), text);
    }
    return await auditDir(dir, env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The base `compare` measures against: a ref, or null (none: fail closed). */
export async function resolveBase({ flag, env = process.env } = {}) {
  if (flag !== undefined) return flag && !ZERO_SHA.test(flag) ? flag : null;
  if (env.AUDIT_BASE_SHA !== undefined)
    return env.AUDIT_BASE_SHA && !ZERO_SHA.test(env.AUDIT_BASE_SHA)
      ? env.AUDIT_BASE_SHA
      : null;
  const r = await sh("git", ["merge-base", "origin/main", "HEAD"], {
    timeoutMs: 20_000,
  });
  return r.code === 0 ? r.out.trim() : null;
}

/**
 * compare, end to end: `{ error }` when the HEAD could not be audited (no
 * verdict), else the verdict plus `baseNote` saying what the base was.
 */
export async function compareAudit({
  base,
  head,
  headJson,
  baseJson,
  repo,
  env = process.env,
} = {}) {
  const h = headJson
    ? { advisories: parseAudit(readFileSync(headJson, "utf8")) }
    : head
      ? await auditRef(head, { repo, env }).catch((e) => ({ error: e.message }))
      : await auditDir(ROOT, env);
  if (h.error) return { error: h.error };
  let b = null;
  let baseNote;
  if (baseJson) {
    b = parseAudit(readFileSync(baseJson, "utf8"));
    baseNote = `base ${baseJson}`;
  } else if (!base) {
    baseNote = "no base (every advisory counts as this change's)";
  } else if (h.advisories.size === 0) {
    baseNote = `base ${base} (not audited: the head has none)`;
  } else {
    const r = await auditRef(base, { repo, env }).catch((e) => ({
      error: e.message,
    }));
    if (r.error)
      baseNote = `base ${base} unreadable, every advisory counts as this change's: ${r.error}`;
    else {
      b = r.advisories;
      baseNote = `base ${base}`;
    }
  }
  return { ...compareSets(h.advisories, b), baseNote };
}

// ── own: one issue per advisory on main ──────────────────────────────────────
export const issueTitle = (a) => `${ISSUE_PREFIX}${a.key}`;

export function issueBody(a) {
  const paths = a.paths.slice(0, 10).map((p) => `- \`${p}\``);
  if (a.paths.length > 10)
    paths.push(`- … ${a.paths.length} paths (\`pnpm why ${a.module}\`)`);
  return [
    `\`pnpm audit --prod --audit-level=high\` on \`main\` reports **${a.severity}** advisory [${a.key}](${a.url}): ${a.title}`,
    "",
    `- Package: \`${a.module}\` ${a.versions.map((v) => `\`${v}\``).join(", ")}`,
    `- Vulnerable: \`${a.vulnerable}\` · Patched: \`${a.patched}\``,
    "- Paths:",
    ...paths,
    "",
    "**This issue is main's red and its one owner** (rules/github-ci, one owner per red): assign yourself before you start.",
    `- Fix: bump the dependency, or add or raise its \`pnpm.overrides\` entry in \`package.json\` to the patched range, on a branch \`fix/main-red-${a.key.toLowerCase().replace(/[^a-z0-9-]/g, "-")}\`; label the PR \`security\` (the merge bot enqueues it first) and write \`Fixes #<this issue>\` in its body.`,
    "- Until it lands, every release is refused (docker-publish.yml, release-checks, `security-audit.mjs full`). Pull requests that do not add it stay green (`security-audit.mjs compare`).",
    "- Ignoring it instead takes a written reason in `pnpm-workspace.yaml` `auditConfig.ignoreGhsas` (path, reachability, date), reviewed like any change.",
    "",
    "Opened by `.github/workflows/security-audit.yml`; closed by it once main no longer reports the advisory.",
  ].join("\n");
}

/** Which issues to open and close: one open issue per advisory, no other. */
export function issuePlan(advisories, openIssues) {
  const ours = openIssues.filter(
    (i) =>
      !i.pull_request &&
      typeof i.title === "string" &&
      i.title.startsWith(ISSUE_PREFIX) &&
      (i.labels ?? []).some(
        (l) => (typeof l === "string" ? l : l.name) === ISSUE_LABEL
      )
  );
  // The key is the first word after the prefix: a title someone edited
  // ("… GHSA-x (fixing)") still names its advisory.
  const keyOf = (i) => /^\S+/.exec(i.title.slice(ISSUE_PREFIX.length))?.[0];
  const byKey = new Map(ours.map((i) => [keyOf(i), i]));
  return {
    open: [...advisories.values()].filter((a) => !byKey.has(a.key)),
    keep: [...advisories.values()]
      .filter((a) => byKey.has(a.key))
      .map((a) => byKey.get(a.key)),
    close: ours.filter((i) => !advisories.has(keyOf(i))),
  };
}

async function gh(argv, env) {
  const r = await sh("gh", argv, { env, timeoutMs: 30_000 });
  if (r.code !== 0)
    throw new Error(
      `gh ${argv.slice(0, 3).join(" ")}: ${tail(r.err, 2) || `exit ${r.code}`}`
    );
  return r.out;
}

// ── report ───────────────────────────────────────────────────────────────────
/** A workflow command's text (registry data): one line, its specials escaped. */
const esc = (s) =>
  String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const annotate = (kind, title, text) =>
  console.log(
    `::${kind} title=${esc(title).replace(/[:,]/g, " ")}::${esc(text)}`
  );
const line = (a) =>
  `${a.severity} ${a.key} ${a.module} ${a.versions.join(",")} (vulnerable ${a.vulnerable}, patched ${a.patched}) ${a.url}`;

function summary(lines) {
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}

async function main() {
  const argv = process.argv.slice(2);
  const mode = argv[0];
  const flag = (n) =>
    argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const has = (n) => argv.includes(`--${n}`);
  const CI = Boolean(process.env.GITHUB_ACTIONS);
  const repo = flag("repo") ?? process.env.REPO ?? BACKEND_REPO;

  if (mode === "compare") {
    const base = await resolveBase({ flag: flag("base") });
    const r = await compareAudit({
      base,
      head: flag("head"),
      headJson: flag("head-json"),
      baseJson: flag("base-json"),
      repo,
    });
    if (r.error) {
      console.error(`security-audit: ${r.error}`);
      if (CI) annotate("error", "Security audit", r.error);
      process.exit(2);
    }
    console.log(
      `security-audit compare: ${r.introduced.length} added by this change, ${r.preexisting.length} already on the base (${r.baseNote})`
    );
    for (const a of r.introduced) {
      console.log(`  ADDED  ${line(a)}`);
      if (CI)
        annotate(
          "error",
          `Security advisory added by this change ${a.key}`,
          `${line(a)} — bump it, or (justified) ignore it in pnpm-workspace.yaml auditConfig.ignoreGhsas`
        );
    }
    for (const a of r.preexisting) {
      console.log(`  MAIN'S ${line(a)}`);
      if (CI)
        annotate(
          "warning",
          `Security advisory already on main ${a.key}`,
          `${line(a)} — main's red, not this change's: owned by the issue "${issueTitle(a)}"`
        );
    }
    summary([
      "### Security audit (added by this change only)",
      "",
      `Base: ${r.baseNote}.`,
      ...r.introduced.map((a) => `- ✗ added: ${line(a)}`),
      ...r.preexisting.map(
        (a) =>
          `- ! already on main (not this change's; issue "${issueTitle(a)}"): ${line(a)}`
      ),
      r.introduced.length + r.preexisting.length === 0
        ? "- ✓ no high or critical advisory"
        : "",
    ]);
    process.exit(r.red ? 1 : 0);
  }

  if (mode === "full") {
    const head = flag("head");
    const headJson = flag("head-json");
    const h = headJson
      ? { advisories: parseAudit(readFileSync(headJson, "utf8")) }
      : head
        ? await auditRef(head, { repo }).catch((e) => ({ error: e.message }))
        : await auditDir(ROOT);
    if (h.error) {
      console.error(`security-audit: ${h.error}`);
      if (CI) annotate("error", "Security audit", h.error);
      process.exit(2);
    }
    const all = [...h.advisories.values()];
    console.log(
      `security-audit full: ${all.length} high or critical advisory(ies)`
    );
    for (const a of all) {
      console.log(`  OPEN   ${line(a)}`);
      if (CI)
        annotate(
          "error",
          `Release refused - open advisory ${a.key}`,
          `${line(a)} — fix it on main first (issue "${issueTitle(a)}")`
        );
    }
    summary([
      "### Security audit (release)",
      "",
      ...(all.length
        ? all.map((a) => `- ✗ ${line(a)}`)
        : ["- ✓ no high or critical advisory"]),
    ]);
    process.exit(all.length ? 1 : 0);
  }

  if (mode === "own") {
    const headJson = flag("head-json");
    const h = headJson
      ? { advisories: parseAudit(readFileSync(headJson, "utf8")) }
      : await auditDir(ROOT);
    if (h.error) {
      console.error(`security-audit: ${h.error}`);
      process.exit(2);
    }
    const issuesJson = flag("issues-json");
    const openIssues = issuesJson
      ? JSON.parse(readFileSync(issuesJson, "utf8"))
      : JSON.parse(
          await gh([
            "api",
            "--paginate",
            "--slurp",
            `repos/${repo}/issues?state=open&labels=${ISSUE_LABEL}&per_page=100`,
          ])
        ).flat();
    const plan = issuePlan(h.advisories, openIssues);
    console.log(
      `security-audit own: ${h.advisories.size} advisory(ies) on main; open ${plan.open.length}, keep ${plan.keep.length}, close ${plan.close.length}`
    );
    if (has("dry-run") || issuesJson) {
      console.log(
        JSON.stringify({
          open: plan.open.map(issueTitle),
          keep: plan.keep.map((i) => i.number),
          close: plan.close.map((i) => i.number),
        })
      );
      process.exit(0);
    }
    for (const a of plan.open) {
      const out = (
        await gh([
          "api",
          "-X",
          "POST",
          `repos/${repo}/issues`,
          "-f",
          `title=${issueTitle(a)}`,
          "-f",
          `body=${issueBody(a)}`,
          "-f",
          `labels[]=${ISSUE_LABEL}`,
          "--jq",
          '[.html_url, ([.labels[].name] | join(","))] | @tsv',
        ])
      ).trim();
      // Ownership needs the label: one dropped would mean a twin every run.
      const [url, labels = ""] = out.split("\t");
      if (!labels.split(",").includes(ISSUE_LABEL))
        throw new Error(`${url} was opened without the ${ISSUE_LABEL} label`);
      console.log(`  opened ${url} for ${line(a)}`);
    }
    for (const i of plan.keep) console.log(`  owned  #${i.number} ${i.title}`);
    for (const i of plan.close) {
      // Close first: a failed comment never repeats on the next run.
      await gh([
        "api",
        "-X",
        "PATCH",
        `repos/${repo}/issues/${i.number}`,
        "-f",
        "state=closed",
        "-f",
        "state_reason=completed",
      ]);
      await gh([
        "api",
        "-X",
        "POST",
        `repos/${repo}/issues/${i.number}/comments`,
        "-f",
        "body=`pnpm audit --prod --audit-level=high` on main no longer reports this advisory: closing (security-audit.yml).",
      ]);
      console.log(`  closed #${i.number} ${i.title}`);
    }
    summary([
      "### Security audit of main",
      "",
      ...[...h.advisories.values()].map(
        (a) => `- ${line(a)} → issue "${issueTitle(a)}"`
      ),
      h.advisories.size ? "" : "- ✓ no high or critical advisory on main",
      ...plan.close.map((i) => `- closed #${i.number} (no longer reported)`),
    ]);
    process.exit(0);
  }

  console.error(
    "usage: security-audit.mjs compare|full|own [options] (see the header)"
  );
  process.exit(2);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
