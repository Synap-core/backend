#!/usr/bin/env node
/**
 * gate-plan.mjs — which devbox gates (~/wt/gate.sh ids) a change to one of
 * the gated repos needs, DERIVED from its diff. One planner for the Mac
 * hooks, the devbox and cloud agents; the table it reads is gate-map.json.
 *
 *   node scripts/ci/gate-plan.mjs --repo <synap-app|browser|relay-app|synap-backend>
 *        --dir <that repo's git checkout or clone> --head <rev> [--base <rev>]
 *        [--root <dir holding the sibling checkouts>] [--ask "<gate call>" …]
 *        [--graph] [--format json|lines]
 *
 * Everything is read from git at <head> (nothing is checked out), so it
 * answers for a bare clone, a gate tree, or a past commit (the replay).
 * base = merge-base(head, origin/main) unless given.
 *
 * ── WHAT A PLAN IS ───────────────────────────────────────────────────────────
 *   gates     the devbox gate calls, sorted, file arguments sorted and
 *             de-duplicated (deterministic: the same sha asks the same
 *             request, so the result cache answers it once)
 *   elsewhere what runs off the devbox (backend: GitHub CI's PR tier,
 *             scripts/ci/affected.mjs selectTier)
 *   wide      true when a fail-safe rule chose the repo's wide set
 *
 * ── THE RULES (gate-map.json "$rules"; each has a case in gate-plan.tripwire.test.ts)
 *   F1 a path the map does not know → the repo's wide set
 *   F2 a lockfile, package.json (unless only INERT_PACKAGE_KEYS moved, as
 *      affected.mjs), a root tsconfig/vitest/turbo config, the CI pins, or
 *      the planner itself (this file, gate-map.json, affected.mjs,
 *      import-graph.mjs) → wide
 *   F3 the planner throws → wide (plan() never throws for a readable repo)
 *   F4 `Gate-Also: <gate id | test path | folder>` trailers on the commits
 *      base..head only ADD; an unknown id or a path missing at head is
 *      ignored and listed (declared.ignored)
 *   F5 a code change runs the repo's tripwires (browser-tripwires,
 *      relay-tripwires; synap-app: its packages/** tripwire files as
 *      app-file, outside the packages app-affected already runs)
 *   F6 a code change typechecks the changed packages and their dependents,
 *      across repos (gate-map.json "consumers")
 *   F7 a plan is never empty (the repo's minimum set) and never holds a
 *      gate that would only print "skipped" (app-affected only when a
 *      package's non-test file changed, app-stories only when a story did)
 *
 * ── WHO SELECTS WHAT (reuse, not copies) ─────────────────────────────────────
 *   synap-backend  affected.mjs selectTier (+ packageOf, packageJsonInert):
 *                  backend's own suite is GitHub CI's; the devbox plan is
 *                  the sibling gates the change reaches
 *   synap-app      the port of ~/wt/app-affected.py's package rule (same
 *                  regexes, same widening); app-affected itself still runs
 *                  the Python on the devbox until phase 3 retires it
 *   browser/relay  repo-level rules (one package each, no file graph yet)
 *
 * Self-contained (node: built-ins + git): it runs before any install, on
 * the Mac, the devbox and in CI. Its tests are a vitest tripwire (`pnpm
 * vitest run scripts/ci/gate-plan.tripwire.test.ts`).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageJsonInert, packageOf, selectTier } from "./affected.mjs";

export const MAP_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "gate-map.json"
);
export const REPOS = ["synap-app", "browser", "relay-app", "synap-backend"];

export function loadMap(path = MAP_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const rx = (list) => (list ?? []).map((s) => new RegExp(s));
const any = (res, f) => res.some((re) => re.test(f));
const uniqSorted = (xs) => [...new Set(xs)].sort();

/** git in `dir`: stdout, or throws with git's first stderr line. */
export function gitIn(dir) {
  return (...args) => {
    try {
      return execFileSync("git", ["-C", dir, ...args], {
        encoding: "utf8",
        maxBuffer: 256 << 20,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      const why = String(e.stderr || e.message)
        .trim()
        .split("\n")[0];
      throw new Error(`git ${args.slice(0, 2).join(" ")}: ${why}`);
    }
  };
}

const showAt = (git, rev, path) => {
  try {
    return git("show", `${rev}:${path}`);
  } catch {
    return null;
  }
};

/** Every changed path base..head, renames as delete + add (both sides count). */
export function changedFiles(git, base, head) {
  return git("diff", "--name-only", "--no-renames", base, head)
    .split("\n")
    .filter(Boolean)
    .sort();
}

/** The `Gate-Also:` values on the commits base..head, in order, de-duplicated. */
export function declaredOf(git, base, head) {
  const out = git(
    "log",
    "--format=%(trailers:key=Gate-Also,valueonly,separator=%x0a)",
    `${base}..${head}`
  );
  return [
    ...new Set(
      out
        .split("\n")
        .flatMap((l) => l.split(/[\s,]+/))
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
}

/**
 * Workspace packages at a commit, read from git: [{ dir, name, deps
 * (workspace: package names) }]. `globs` = the dirs whose children are
 * packages (app-affected.py reads packages/ only; backend reads its
 * pnpm-workspace.yaml with affected.mjs workspaceGlobs' pattern).
 */
export function workspaceAt(git, head, globs) {
  const out = [];
  for (const g of globs) {
    let dirs;
    try {
      dirs = git("ls-tree", "-d", "--name-only", head, `${g}/`)
        .split("\n")
        .filter(Boolean);
    } catch {
      continue;
    }
    for (const dir of dirs) {
      const text = showAt(git, head, `${dir}/package.json`);
      if (text === null) continue;
      let pj;
      try {
        pj = JSON.parse(text);
      } catch {
        continue;
      }
      const all = {
        ...pj.dependencies,
        ...pj.devDependencies,
        ...pj.peerDependencies,
        ...pj.optionalDependencies,
      };
      out.push({
        dir,
        name: pj.name,
        deps: Object.entries(all)
          .filter(([, v]) => String(v).startsWith("workspace:"))
          .map(([k]) => k),
      });
    }
  }
  return out.sort((a, b) => a.dir.localeCompare(b.dir));
}

/** affected.mjs workspaceGlobs' pattern, over the yaml text at head. */
export function globsOf(yaml) {
  return [...(yaml ?? "").matchAll(/^\s+-\s+"?([^"\n]+?)\/\*"?\s*$/gm)].map(
    (m) => m[1]
  );
}

/** dir → dirs that depend on it (direct), and dir → dirs it depends on. */
export function graphs(pkgs) {
  const byName = new Map(pkgs.map((p) => [p.name, p.dir]));
  const dependents = new Map(pkgs.map((p) => [p.dir, new Set()]));
  const deps = new Map(pkgs.map((p) => [p.dir, new Set()]));
  for (const p of pkgs)
    for (const n of p.deps) {
      const d = byName.get(n);
      if (d && d !== p.dir) {
        dependents.get(d).add(p.dir);
        deps.get(p.dir).add(d);
      }
    }
  return { dependents, deps };
}

/** Every node reachable from `start` along `edges` (start included). */
export function closeOver(start, edges) {
  const seen = new Set(start);
  const todo = [...start];
  while (todo.length)
    for (const n of edges.get(todo.pop()) ?? [])
      if (!seen.has(n)) {
        seen.add(n);
        todo.push(n);
      }
  return seen;
}

/**
 * The provider package dirs each consumer compiles: gate-map.json's list,
 * plus what the consumer's own configs name when its checkout is at
 * <root>/<consumer> (tsconfig*.json, package.json, two levels deep): widen
 * only.
 */
export function consumedDirs(map, consumer, provider, root) {
  const listed = map.consumers?.[consumer]?.[provider] ?? [];
  const found = new Set(listed);
  const dir = root ? join(root, consumer) : null;
  if (dir && existsSync(dir)) {
    let names = [];
    try {
      names = execFileSync("git", ["-C", dir, "ls-files"], {
        encoding: "utf8",
        maxBuffer: 64 << 20,
        stdio: ["ignore", "pipe", "ignore"],
      })
        .split("\n")
        .filter((f) =>
          /^(?:[^/]+\/){0,2}(tsconfig[^/]*\.json|package\.json)$/.test(f)
        )
        .filter((f) => !/(^|\/)node_modules\//.test(f));
    } catch {
      names = [];
    }
    const re = new RegExp(`${provider}/(packages/[A-Za-z0-9_.-]+)`, "g");
    for (const f of names) {
      let text = "";
      try {
        text = readFileSync(join(dir, f), "utf8");
      } catch {
        continue;
      }
      for (const m of text.matchAll(re)) found.add(m[1]);
    }
  }
  return found;
}

/**
 * The sibling gates a provider change reaches. `changedPkgs` = provider
 * package dirs whose files changed; `pkgs` = the provider's workspace at
 * head (a consumed package depends on others: a change to one of those
 * reaches the consumer too). `wide` = every consumer.
 */
export function consumerGates(
  map,
  provider,
  changedPkgs,
  pkgs,
  { root, wide }
) {
  const out = [];
  const why = [];
  const { deps } = graphs(pkgs);
  for (const [consumer, spec] of Object.entries(map.consumers ?? {})) {
    if (consumer.startsWith("$") || consumer === provider) continue;
    if (!spec[provider]) continue;
    if (wide) {
      out.push(...spec.gates);
      why.push(`${consumer}: every consumer (wide)`);
      continue;
    }
    const reach = closeOver(consumedDirs(map, consumer, provider, root), deps);
    const hit = [...changedPkgs].filter((d) => reach.has(d)).sort();
    if (hit.length) {
      out.push(...spec.gates);
      why.push(`${consumer} compiles ${hit.join(", ")}`);
    }
    const reads = new Set(spec.reads?.[provider] ?? []);
    const read = [...changedPkgs]
      .filter((d) => reads.has(d) && !reach.has(d))
      .sort();
    if (read.length) {
      out.push(...(spec.readGates ?? []));
      why.push(`${consumer}'s tests read ${read.join(", ")}`);
    }
  }
  return { gates: out, why };
}

/** A package.json whose diff moved only INERT_PACKAGE_KEYS (affected.mjs). */
const inertPackageJson = (git, base, head, f) =>
  /(^|\/)package\.json$/.test(f) &&
  packageJsonInert(showAt(git, base, f), showAt(git, head, f));

// ── the engines ──────────────────────────────────────────────────────────────

/** synap-app: app-affected.py's package rule, + tsc, tripwires, consumers. */
function planApp(ctx) {
  const { git, head, base, files, spec, map } = ctx;
  const TEST = new RegExp(spec.test);
  const neutral = rx(spec.neutral);
  const full = rx(spec.full);
  const pkgs = workspaceAt(git, head, ["packages"]);
  const dirs = pkgs.map((p) => p.dir);
  const present = new Set(
    git("ls-tree", "-r", "--name-only", head, "packages/", "apps/")
      .split("\n")
      .filter(Boolean)
  );
  const roots = new Set();
  const testPkgs = new Set();
  const tests = [];
  const wide = [];
  const appsHit = [];
  for (const f of files) {
    if (any(neutral, f)) continue;
    if (any(full, f) && !inertPackageJson(git, base, head, f)) {
      wide.push(`${f} (lockfile/config: every package rests on it)`);
      continue;
    }
    const pkg = packageOf(f, dirs);
    if (pkg) {
      if (TEST.test(f)) {
        if (present.has(f)) tests.push(f);
        testPkgs.add(pkg);
      } else roots.add(pkg);
      continue;
    }
    if (/^apps\//.test(f)) {
      appsHit.push(f);
      continue;
    }
    wide.push(`${f} (outside every package)`);
  }
  if (wide.length) return { wide };
  const { dependents } = graphs(pkgs);
  const closure = closeOver(roots, dependents);
  const gates = [];
  const why = [];
  const fileArgs = { changed: tests, tripwire: [] };
  if (tests.length) why.push(`${tests.length} changed test file(s)`);
  if (roots.size) {
    gates.push("app-affected");
    const n = [...present].filter(
      (f) => TEST.test(f) && [...closure].some((p) => f.startsWith(`${p}/`))
    ).length;
    why.push(
      `app-affected: ${[...roots].sort().join(", ")} + dependents = ${closure.size} package(s), ${n} test file(s) → ${n <= spec.lightMax ? "light" : "heavy"}`
    );
  }
  const typed = closeOver(new Set([...roots, ...testPkgs]), dependents);
  for (const [dir, id] of Object.entries(spec.tsc))
    if (typed.has(dir)) gates.push(id);
  const code = roots.size > 0 || tests.length > 0 || appsHit.length > 0;
  if (code) gates.push(...spec.codeAlways);
  if (roots.size || testPkgs.size) {
    // F5: the packages' tripwires read across the tree; app-affected already
    // runs the ones inside the packages it selects.
    const scope = new RegExp(spec.tripwireScope);
    fileArgs.tripwire = [...present].filter(
      (f) =>
        scope.test(f) &&
        /(\/__tripwires__\/.*|\.tripwire)\.test\.m?[jt]sx?$/.test(f) &&
        !(roots.size && [...closure].some((p) => f.startsWith(`${p}/`)))
    );
  }
  for (const a of spec.apps ?? [])
    if (appsHit.some((f) => new RegExp(a.path).test(f))) gates.push(...a.gates);
  if (appsHit.some((f) => new RegExp(spec.stories).test(f) && present.has(f)))
    gates.push("app-stories");
  if (appsHit.length)
    why.push(`apps/**: ${appsHit.length} file(s) (app-full does not run apps)`);
  const cons = consumerGates(map, "synap-app", new Set([...roots]), pkgs, ctx);
  gates.push(...cons.gates);
  why.push(...cons.why);
  return { gates, fileArgs, why };
}

/** browser, relay-app: one package each. */
function planRepo(ctx) {
  const { git, head, base, files, spec } = ctx;
  const TEST = new RegExp(spec.test);
  const neutral = rx(spec.neutral);
  const full = rx(spec.full);
  const code = rx(spec.code);
  const present = new Set(
    git("ls-tree", "-r", "--name-only", head).split("\n").filter(Boolean)
  );
  const wide = [];
  const tests = [];
  let codeChanged = false;
  for (const f of files) {
    if (any(neutral, f)) continue;
    if (any(full, f) && !inertPackageJson(git, base, head, f)) {
      wide.push(`${f} (lockfile/config/pins)`);
      continue;
    }
    if (TEST.test(f)) {
      if (present.has(f)) tests.push(f);
      codeChanged = true;
      continue;
    }
    if (any(code, f)) {
      codeChanged = true;
      continue;
    }
    wide.push(`${f} (a path the map does not know)`);
  }
  if (wide.length) return { wide };
  const gates = codeChanged ? [...spec.codeGates] : [];
  const why = codeChanged
    ? [`code changed: ${spec.codeGates.join(" + ")} (no file graph yet)`]
    : [];
  if (tests.length) why.push(`${tests.length} changed test file(s)`);
  return { gates, fileArgs: { changed: tests, tripwire: [] }, why };
}

/** synap-backend: affected.mjs classes the paths; the devbox runs consumers. */
function planBackend(ctx) {
  const { git, head, files, spec, map, graph } = ctx;
  const self = rx(spec.self);
  const globs = globsOf(showAt(git, head, "pnpm-workspace.yaml"));
  const pkgs = workspaceAt(
    git,
    head,
    globs.length ? globs : ["packages", "apps"]
  );
  const dirs = pkgs.map((p) => p.dir);
  const g = graph ?? {
    dirs,
    imports: {
      imports: new Map(),
      fileSet: new Set(),
      reads: new Map(),
      readDirs: new Map(),
      missing: new Map(),
      missingReads: new Map(),
      wholePkg: new Map(),
      configImports: new Set(),
    },
    refs: [],
    tripwires: [],
    baseline: [],
  };
  const collectionInert = files.filter((f) =>
    inertPackageJson(git, ctx.base, head, f)
  );
  const tier = selectTier(files, g, { collectionInert });
  const selfHit = files.filter((f) => any(self, f));
  const elsewhere = [
    `${spec.elsewhere}: affected.mjs ${tier.scope}${tier.scope === "selected" && graph ? ` (${tier.tests.length} test files)` : ""}`,
  ];
  if (selfHit.length || tier.scope === "full")
    return {
      wide: selfHit.length
        ? selfHit.map((f) => `${f} (the planner itself)`)
        : tier.why,
      elsewhere,
    };
  const changedPkgs = new Set(
    files.map((f) => packageOf(f, dirs)).filter(Boolean)
  );
  const cons = consumerGates(map, "synap-backend", changedPkgs, pkgs, ctx);
  return {
    gates: cons.gates,
    fileArgs: { changed: [], tripwire: [] },
    why: cons.why.length
      ? cons.why
      : ["no package a sibling repo compiles changed"],
    elsewhere,
  };
}

const ENGINES = {
  "app-packages": planApp,
  repo: planRepo,
  backend: planBackend,
};

/** `Gate-Also:` values → { gates, files, ignored } (F4: they only add). */
function declared(ctx, values) {
  const { git, head, spec, map } = ctx;
  const known = new Set(Object.values(map.repos).flatMap((r) => r.ids ?? []));
  const gates = [];
  const files = [];
  const ignored = [];
  for (const v of values) {
    if (!v.includes("/") && !/\.(test|spec)\./.test(v)) {
      (known.has(v) ? gates : ignored).push(v);
      continue;
    }
    const p = v.replace(/^\.\//, "").replace(/\/$/, "");
    let ok = false;
    try {
      git("cat-file", "-e", `${head}:${p}`);
      ok = true;
    } catch {
      ok = false;
    }
    (ok ? files : ignored).push(ok ? p : `${v} (not at ${head.slice(0, 9)})`);
  }
  if (files.length && !spec.fileGate) ignored.push(...files.splice(0));
  return { gates, files, ignored };
}

/**
 * The plan for one repo at head. Never throws for a readable repo: an
 * engine error plans wide (F3).
 */
export function plan({
  repo,
  dir,
  head = "HEAD",
  base,
  root,
  map = loadMap(),
  graph = null,
}) {
  const spec = map.repos[repo];
  if (!spec)
    throw new Error(`unknown repo ${repo}: one of ${REPOS.join(", ")}`);
  const git = gitIn(dir);
  const headSha = git("rev-parse", `${head}^{commit}`).trim();
  const baseSha = (
    base
      ? git("rev-parse", `${base}^{commit}`)
      : git("merge-base", headSha, "origin/main")
  ).trim();
  const ctx = {
    repo,
    git,
    head: headSha,
    base: baseSha,
    spec,
    map,
    root,
    graph,
  };
  let files = [];
  let r;
  let error = null;
  try {
    files = changedFiles(git, baseSha, headSha);
    r = ENGINES[spec.engine](Object.assign(ctx, { files }));
  } catch (e) {
    error = String(e.message || e).slice(0, 300);
    r = { wide: [`planner error: ${error}`] };
  }
  let decl = { gates: [], files: [], ignored: [] };
  try {
    decl = declared(ctx, declaredOf(git, baseSha, headSha));
  } catch (e) {
    decl.ignored.push(
      `trailers unreadable: ${String(e.message).slice(0, 120)}`
    );
  }
  const isWide = Boolean(r.wide?.length);
  let ids;
  let fileArgs = { changed: [], tripwire: [] };
  const why = [];
  if (isWide) {
    // the repo's wide set + every sibling that compiles it (F1-F3)
    const cons = consumerGates(map, repo, new Set(), [], { root, wide: true });
    ids = [...spec.wide, ...cons.gates];
    why.push(
      `wide: ${r.wide.slice(0, 3).join("; ")}${r.wide.length > 3 ? `; +${r.wide.length - 3} more` : ""}`
    );
  } else {
    ids = [...r.gates];
    fileArgs = r.fileArgs;
    why.push(...r.why);
  }
  ids.push(...decl.gates);
  const declaredFiles = decl.files;
  if (declaredFiles.length)
    why.push(`Gate-Also: ${declaredFiles.length} path(s)`);
  if (decl.gates.length) why.push(`Gate-Also: ${decl.gates.join(" ")}`);
  const fileList = uniqSorted([
    ...fileArgs.changed,
    ...fileArgs.tripwire,
    ...declaredFiles,
  ]);
  const elsewhere =
    r.elsewhere ??
    (spec.elsewhere
      ? [`${spec.elsewhere}: affected.mjs full (planner error)`]
      : []);
  // F7: never empty
  if (ids.length === 0 && fileList.length === 0 && elsewhere.length === 0) {
    ids.push(...spec.minimum);
    why.push(`minimum: ${spec.minimum.join(" ")} (nothing else to run)`);
  }
  const gateIds = uniqSorted(ids.filter((g) => g !== spec.fileGate));
  const calls = [
    ...(fileList.length && spec.fileGate
      ? [`${spec.fileGate} ${fileList.join(" ")}`]
      : []),
    ...gateIds,
  ];
  return {
    repo,
    base: baseSha,
    head: headSha,
    files: files.length,
    gates: calls,
    ids: uniqSorted([...(fileList.length ? [spec.fileGate] : []), ...gateIds]),
    fileArgs: {
      gate: spec.fileGate,
      changed: uniqSorted(fileArgs.changed),
      tripwire: uniqSorted(fileArgs.tripwire),
      declared: uniqSorted(declaredFiles),
    },
    elsewhere,
    wide: isWide,
    why,
    declared: {
      added: [...decl.gates, ...declaredFiles],
      ignored: decl.ignored,
    },
    error,
  };
}

// ── PLAN-vs-ASK ──────────────────────────────────────────────────────────────

/** "gate a b" strings → [{ id, paths }]. */
export function parseCalls(calls) {
  return calls
    .flatMap((c) => String(c).split(/\n/))
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => {
      const [id, ...paths] = c.split(/\s+/);
      return { id, paths };
    });
}

/**
 * Does the ask answer the plan? → { covered, missing: ["gate" | "gate(k of n
 * files)"] }. A planned gate is answered by the same id, or by an asked gate
 * gate-map.json "covers" lists; a planned *-file test by an asked path equal
 * to it or a folder above it, or by a gate that covers that file kind.
 */
export function coverage(p, askCalls, map = loadMap()) {
  const ask = parseCalls(askCalls);
  const covers = map.covers ?? {};
  const answered = new Set();
  for (const a of ask) {
    answered.add(a.id);
    for (const c of covers[a.id] ?? []) answered.add(c);
  }
  // the touched gates' "changed" covers only the changed test files
  const missing = [];
  for (const id of p.ids) {
    if (id === p.fileArgs.gate) continue;
    if (!answered.has(id)) missing.push(id);
  }
  const fg = p.fileArgs.gate;
  if (fg) {
    const all = answered.has(`${fg}:files`);
    const changedOk = answered.has(`${fg}:changed`);
    const asked = ask.filter((a) => a.id === fg).flatMap((a) => a.paths);
    const hit = (f) =>
      all ||
      asked.some((q) => {
        const x = q.replace(/^\.\//, "").replace(/\/$/, "");
        return f === x || f.startsWith(`${x}/`);
      });
    const want = uniqSorted([
      ...p.fileArgs.changed,
      ...p.fileArgs.tripwire,
      ...p.fileArgs.declared,
    ]);
    const changed = new Set(p.fileArgs.changed);
    const miss = want.filter((f) => !hit(f) && !(changedOk && changed.has(f)));
    if (miss.length)
      missing.push(`${fg}(${miss.length} of ${want.length} files)`);
  }
  return { covered: missing.length === 0, missing };
}

/** The two summary lines gate.sh writes (shadow). */
export function planLines(p, cov, { source = "" } = {}) {
  const files = p.fileArgs.gate
    ? [
        p.fileArgs.changed.length && `changed=${p.fileArgs.changed.length}`,
        p.fileArgs.tripwire.length && `tripwire=${p.fileArgs.tripwire.length}`,
        p.fileArgs.declared.length && `declared=${p.fileArgs.declared.length}`,
      ].filter(Boolean)
    : [];
  const parts = [
    `PLAN ${p.ids.join(" ") || "(none on the devbox)"}`,
    files.length ? `${p.fileArgs.gate}: ${files.join(" ")}` : null,
    p.elsewhere.length ? `elsewhere: ${p.elsewhere.join("; ")}` : null,
    `wide: ${p.wide ? "yes" : "no"}`,
    `why: ${p.why.join("; ")}`,
    p.declared.ignored.length
      ? `Gate-Also ignored: ${p.declared.ignored.join(" ")}`
      : null,
    source ? `planner: ${source}` : null,
  ].filter(Boolean);
  const line1 = parts.join(" · ").replace(/\s+/g, " ").slice(0, 600);
  const line2 = cov
    ? `PLAN-vs-ASK ${cov.covered ? "covered" : `missing ${cov.missing.join(" ")}`}`
    : null;
  return [line1, line2].filter(Boolean);
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const o = { ask: [], format: "json" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    if (a === "--repo") o.repo = v();
    else if (a === "--dir") o.dir = v();
    else if (a === "--head") o.head = v();
    else if (a === "--base") o.base = v();
    else if (a === "--root") o.root = v();
    else if (a === "--ask") o.ask.push(v());
    else if (a === "--format") o.format = v();
    else if (a === "--source") o.source = v();
    else if (a === "--graph") o.graph = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.repo || !o.dir) throw new Error("--repo and --dir are required");
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const map = loadMap();
  let graph = null;
  if (o.graph && o.repo === "synap-backend") {
    // affected.mjs's own graph, from a checkout AT head only (it reads files)
    const git = gitIn(o.dir);
    const at = git("rev-parse", "HEAD").trim();
    const want = git("rev-parse", `${o.head ?? "HEAD"}^{commit}`).trim();
    if (at === want) {
      const { loadGraph } = await import("./affected.mjs");
      const { isTripwire } = await import("../tripwire-discovery.mjs");
      graph = loadGraph(o.dir, isTripwire);
    }
  }
  const p = plan({ ...o, map, graph });
  const cov = o.ask.length ? coverage(p, o.ask, map) : null;
  if (o.format === "lines")
    process.stdout.write(`${planLines(p, cov, o).join("\n")}\n`);
  else
    process.stdout.write(
      `${JSON.stringify({ ...p, coverage: cov }, null, 2)}\n`
    );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main().catch((e) => {
    process.stderr.write(`gate-plan: ${e.message}\n`);
    process.exit(2);
  });
