/**
 * THE MERGE QUEUE'S DELTA MODE (scripts/ci/queue-delta.mjs): off, an entry runs
 * the whole Full suite as before; on, it may run a selection, and only when the
 * main delta is readable, small and off the shared roots. The last block runs
 * ci-changes.mjs itself on a fixture repository with GitHub stubbed, so the
 * switch, the git reads and `redAtBase` are proven where CI uses them.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  COMMITTED_PLAN,
  ROOT_FULL,
  TEST_FILE,
  loadGraph,
  selectTier,
  suiteDirs,
  // @ts-expect-error — plain ESM script, no declarations
} from "./affected.mjs";
import {
  QUEUE_MAX_SHARDS,
  QUEUE_REUSE_CHECKS,
  decide,
  newFailuresInLog,
  queueFull,
  withPlan,
  // @ts-expect-error — plain ESM script, no declarations
} from "../ci-changes.mjs";
import {
  DELTA_MAX_FILES,
  DELTA_MAX_SHARE,
  deltaOn,
  deltaTier,
  fullReason,
  mainDelta,
  // @ts-expect-error — plain ESM script, no declarations
} from "./queue-delta.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { VOUCHING_SCOPES } from "./queue-verdict.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { loadShardPlan, ownerDir } from "../test-ratchet-shards.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { isTripwire } from "../tripwire-discovery.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const graph = loadGraph(REPO, isTripwire);
const SUITES: string[] = suiteDirs(REPO);
const everyTest = (graph.imports.files as string[]).filter((f) =>
  TEST_FILE.test(f)
);
const countByDir: Record<string, number> = {};
for (const f of everyTest)
  countByDir[ownerDir(f)] = (countByDir[ownerDir(f)] ?? 0) + 1;
const shardPlan = loadShardPlan();
// ci-changes.mjs tierOfCheckout's composition, on this checkout's graph.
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

// A plain test file of a package: changing it reaches itself and little else.
const plainTest = (dir: string) => {
  const f = everyTest.find(
    (x) => x.startsWith(`${dir}/`) && !isTripwire(x) && SUITES.includes(dir)
  );
  if (!f) throw new Error(`no plain test under ${dir}`);
  return f;
};
const PR_FILE = plainTest("packages/storage");
const MAIN_FILE = plainTest("packages/search");

const M0 = "a".repeat(40);
const M1 = "b".repeat(40);
const deltaOfFiles = (files: string[]) => ({
  runId: 900,
  provenBase: M0,
  landsOn: M1,
  files,
});
const entry = (delta?: object, files: string[] | null = [PR_FILE]) =>
  decide({
    event: "merge_group",
    headRef: "",
    draft: false,
    files,
    siblingTests: () => [],
    tier,
    queue: {
      pr: 7,
      headSha: "c".repeat(40),
      suitesPassed: true,
      reuse: null,
      ...(delta ? { delta, deltaTier: tier } : {}),
    },
  });

describe("queue delta: the selection", () => {
  it("a small unrelated delta: the PR's tests, the delta's tests and every tripwire, not the full suite", () => {
    const d = entry(deltaOfFiles([MAIN_FILE]));
    expect([d.gate, d.suites, d.scope, d.e2e], d.reason).toEqual([
      true,
      true,
      "selected",
      false,
    ]);
    expect(d.selection.tests).toEqual(
      expect.arrayContaining([PR_FILE, MAIN_FILE, ...graph.tripwires])
    );
    expect(d.selection.tests.length).toBeLessThan(everyTest.length);
    expect(d.reason).toContain("the selected tier");
    expect(d.reason).toContain("PR run 900 was all green on main at aaaaaaaaa");
    // Main runs the whole suite itself after such an entry.
    expect(VOUCHING_SCOPES).not.toContain(d.scope);
  });

  it("two changes that meet in one test: it runs, whichever side is the PR (#1466 + #1460)", () => {
    // The union is the point: the PR's own selection alone misses the other
    // side's tests.
    expect(tier([PR_FILE]).selection.tests).not.toContain(MAIN_FILE);
    for (const [pr, main] of [
      [PR_FILE, MAIN_FILE],
      [MAIN_FILE, PR_FILE],
    ]) {
      const d = entry(deltaOfFiles([main]), [pr]);
      expect(d.scope, d.reason).toBe("selected");
      const union = new Set([
        ...tier([pr]).selection.tests,
        ...tier([main]).selection.tests,
      ]);
      expect(d.selection.tests).toEqual(expect.arrayContaining([...union]));
    }
  });

  it.each([
    "pnpm-lock.yaml",
    "package.json",
    "tsconfig.json",
    "packages/auth/package.json",
    "packages/database/migrations/0400_x.sql",
    "packages/types/src/index.ts",
    "packages/database/src/index.ts",
    "packages/core/src/index.ts",
    "scripts/ci-changes.mjs",
    "scripts/ci/queue-delta.mjs",
    "scripts/ci/merge-bot.mjs",
    "scripts/test-ratchet-baseline.txt",
    ".github/workflows/ci.yml",
    "sibling-pins.json",
  ])("a delta touching the shared root %s: the full suite", (root) => {
    const d = entry(deltaOfFiles([MAIN_FILE, root]));
    const today = entry();
    expect(d.scope, d.reason).toBe("full");
    // The very plan of today, with the reason added.
    expect(d.selection).toEqual(today.selection);
    expect(d.reason).toContain("queue delta: not narrowed");
    expect(d.reason).toContain(root);
  });

  it("a large delta, or a selection near the full suite's cost: the full suite", () => {
    const many = Array.from(
      { length: DELTA_MAX_FILES + 1 },
      (_, i) => `packages/search/src/x${i}.ts`
    );
    expect(fullReason(many.slice(1))).toBeNull();
    expect(fullReason(many)).toContain(`more than ${DELTA_MAX_FILES}`);
    expect(entry(deltaOfFiles(many)).scope).toBe("full");

    const costing = (s: number) =>
      deltaTier({
        files: ["a"],
        delta: deltaOfFiles(["b"]),
        tier: () => ({
          scope: "selected",
          why: [],
          selection: { predictedSeconds: [s] },
        }),
        full: { selection: { predictedSeconds: [600, 400] } },
      });
    expect(costing(1000 * DELTA_MAX_SHARE - 1).tier.scope).toBe("selected");
    expect(costing(1000 * DELTA_MAX_SHARE).why).toContain(
      "70% of the full suite"
    );
  });

  it("a PR that needs the full suite itself, or no graph: the full suite", () => {
    const root = entry(deltaOfFiles([MAIN_FILE]), ["pnpm-lock.yaml"]);
    expect([root.scope, root.selection]).toEqual(["full", null]);
    const blind = deltaTier({
      files: [PR_FILE],
      delta: deltaOfFiles([MAIN_FILE]),
      tier: null,
      full: tier([PR_FILE], { queue: true }),
    });
    expect(blind.why).toContain("graph could not be read");
  });

  it("no usable proof: the full suite, and the reason says why", () => {
    const d = entry({ why: "no single all-green run of the PR to build on" });
    expect(d.scope).toBe("full");
    expect(d.selection).toEqual(entry().selection);
    expect(d.reason).toContain("not narrowed, no single all-green run");
  });

  it("the docs-only and unknown-diff rules come first, unchanged", () => {
    const delta = deltaOfFiles([MAIN_FILE]);
    const docs = ["docs/guides/x.md"];
    expect(entry(delta, docs)).toEqual(entry(undefined, docs));
    expect(entry(delta, null)).toEqual(entry(undefined, null));
  });

  it("the mode's own code is judged by the full suite on the committed plan", () => {
    for (const list of [ROOT_FULL, COMMITTED_PLAN])
      expect(
        list.some((re: RegExp) => re.test("scripts/ci/queue-delta.mjs"))
      ).toBe(true);
  });
});

// ── a repository shaped like the queue's ─────────────────────────────────────
//   base ── main1 ──────── entry (merge of main1 and pr)
//      └── pr
const tmp = mkdtempSync(join(tmpdir(), "queue-delta-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const repo = join(tmp, "repo");
mkdirSync(repo);
const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
  ).trim();
const commit = (path: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), `// ${path}\n`);
  git("add", "-A");
  git("-c", "commit.gpgsign=false", "commit", "-q", "-m", path);
  return git("rev-parse", "HEAD");
};
git("init", "-q", "-b", "main");
const base = commit("README.md");
git("checkout", "-q", "-b", "pr");
const prHead = commit(PR_FILE);
git("checkout", "-q", "main");
const main1 = commit(MAIN_FILE);
git("-c", "commit.gpgsign=false", "merge", "-q", "--no-ff", "-m", "e", "pr");
const queueSha = git("rev-parse", "HEAD");
const proven = {
  runId: 900,
  testedScope: "selected",
  testedParents: [base, prHead],
};
const deltaWith = (over: object = {}) =>
  mainDelta({ proven, headSha: prHead, queueSha, cwd: repo, ...over });

describe("queue delta: the main delta, from git", () => {
  it("is what main gained since the base the PR's run tested", () => {
    expect(deltaWith()).toEqual({
      runId: 900,
      provenBase: base,
      landsOn: main1,
      files: [MAIN_FILE],
    });
  });

  it.each([
    ["no all-green run", { proven: null }],
    ["a docs-only run", { proven: { ...proven, testedScope: "none" } }],
    ["a run naming no tier", { proven: { ...proven, testedScope: null } }],
    [
      "a run of an older head",
      { proven: { ...proven, testedParents: [base, base] } },
    ],
    [
      "a run that tested no merge",
      { proven: { ...proven, testedParents: [base] } },
    ],
    [
      "a proven base main does not have",
      { proven: { ...proven, testedParents: ["f".repeat(40), prHead] } },
    ],
    [
      "a proven base off main",
      { proven: { ...proven, testedParents: [queueSha, prHead] } },
    ],
    ["a queue commit that is no merge", { queueSha: main1 }],
    ["an unreadable queue commit", { queueSha: "f".repeat(40) }],
  ])("%s: no delta, with the reason", (_label, over) => {
    const d = deltaWith(over);
    expect(d.files).toBeUndefined();
    expect(d.why).toBeTruthy();
  });
});

describe("queue delta: ci-changes.mjs, as CI runs it", () => {
  const LOG = join(
    REPO,
    "scripts/ci/__fixtures__/red-main-40797830929/full-suite.txt"
  );
  const TESTED = "d".repeat(40);
  const checkRuns = Object.fromEntries(
    QUEUE_REUSE_CHECKS.map((name: string, i: number) => [
      name,
      {
        id: i + 1,
        name,
        status: "completed",
        conclusion: "success",
        details_url: "https://github.com/x/y/actions/runs/900/job/1",
      },
    ])
  );
  // GitHub, stubbed: PR 7's all-green run 900, and a RED latest main run.
  const stub = join(tmp, "github.mjs");
  writeFileSync(
    stub,
    `import { appendFileSync, readFileSync } from "node:fs";
const checks = ${JSON.stringify(checkRuns)};
const json = (b) => new Response(JSON.stringify(b));
globalThis.fetch = async (url) => {
  const u = new URL(url);
  const p = u.pathname.replace("/repos/x/y", "");
  appendFileSync(process.env.CALLS, p + "\\n");
  if (p === "/pulls/7") return json({ head: { sha: "${prHead}" } });
  if (p.endsWith("/check-runs"))
    return json({ check_runs: [checks[u.searchParams.get("check_name")]] });
  if (p === "/actions/runs/900/jobs")
    return json({ jobs: [{ name: "What changed", steps: [
      { name: "Tested commit ${TESTED}" }, { name: "Tested scope selected" }] }] });
  if (p === "/git/commits/${TESTED}")
    return json({ parents: [{ sha: "${base}" }, { sha: "${prHead}" }] });
  if (p === "/actions/workflows/ci.yml/runs")
    return json({ workflow_runs: [{ id: 2, event: "push", head_branch: "main",
      head_sha: "2".repeat(40), status: "completed", conclusion: "failure",
      created_at: "2026-11-12T10:00:00Z" }] });
  if (p === "/actions/runs/2/jobs")
    return json({ jobs: [{ id: 9, name: "Full suite", conclusion: "failure" }] });
  if (p === "/actions/jobs/9/logs")
    return new Response(readFileSync(${JSON.stringify(LOG)}, "utf8"));
  return new Response("", { status: 404 });
};
`
  );
  const run = (label: string, env: Record<string, string>) => {
    const out = join(tmp, `${label}.json`);
    const calls = join(tmp, `${label}.calls`);
    writeFileSync(calls, "");
    const text = execFileSync(
      process.execPath,
      ["--import", stub, join(REPO, "scripts/ci-changes.mjs")],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "",
          EVENT: "merge_group",
          QUEUE_HEAD_REF: `refs/heads/gh-readonly-queue/main/pr-7-${main1}`,
          QUEUE_BASE_SHA: main1,
          QUEUE_HEAD_SHA: queueSha,
          REPO: "x/y",
          GITHUB_TOKEN: "stub",
          SELECTION_OUT: out,
          CALLS: calls,
          ...env,
        },
      }
    );
    return {
      scope: /^scope=(.*)$/m.exec(text)?.[1],
      reason: /^reason=(.*)$/m.exec(text)?.[1] ?? "",
      selection: JSON.parse(readFileSync(out, "utf8")),
      calls: readFileSync(calls, "utf8"),
    };
  };

  it("on: a selection that still carries the files red on main; off or unset: today's full suite", () => {
    const red = newFailuresInLog(readFileSync(LOG, "utf8"));
    expect(red.length).toBeGreaterThan(0);

    const on = run("on", { QUEUE_DELTA: "on" });
    expect(on.scope, on.reason).toBe("selected");
    expect(on.selection.full).toBeUndefined();
    expect(on.selection.tests).toEqual(
      expect.arrayContaining([PR_FILE, MAIN_FILE])
    );
    // RED AT BASE: the judge reads this list whatever the tier
    // (test-ratchet-select.tripwire.test.ts "red at base").
    expect(on.selection.redAtBase).toEqual(red);

    const off = run("off", { QUEUE_DELTA: "off" });
    const unset = run("unset", {});
    expect(off).toEqual(unset);
    expect(off.scope).toBe("full");
    expect(off.selection.full).toBe(true);
    expect(off.selection.redAtBase).toEqual(red);
    expect(off.reason).not.toContain("queue delta");
    // The mode's evidence is not even read.
    expect(on.calls).toContain(`/git/commits/${TESTED}`);
    expect(off.calls).not.toContain("/git/commits/");
  }, 120_000);

  it("only the exact value on; ci.yml passes the repo variable, off by default", () => {
    expect(deltaOn("on")).toBe(true);
    for (const v of [undefined, "", "off", "ON", "true", "1"])
      expect(deltaOn(v), String(v)).toBe(false);
    expect(
      readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8")
    ).toContain("\n          QUEUE_DELTA: ${{ vars.QUEUE_DELTA || 'off' }}\n");
  });
});
