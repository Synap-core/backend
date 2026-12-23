#!/usr/bin/env node
/**
 * scan.mjs — the scanners of the security review, on any repo, one report.
 *
 *   node scripts/security/scan.mjs --dir <checkout> [--ref <ref>] [--base <ref>]
 *                                  [--out <file.json>] [--only <a,b>]
 *
 *   dependencies  pnpm audit, high and critical (../ci/security-audit.mjs)
 *   workflows     zizmor, offline, on .github/workflows
 *   code          Opengrep with OUR rules (rules/synap.yml), no registry
 *   secrets       Betterleaks on the commits, values redacted, never validated
 *                 (validating would send a found key to its provider)
 *
 * --ref (default HEAD) is what is scanned: a `git archive` of it in a temp dir,
 * so a dirty tree, another session's edits and node_modules never count, and
 * the checkout is never touched. --base (the last stable tag) keeps only what
 * the ref ADDS. Without it, everything is reported and secrets reads the whole
 * history (minutes on backend).
 *
 * A result is a CANDIDATE: the review decides if it is reachable. So the exit
 * code says whether the scan RAN: 0 every scanner ran, 2 one did not (listed
 * under `failed`). A scan that did not run is never an empty result.
 *
 * A scanner is a supply-chain risk itself (Trivy's action, March 2026): each is
 * a release binary pinned by version AND sha256, checked before it first runs.
 * To update one, change both here and re-run scan.tripwire.test.ts. Any repo is
 * scanned from this file, so app-bases, the CLI or an SDK needs no copy.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditDir } from "../ci/security-audit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const RULES = join(HERE, "rules", "synap.yml");
const CACHE =
  process.env.SYNAP_SECURITY_TOOLS ||
  join(homedir(), ".cache", "synap-security-tools");
const TIMEOUT_MS = 10 * 60_000;

const GH = "https://github.com";
/** `<platform>-<arch>`: [asset, sha256 of the asset]. */
export const TOOLS = {
  zizmor: {
    version: "1.33.1",
    url: (v, a) => `${GH}/zizmorcore/zizmor/releases/download/v${v}/${a}`,
    assets: {
      "linux-x64": [
        "zizmor-x86_64-unknown-linux-gnu.tar.gz",
        "3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43",
      ],
      "linux-arm64": [
        "zizmor-aarch64-unknown-linux-gnu.tar.gz",
        "aa487c792a7cbbe86e4f8dccd3b66de33b3b51813c090aaa0842d7ea08a3fc35",
      ],
      "darwin-arm64": [
        "zizmor-aarch64-apple-darwin.tar.gz",
        "68516d45723aac36e9c87c47d56e8418009fcb919c6ceb44514d85b9d0c1c011",
      ],
      "darwin-x64": [
        "zizmor-x86_64-apple-darwin.tar.gz",
        "8b609d38243c6dd6ddd29bf93d02d886eb507383fe4735b1cde73e66e4de4f29",
      ],
    },
  },
  opengrep: {
    version: "2.2.0",
    url: (v, a) => `${GH}/opengrep/opengrep/releases/download/v${v}/${a}`,
    assets: {
      "linux-x64": [
        "opengrep_linux_x86",
        "c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74",
      ],
      "linux-arm64": [
        "opengrep_linux_aarch64",
        "135a399a546e555f386dec49fd66ccd4a569245d0e304b0109974c98d97470ca",
      ],
      "darwin-arm64": [
        "opengrep_osx_arm64",
        "d7883ca87e3f6370cf3c86719ac478c688bbc91a6a959b52ed513b4e55f26618",
      ],
      "darwin-x64": [
        "opengrep_osx_x86",
        "764387bef0eab6ce0ce211c4e7c515530a772c1bd08c28e6863963bbe77035fc",
      ],
    },
  },
  betterleaks: {
    version: "2.0.3",
    url: (v, a) => `${GH}/betterleaks/betterleaks/releases/download/v${v}/${a}`,
    assets: {
      "linux-x64": [
        "betterleaks_2.0.3_linux_x64.tar.gz",
        "08300905d9c526a19712779ba05084a734ed9fdcc633da72a8ec4a708a6ba2ac",
      ],
      "linux-arm64": [
        "betterleaks_2.0.3_linux_arm64.tar.gz",
        "8790663ed57553f56aa8b750773c745fc900a5bf88055a224317fea37f096927",
      ],
      "darwin-arm64": [
        "betterleaks_2.0.3_darwin_arm64.tar.gz",
        "66b4ee570aeb0a8183503c89f39c5f619a526756ddc07ceaf67e7903754b7fce",
      ],
      "darwin-x64": [
        "betterleaks_2.0.3_darwin_x64.tar.gz",
        "3a6dd8b2ccef0d6afedb5cffa32b5fcdafd19dda249f4df6a7366ab3f3c364a4",
      ],
    },
  },
};

function run(cmd, args, opts = {}) {
  return new Promise((done) => {
    execFile(
      cmd,
      args,
      {
        encoding: "utf8",
        maxBuffer: 512 * 1024 * 1024,
        timeout: TIMEOUT_MS,
        ...opts,
      },
      (err, out, stderr) =>
        done({
          code: err ? (typeof err.code === "number" ? err.code : -1) : 0,
          out,
          err: stderr || err?.message || "",
        })
    );
  });
}
async function must(cmd, args, opts) {
  const r = await run(cmd, args, opts);
  if (r.code !== 0)
    throw new Error(
      `${cmd} ${args[0]} (exit ${r.code}): ${r.err.trim().split("\n").at(-1)}`
    );
  return r.out;
}

/** Throws unless `bytes` is exactly the pinned file. */
export function verifyPinned(name, bytes, sha256) {
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== sha256)
    throw new Error(
      `${name}: sha256 ${got} is not the pinned ${sha256}; not run`
    );
}

/** The pinned binary of a tool: downloaded once, checked before it is kept. */
export async function tool(
  name,
  platform = `${process.platform}-${process.arch}`
) {
  const t = TOOLS[name];
  const pinned = t.assets[platform];
  if (!pinned) throw new Error(`${name}: no pinned build for ${platform}`);
  const [asset, sha256] = pinned;
  // The sha is in the path: a changed pin never reuses an older binary.
  const bin = join(CACHE, `${name}-${t.version}-${sha256.slice(0, 12)}`, name);
  if (existsSync(bin)) return bin;
  const res = await fetch(t.url(t.version, asset));
  if (!res.ok) throw new Error(`${name}: download answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  verifyPinned(name, bytes, sha256);
  mkdirSync(CACHE, { recursive: true });
  const tmp = mkdtempSync(join(CACHE, ".new-"));
  try {
    if (asset.endsWith(".tar.gz")) {
      writeFileSync(join(tmp, "a.tgz"), bytes);
      await must("tar", ["-xzf", join(tmp, "a.tgz"), "-C", tmp]);
    } else writeFileSync(join(tmp, name), bytes);
    chmodSync(join(tmp, name), 0o755);
    mkdirSync(dirname(bin), { recursive: true });
    renameSync(join(tmp, name), bin);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return bin;
}

/** What makes two results the same across commits: not the line, which moves. */
export const fingerprint = (r) =>
  createHash("sha256")
    .update(
      [r.scanner, r.rule, r.file, r.match.replace(/\s+/g, " ").trim()].join(
        "\0"
      )
    )
    .digest("hex")
    .slice(0, 16);

/** The results `head` adds to `base`, counting repeats of one fingerprint. */
export function added(head, base) {
  const left = new Map();
  for (const r of base)
    left.set(fingerprint(r), (left.get(fingerprint(r)) ?? 0) + 1);
  return head.filter((r) => {
    const n = left.get(fingerprint(r)) ?? 0;
    if (n > 0) left.set(fingerprint(r), n - 1);
    return n === 0;
  });
}

// ── scanners: each takes a tree and returns results, or throws ──────────────

async function dependencies(tree) {
  if (!existsSync(join(tree, "pnpm-lock.yaml"))) return [];
  const r = await auditDir(tree);
  if (r.error) throw new Error(r.error);
  return [...r.advisories.values()].map((a) => ({
    scanner: "dependencies",
    rule: a.key,
    severity: a.severity,
    file: "pnpm-lock.yaml",
    line: null,
    match: a.module,
    message: `${a.title} (patched: ${a.patched})`,
  }));
}

export function readZizmor(json, tree = "") {
  return JSON.parse(json).map((f) => {
    const loc =
      f.locations.find((l) => l.symbolic.kind === "Primary") ?? f.locations[0];
    // The path as zizmor was given it: absolute, under the tree.
    const path = loc.symbolic.key?.Local?.verbatim_path;
    // Without it, the same line in two workflows would be one result.
    if (!path) throw new Error("zizmor: a result with no file in its report");
    return {
      scanner: "workflows",
      rule: f.ident,
      severity: f.determinations.severity.toLowerCase(),
      file: tree ? relative(tree, path) : path,
      line: loc.concrete.location.start_point.row + 1,
      match: loc.concrete.feature.slice(0, 300),
      message: f.desc,
    };
  });
}
async function workflows(tree) {
  const dir = join(tree, ".github", "workflows");
  if (!existsSync(dir)) return [];
  const r = await run(await tool("zizmor"), [
    "--offline",
    "--no-exit-codes",
    "--format",
    "json",
    dir,
  ]);
  if (r.code !== 0)
    throw new Error(
      `zizmor (exit ${r.code}): ${r.err.trim().split("\n").at(-1)}`
    );
  return readZizmor(r.out, tree);
}

const OPENGREP_SEVERITY = { ERROR: "high", WARNING: "medium", INFO: "low" };
export function readOpengrep(json) {
  const d = JSON.parse(json);
  // A rule that does not parse finds nothing and still exits 0.
  const broken = (d.errors ?? []).filter((e) => e.level === "error" && !e.path);
  if (broken.length)
    throw new Error(`opengrep: ${broken[0].message ?? broken[0].type}`);
  return d.results.map((r) => ({
    scanner: "code",
    rule: r.check_id.split(".").at(-1),
    severity: OPENGREP_SEVERITY[r.extra.severity] ?? "low",
    file: r.path,
    line: r.start.line,
    match: r.extra.lines.slice(0, 300),
    message: r.extra.message,
  }));
}
const TESTS = [
  "*.test.*",
  "*.spec.*",
  "__tests__",
  "__tripwires__",
  "__fixtures__",
  "dist",
  "scripts/security/rules",
];
/**
 * Every rule still finds its known-bad line and leaves its known-good one
 * (rules/synap.tsx). A rule that a tool update broke would otherwise read as
 * "nothing found".
 */
async function rulesStillWork(bin) {
  const r = await run(bin, [
    "scan",
    "--test",
    "--config",
    RULES,
    RULES.replace(/\.yml$/, ".tsx"),
  ]);
  if (r.code !== 0)
    throw new Error(
      `our rules fail their own fixture: ${(r.out || r.err).trim().slice(-600)}`
    );
}
async function code(tree) {
  const bin = await tool("opengrep");
  await rulesStillWork(bin);
  const args = [
    "scan",
    "--json",
    "--quiet",
    "--no-git-ignore",
    "--taint-intrafile",
    "--config",
    RULES,
  ];
  for (const t of TESTS) args.push("--exclude", t);
  const r = await run(bin, [...args, "."], { cwd: tree });
  if (r.code !== 0)
    throw new Error(
      `opengrep (exit ${r.code}): ${r.err.trim().split("\n").at(-1)}`
    );
  return readOpengrep(r.out);
}

export function readBetterleaks(json) {
  const { findings } = JSON.parse(json);
  // A changed report shape must fail the scan, never read as "no secret".
  if (!Array.isArray(findings))
    throw new Error("betterleaks: no `findings` in its report");
  return findings.map((f) => ({
    scanner: "secrets",
    rule: f.rule_id,
    // Its confidence that this is a real secret; low is mostly test values.
    severity: f.confidence,
    file: f.location.path,
    line: f.location.start_line,
    match: f.match.fingerprint,
    message: `${f.description} In commit ${f.attributes["git.sha"].slice(0, 9)}; value redacted.`,
  }));
}
async function secrets(dir, ref, base, tmp) {
  const out = join(tmp, "secrets.json");
  const r = await run(await tool("betterleaks"), [
    "git",
    dir,
    "--redact",
    "--silent",
    "--exit-code=0",
    "--revision",
    base ? `${base}..${ref}` : ref,
    "--output",
    out,
  ]);
  if (r.code !== 0)
    throw new Error(
      `betterleaks (exit ${r.code}): ${r.err.trim().split("\n").at(-1)}`
    );
  return readBetterleaks(readFileSync(out, "utf8"));
}

async function treeAt(dir, ref, to) {
  mkdirSync(to);
  const tar = `${to}.tar`;
  await must("git", ["-C", dir, "archive", "--format=tar", "-o", tar, ref]);
  await must("tar", ["-xf", tar, "-C", to]);
  rmSync(tar);
  return to;
}

/**
 * `tree` with only `files`: what `code` reads when there is a base. Each rule
 * looks inside one file, so an unchanged file gives the same results on both
 * sides and they cancel out. (Reading all of backend twice took 2+ minutes.)
 */
function only(tree, files, to) {
  mkdirSync(to);
  for (const f of files)
    if (existsSync(join(tree, f)))
      cpSync(join(tree, f), join(to, f), { recursive: true });
  return to;
}

const TREE_SCANNERS = { dependencies, workflows, code };
export const SCANNERS = [...Object.keys(TREE_SCANNERS), "secrets"];

export async function scan({
  dir,
  ref = "HEAD",
  base,
  only: names = SCANNERS,
}) {
  const unknown = names.filter((s) => !SCANNERS.includes(s));
  if (unknown.length) throw new Error(`no such scanner: ${unknown.join(", ")}`);
  // A full sha from here on: never an option, never a moving branch.
  const sha = async (r) =>
    (
      await must("git", [
        "-C",
        dir,
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${r}^{commit}`,
      ])
    ).trim();
  const head = await sha(ref);
  const from = base ? await sha(base) : null;
  const tmp = mkdtempSync(join(tmpdir(), "security-scan-"));
  try {
    const [headTree, baseTree] = await Promise.all([
      treeAt(dir, head, join(tmp, "head")),
      from ? treeAt(dir, from, join(tmp, "base")) : null,
    ]);
    const changed = from
      ? (
          await must("git", [
            "-C",
            dir,
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            from,
            head,
          ])
        )
          .split("\0")
          .filter(Boolean)
      : [];
    const results = [];
    const failed = [];
    await Promise.all(
      names.map(async (name) => {
        try {
          if (name === "secrets")
            return results.push(...(await secrets(dir, head, from, tmp)));
          const f = TREE_SCANNERS[name];
          const small = name === "code" && baseTree;
          const [h, b] = await Promise.all([
            f(
              small
                ? only(headTree, changed, join(tmp, "head-changed"))
                : headTree
            ),
            baseTree
              ? f(
                  small
                    ? only(baseTree, changed, join(tmp, "base-changed"))
                    : baseTree
                )
              : [],
          ]);
          results.push(...added(h, b));
        } catch (e) {
          failed.push({ scanner: name, error: e.message });
        }
      })
    );
    const rank = ["critical", "high", "medium", "low", "informational"];
    results.sort(
      (a, b) =>
        rank.indexOf(a.severity) - rank.indexOf(b.severity) ||
        a.file.localeCompare(b.file)
    );
    return {
      commit: head,
      base: from,
      ran: names.filter((s) => !failed.some((f) => f.scanner === s)),
      failed,
      results: results.map((r) => ({ id: fingerprint(r), ...r })),
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main(argv) {
  const flag = (n) =>
    argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined;
  if (!flag("--dir")) {
    console.error(
      "scan.mjs --dir <checkout> [--ref <ref>] [--base <ref>] [--out <file.json>] [--only <a,b>]"
    );
    return 2;
  }
  const report = await scan({
    dir: resolve(flag("--dir")),
    ref: flag("--ref"),
    base: flag("--base"),
    only: flag("--only")?.split(","),
  });
  if (flag("--out"))
    writeFileSync(flag("--out"), JSON.stringify(report, null, 2));
  console.log(
    `${report.commit.slice(0, 9)}${report.base ? `, new since ${report.base.slice(0, 9)}` : ", everything"}`
  );
  const count = new Map();
  for (const r of report.results) {
    const k = `${r.severity.padEnd(13)} ${r.scanner.padEnd(12)} ${r.rule}`;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  for (const [k, n] of count) console.log(`${String(n).padStart(5)}  ${k}`);
  console.log(
    `${report.results.length} candidates to judge. Ran: ${report.ran.join(", ") || "nothing"}`
  );
  for (const f of report.failed)
    console.log(`DID NOT RUN ${f.scanner}: ${f.error}`);
  return report.failed.length ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(`scan: ${err.message}`);
      process.exitCode = 2;
    }
  );
}
