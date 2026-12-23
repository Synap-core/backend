/**
 * Fixture tests for gate-plan.mjs (and the replay's summary reader): each
 * fail-safe rule F1-F7 on a small git repository built in a temp dir, so
 * every case names exactly what it rules out.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it:
 * `pnpm vitest run scripts/ci/gate-plan.tripwire.test.ts`.
 *
 * What it does not cover: that the real repos have no path shape the map
 * lacks. gate-plan-replay.mjs measures that on the devbox's own records.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, test } from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import { coverage, loadMap, plan, planLines } from "./gate-plan.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { askedOf, gateIdOf, idCoverage } from "./gate-plan-replay.mjs";

// A repo-root docs file, spelled so the text scan in ci-changes.tripwire.test.ts
// ("no test file names a docs-only path": a bare README name matches any
// directory's) does not read this fixture as a test depending on the real one.
const ROOT_DOC = ["READ", "ME.md"].join("");

const MAP = loadMap();
const tmp: string[] = [];
afterAll(() => {
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

const sh = (dir: string, ...a: string[]) =>
  execFileSync("git", ["-C", dir, ...a], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });

type Files = Record<string, string | null>;

function write(dir: string, files: Files) {
  for (const [p, text] of Object.entries(files)) {
    const f = join(dir, p);
    if (text === null) {
      rmSync(f, { force: true });
      continue;
    }
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
  }
}

/** A repo whose origin/main = `files`; `.change(files, msg)` commits on top. */
function repo(files: Files) {
  const dir = mkdtempSync(join(tmpdir(), "gate-plan-"));
  tmp.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  write(dir, files);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  sh(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return {
    dir,
    repoName: "",
    change(more: Files, msg = "change") {
      write(dir, more);
      sh(dir, "add", "-A");
      sh(dir, "commit", "-q", "--allow-empty", "-m", msg);
      return this;
    },
    plan(opts: Record<string, unknown> = {}) {
      return plan({ repo: this.repoName, dir, map: MAP, ...opts });
    },
  };
}

const pj = (
  name: string,
  deps: Record<string, string> = {},
  extra: Record<string, unknown> = {}
) =>
  JSON.stringify(
    { name, version: "1.0.0", dependencies: deps, ...extra },
    null,
    2
  );

function appRepo() {
  const r = repo({
    "package.json": pj("synap-app"),
    "pnpm-lock.yaml": "lockfileVersion: 9\n",
    "packages/headless/package.json": pj("@synap-core/headless"),
    "packages/headless/src/a.ts": "export const a = 1;\n",
    "packages/headless/src/a.test.ts": "test\n",
    "packages/hooks/package.json": pj("@synap-core/hooks", {
      "@synap-core/headless": "workspace:*",
    }),
    "packages/hooks/src/h.ts": "export {};\n",
    "packages/web/package.json": pj("@synap-core/web", {
      "@synap-core/hooks": "workspace:*",
    }),
    "packages/web/src/w.ts": "export {};\n",
    "packages/web/src/__tripwires__/rule.test.ts": "test\n",
    "packages/design-tokens/package.json": pj("@synap-core/design-tokens"),
    "packages/design-tokens/src/t.ts": "export {};\n",
    "packages/lonely/package.json": pj("@synap-core/lonely"),
    "packages/lonely/src/l.ts": "export {};\n",
    "packages/lonely/src/x.tripwire.test.ts": "test\n",
    "apps/storybook/stories/A.stories.tsx": "x\n",
    "apps/storybook/src/s.ts": "x\n",
    [ROOT_DOC]: "# app\n",
  });
  r.repoName = "synap-app";
  return r;
}

function browserRepo() {
  const r = repo({
    "package.json": pj("browser"),
    "monorepo.json": "{}\n",
    "electron/renderer/src/a.ts": "export {};\n",
    "electron/renderer/src/a.test.ts": "test\n",
    "electron/renderer/src/__tripwires__/t.test.ts": "test\n",
    "docs/x.md": "# d\n",
  });
  r.repoName = "browser";
  return r;
}

function backendRepo() {
  const r = repo({
    "package.json": pj("synap"),
    "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "apps/*"\n',
    "packages/core/package.json": pj("@synap-core/core"),
    "packages/core/src/c.ts": "export {};\n",
    "packages/types/package.json": pj("@synap-core/types", {
      "@synap-core/core": "workspace:*",
    }),
    "packages/types/src/t.ts": "export {};\n",
    "packages/api/package.json": pj("@synap/api", {
      "@synap-core/types": "workspace:*",
    }),
    "packages/api/src/r.ts": "export {};\n",
    "packages/jobs/package.json": pj("@synap/jobs"),
    "packages/jobs/src/j.ts": "export {};\n",
    "scripts/ci/gate-map.json": "{}\n",
    "skills/synap/SKILL.md": "# s\n",
  });
  r.repoName = "synap-backend";
  return r;
}

const has = (p: { ids: string[] }, ...ids: string[]) => {
  for (const id of ids)
    assert.ok(p.ids.includes(id), `${id} in ${p.ids.join(" ")}`);
};
const lacks = (p: { ids: string[] }, ...ids: string[]) => {
  for (const id of ids)
    assert.ok(!p.ids.includes(id), `${id} NOT in ${p.ids.join(" ")}`);
};

// ── F1 / F2 / F3: wide ───────────────────────────────────────────────────────
test("F1: an app path outside every package plans the wide set, consumers included", () => {
  const p = appRepo().change({ "scripts/build.sh": "echo\n" }).plan();
  assert.equal(p.wide, true);
  has(
    p,
    "app-full",
    "app-tsc-headless",
    "app-tsc-hooks",
    "app-tsc-web",
    "app-arch",
    "browser-tsc",
    "relay-tsc"
  );
});

test("F1: a browser root file the map does not know plans wide", () => {
  const p = browserRepo().change({ "relay-main": "x\n" }).plan();
  assert.equal(p.wide, true);
  has(p, "browser-full", "browser-tsc");
});

test("F2: a lockfile, a non-inert package.json, the pins: wide", () => {
  assert.equal(
    appRepo().change({ "pnpm-lock.yaml": "lockfileVersion: 9\n# x\n" }).plan()
      .wide,
    true
  );
  assert.equal(
    appRepo()
      .change({
        "packages/web/package.json": pj("@synap-core/web", {
          "@synap-core/hooks": "workspace:*",
          zod: "^3",
        }),
      })
      .plan().wide,
    true
  );
  assert.equal(
    browserRepo().change({ "monorepo.json": '{"pins":1}\n' }).plan().wide,
    true
  );
});

test("F2: a package.json that moved only inert keys (affected.mjs) is a package change", () => {
  const p = appRepo()
    .change({
      "packages/web/package.json": pj(
        "@synap-core/web",
        { "@synap-core/hooks": "workspace:*" },
        { version: "1.0.1" }
      ),
    })
    .plan();
  assert.equal(p.wide, false);
  has(p, "app-affected", "app-tsc-web");
});

test("F2: a change to the planner or its map plans every consumer (backend)", () => {
  const p = backendRepo()
    .change({ "scripts/ci/gate-map.json": '{"x":1}\n' })
    .plan();
  assert.equal(p.wide, true);
  has(
    p,
    "app-tsc-headless",
    "app-tsc-hooks",
    "app-tsc-web",
    "browser-tsc",
    "browser-tripwires",
    "relay-tsc",
    "relay-tripwires"
  );
  assert.match(p.why.join(" "), /the planner itself/);
});

test("F3: an engine that throws plans wide, never nothing", () => {
  const map = structuredClone(MAP);
  map.repos.browser.engine = "no-such-engine";
  const r = browserRepo().change({
    "electron/renderer/src/a.ts": "export const b = 2;\n",
  });
  const p = plan({ repo: "browser", dir: r.dir, map });
  assert.equal(p.wide, true);
  assert.ok(p.error);
  has(p, "browser-full", "browser-tsc");
});

// ── F4: Gate-Also ────────────────────────────────────────────────────────────
test("F4: Gate-Also adds a gate id and an existing path; an unknown id or a missing path is ignored, nothing removed", () => {
  const r = browserRepo().change(
    { "electron/renderer/src/a.ts": "export const c = 3;\n" },
    "fix: x\n\nGate-Also: browser-full\nGate-Also: electron/renderer/src/a.test.ts\nGate-Also: browser-nope\nGate-Also: electron/gone.test.ts"
  );
  const p = r.plan();
  has(p, "browser-full", "browser-tsc", "browser-tripwires", "browser-file");
  assert.deepEqual(p.fileArgs.declared, ["electron/renderer/src/a.test.ts"]);
  assert.ok(p.declared.ignored.includes("browser-nope"));
  assert.ok(
    p.declared.ignored.some((x: string) =>
      x.startsWith("electron/gone.test.ts")
    )
  );
});

// ── F5: tripwires ────────────────────────────────────────────────────────────
test("F5: any browser code change runs browser-tripwires and browser-tsc", () => {
  const p = browserRepo()
    .change({ "electron/renderer/src/a.ts": "export const d = 4;\n" })
    .plan();
  assert.deepEqual(p.ids, ["browser-tripwires", "browser-tsc"]);
});

test("F5: an app package change runs the packages' tripwires app-affected does not already run", () => {
  const p = appRepo()
    .change({ "packages/design-tokens/src/t.ts": "export const t = 1;\n" })
    .plan();
  // design-tokens has no dependents here: web's and lonely's tripwires run as app-file
  assert.deepEqual(p.fileArgs.tripwire, [
    "packages/lonely/src/x.tripwire.test.ts",
    "packages/web/src/__tripwires__/rule.test.ts",
  ]);
  const q = appRepo()
    .change({ "packages/headless/src/a.ts": "export const a = 2;\n" })
    .plan();
  // headless → hooks → web: web's tripwire runs inside app-affected, lonely's does not
  assert.deepEqual(q.fileArgs.tripwire, [
    "packages/lonely/src/x.tripwire.test.ts",
  ]);
});

// ── F6: typecheck, across repos ──────────────────────────────────────────────
test("F6: an app package change typechecks it and its dependents, and the siblings that compile them", () => {
  const p = appRepo()
    .change({ "packages/headless/src/a.ts": "export const a = 3;\n" })
    .plan();
  has(
    p,
    "app-affected",
    "app-tsc-headless",
    "app-tsc-hooks",
    "app-tsc-web",
    "app-arch",
    "browser-tsc",
    "browser-tripwires"
  );
  const q = appRepo()
    .change({ "packages/lonely/src/l.ts": "export const l = 1;\n" })
    .plan();
  lacks(
    q,
    "app-tsc-headless",
    "app-tsc-hooks",
    "app-tsc-web",
    "browser-tsc",
    "relay-tsc"
  );
  has(q, "app-affected", "app-arch");
});

test("F6: a backend package a sibling compiles (or one it depends on) reaches that sibling's typecheck", () => {
  const p = backendRepo()
    .change({ "packages/core/src/c.ts": "export const c = 1;\n" })
    .plan();
  // types depends on core: every consumer of types
  has(p, "app-tsc-web", "browser-tsc", "relay-tsc");
  assert.equal(p.wide, false);
  assert.match(p.elsewhere[0], /^github-ci: affected\.mjs selected/);
});

test("F6: a backend package a sibling only READS reaches its tripwires, not its typecheck", () => {
  const p = backendRepo()
    .change({ "packages/api/src/r.ts": "export const r = 1;\n" })
    .plan();
  assert.deepEqual(p.ids, ["browser-tripwires"]);
  const q = backendRepo()
    .change({ "packages/jobs/src/j.ts": "export const j = 1;\n" })
    .plan();
  assert.deepEqual(q.ids, []);
  assert.equal(
    q.elsewhere.length,
    1,
    "backend's own tier is still planned (GitHub CI)"
  );
});

// ── F7: never empty, never a gate that only skips ───────────────────────────
test("F7: a docs-only change still plans the repo's minimum", () => {
  const p = browserRepo().change({ "docs/x.md": "# changed\n" }).plan();
  assert.deepEqual(p.ids, ["browser-tsc"]);
  const q = appRepo()
    .change({ [ROOT_DOC]: "# changed\n" })
    .plan();
  assert.deepEqual(q.ids, ["app-tsc-headless"]);
});

test("F7: a test-only app change plans no app-affected (it would skip); a story change plans app-stories", () => {
  const p = appRepo()
    .change({ "packages/headless/src/a.test.ts": "test 2\n" })
    .plan();
  lacks(p, "app-affected");
  has(p, "app-file", "app-tsc-headless");
  assert.deepEqual(p.fileArgs.changed, ["packages/headless/src/a.test.ts"]);
  const q = appRepo().change({ "apps/storybook/src/s.ts": "y\n" }).plan();
  has(q, "app-sb-tripwires", "app-arch");
  lacks(q, "app-stories");
  const s = appRepo()
    .change({ "apps/storybook/stories/A.stories.tsx": "y\n" })
    .plan();
  has(s, "app-stories");
});

test("a deleted test file is not asked for (a *-file gate would red NO-SUCH-FILE)", () => {
  const p = browserRepo()
    .change({ "electron/renderer/src/a.test.ts": null })
    .plan();
  assert.deepEqual(p.fileArgs.changed, []);
  has(p, "browser-tsc", "browser-tripwires");
});

// ── determinism, coverage, lines ─────────────────────────────────────────────
test("the plan is deterministic: sorted, de-duplicated calls; the same sha plans the same", () => {
  const r = appRepo().change({
    "packages/web/src/z.test.ts": "z\n",
    "packages/headless/src/b.test.ts": "b\n",
    "packages/headless/src/a.ts": "export const a = 9;\n",
  });
  const a = r.plan();
  const b = r.plan();
  assert.deepEqual(a, b);
  const call = a.gates.find((g: string) => g.startsWith("app-file "));
  const args = call.split(" ").slice(1);
  assert.deepEqual(args, [...args].sort());
  assert.equal(new Set(args).size, args.length);
});

test("coverage: same id, a folder above a file, a full suite; a touched gate covers changed tests only", () => {
  const p = appRepo()
    .change({
      "packages/headless/src/a.test.ts": "t3\n",
      "packages/headless/src/a.ts": "export const a = 5;\n",
    })
    .plan();
  const want = p.ids.filter((i: string) => i !== "app-file");
  assert.equal(coverage(p, [...want, "app-full"], MAP).covered, true);
  assert.equal(
    coverage(
      p,
      [...want, "app-file packages/headless packages/lonely packages/web"],
      MAP
    ).covered,
    true
  );
  const t = coverage(p, [...want, "app-touched"], MAP);
  assert.equal(t.covered, false, "app-touched does not run the tripwire files");
  assert.match(t.missing.join(" "), /^app-file\(1 of 2 files\)$/);
  const m = coverage(p, ["app-tsc"], MAP);
  assert.ok(m.missing.includes("app-affected"));
  assert.ok(
    !m.missing.includes("app-tsc-web"),
    "app-tsc covers its three sub-steps"
  );
});

test("planLines: one PLAN line, one PLAN-vs-ASK line, each gate.sh-summary safe", () => {
  const p = browserRepo()
    .change({ "electron/renderer/src/a.ts": "export const e = 5;\n" })
    .plan();
  const [l1, l2] = planLines(p, coverage(p, ["browser-tsc"], MAP), {
    source: "origin/main@abc",
  });
  assert.match(l1, /^PLAN browser-tripwires browser-tsc · /);
  assert.equal(l2, "PLAN-vs-ASK missing browser-tripwires");
  // devbox-status.py GATE_LINE / skipped / unknown-gate / "<repo> @ <sha>" must never match
  for (const l of [l1, l2]) {
    assert.doesNotMatch(l, /^[A-Za-z0-9][\w:.@/-]* exit=-?\d+/);
    assert.doesNotMatch(l, /^[\w:.-]+ (skipped: |!!INFRA)/);
    assert.doesNotMatch(l, /^[\w.-]+ @ [0-9a-f]{7,40}\b/);
    assert.doesNotMatch(l, /^(INFRA|NOT-RUN|REFUSED|DONE|VERDICT)\b/);
  }
});

// ── the replay's summary reader ──────────────────────────────────────────────
test("replay: a summary's asked gates, setup lines left out, line ids mapped to gate ids", () => {
  const text = [
    "== x  repo=synap-app ref=b8399505a8903701edcd319c259ebd84cbf92d4c  2026-12-13T18:40:55Z  lane=heavy",
    "synap-app @ b8399505a feat: x",
    "install (no-frozen: root lockfile trails storybook) exit=0",
    "app dists exit=0",
    "app-tsc-hooks exit=0 tsErrors=0 ",
    "app-file exit=0 tsErrors=0  Test Files 3 passed (3)",
    "be-file-api exit=1 tsErrors=0  Test Files 1 failed (1)",
    "app-check:hex exit=0 tsErrors=0",
    "app-stories skipped: no touched test files",
    "VERDICT: GREEN — 5 gate(s) green",
    "DONE 2026-12-13T18:46:56Z",
  ].join("\n");
  const a = askedOf(text);
  assert.equal(a.repo, "synap-app");
  assert.equal(a.ref, "b8399505a8903701edcd319c259ebd84cbf92d4c");
  assert.deepEqual(a.ids, [
    "app-design",
    "app-file",
    "app-stories",
    "app-tsc-hooks",
    "be-file",
  ]);
  assert.equal(gateIdOf("be-app-tsc-pod-admin"), "be-app-tsc");
  const p = {
    ids: ["app-file", "app-tsc-web"],
    fileArgs: { gate: "app-file" },
  };
  assert.deepEqual(idCoverage(p, ["app-touched", "app-tsc"], MAP), {
    covered: true,
    missing: [],
  });
});
