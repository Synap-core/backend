/**
 * culprit-finder.mjs names the PR that made main red and, after 30 min with
 * nobody fixing it, opens a revert PR that jumps the merge queue (founder
 * decision 0b4db9f7). A wrong name sends a person to the wrong PR; a wrong
 * revert takes out someone's merged work, or fights the one owner of a red
 * (.claude/rules/github-ci.md "Never pile onto a red main"). This pins:
 * the failing files read from RECORDED logs of the real red run 40797830929
 * (29 Oct, 01:46Z), the attribution and the bisect on that run's real range,
 * the verdict's no-revert rules, the revert rule row by row, and the name,
 * post and sweep flows end to end through a fake GitHub, a fake pod and a
 * fake shell (a fake `gh` binary for the wire).
 * NOT COVERED: the real probe (install, database, vitest at an old commit)
 * runs only on GitHub; the workflow file is read as text.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FIX_BRANCH_RE,
  GRACE_MINUTES,
  MAX_PROBES,
  RECORD_CHECK,
  RECORD_WORKFLOW,
  RECORD_WRITER_PREFIX,
  REVERT_BRANCH_RE,
  attribute,
  bisect,
  bisectHints,
  buildFilters,
  culpritComment,
  failingFiles,
  ghTransport,
  isFixMerge,
  main,
  makeProbe,
  needsBisect,
  podClient,
  readMarker,
  readRecord,
  recordOf,
  recordText,
  revertBranch,
  revertDecision,
  rerunDecision,
  touchesFailing,
  trustedBisect,
  verdict,
  // @ts-expect-error — plain ESM script, no declarations
} from "./culprit-finder.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { loadGraph } from "./affected.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { isTripwire } from "../tripwire-discovery.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
/** This checkout's graph, built once: three tests read it and none changes it. */
const CHECKOUT = loadGraph(REPO, isTripwire);
const FIX = join(REPO, "scripts/ci/__fixtures__/red-main-40797830929");
const FULL_SUITE_LOG = readFileSync(join(FIX, "full-suite.txt"), "utf8");
const RELEASE_GATE_LOG = readFileSync(join(FIX, "release-gate.txt"), "utf8");
const REAL = JSON.parse(readFileSync(join(FIX, "prs.json"), "utf8"));
const PR = Object.fromEntries(REAL.prs.map((p: any) => [p.number, p]));
const SESSION = "11111111-2222-4333-8444-555555555555";
const OBS =
  "packages/api/src/routers/hub-protocol/observations.contract.test.ts";
const GRANT = "packages/api/src/access/grant-read-coverage.tripwire.test.ts";
const TRIG =
  "packages/api/src/__tripwires__/trigger-subject-has-producer.test.ts";
const MIG = "packages/database/src/migrations-0371.pglite.test.ts";

const sha = (c: string) => c.repeat(40).slice(0, 40);
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

// ── a small synthetic graph: b depends on a; c stands alone ─────────────────
const GRAPH = {
  graph: new Map([
    ["packages/a", new Set(["packages/b"])],
    ["packages/b", new Set()],
    ["packages/c", new Set()],
  ]),
  refs: [],
  isTripwire,
};

describe("failingFiles: what a red run names (recorded logs of run 40797830929)", () => {
  it("the Full suite judge: the ratchet's three new failures, nothing else", () => {
    expect(failingFiles(FULL_SUITE_LOG)).toEqual([
      { file: OBS, kind: "test" },
      { file: GRANT, kind: "test" },
      { file: TRIG, kind: "test" },
    ]);
  });

  it("the Release gate: the one eslint ERROR file; files with warnings only are not red", () => {
    expect(failingFiles(RELEASE_GATE_LOG)).toEqual([
      { file: MIG, kind: "lint" },
    ]);
  });

  it("tsc (a turbo prefix resolves the package), prettier, [fixed]/[stale-baseline]; [flaky] is not red", () => {
    const log = [
      "2026-10-29T01:00:00.0000000Z @synap/api:typecheck: src/x.ts(3,7): error TS2322: no",
      "packages/types/src/y.ts(1,1): error TS2307: no",
      "[warn] packages/jobs/src/z.ts",
      "  [fixed]",
      "      packages/c/src/old.test.ts",
      "  [stale-baseline]",
      "      packages/c/src/gone.test.ts",
      "  [flaky]",
      "      packages/c/src/flaky.test.ts",
    ].join("\n");
    expect(
      failingFiles(log, {
        dirsByName: new Map([["@synap/api", "packages/api"]]),
      })
    ).toEqual([
      { file: "packages/api/src/x.ts", kind: "type" },
      { file: "packages/types/src/y.ts", kind: "type" },
      { file: "packages/jobs/src/z.ts", kind: "lint" },
      { file: "packages/c/src/old.test.ts", kind: "fixed" },
      { file: "packages/c/src/gone.test.ts", kind: "stale" },
    ]);
  });
});

describe("attribute: cheapest correct method first", () => {
  const c = (s: string, pr: number, files: string[] | null) => ({
    sha: sha(s),
    pr,
    files,
  });
  const f = (file: string) => [{ file, kind: "test" }];

  it("a range of ONE commit: high for a static (lint, type) red; a TEST red is medium and goes to the bisect with that commit as its hint", () => {
    const one = [c("a", 1, ["packages/x/src/unrelated.ts"])];
    for (const kind of ["lint", "type"])
      expect(
        attribute([{ file: "packages/c/src/x.ts", kind }], one, GRAPH).get(
          "packages/c/src/x.ts"
        ),
        kind
      ).toMatchObject({ method: "range", confidence: "high" });
    // A sibling repo read at its moving main, or a flake, reddens a test
    // under ANY commit: 5 of 11 recorded reds named a one-commit range's
    // innocent PR (#819, #1117, #1184, #1296, #1371).
    const a = attribute(f("packages/c/src/x.test.ts"), one, GRAPH);
    expect(a.get("packages/c/src/x.test.ts")).toMatchObject({
      method: "range",
      confidence: "medium",
    });
    expect(
      needsBisect(f("packages/c/src/x.test.ts"), a).map((x: any) => x.file)
    ).toEqual(["packages/c/src/x.test.ts"]);
    expect(
      bisectHints(["packages/c/src/x.test.ts"], a).get(
        "packages/c/src/x.test.ts"
      )
    ).toBe(sha("a"));
  });

  it("exactly one PR changed the file and no other reaches it: high; two changed it: ambiguous", () => {
    const one = attribute(
      f("packages/c/src/x.test.ts"),
      [
        c("a", 1, ["packages/c/src/x.test.ts"]),
        c("b", 2, ["packages/a/src/y.ts"]),
      ],
      GRAPH
    );
    expect(one.get("packages/c/src/x.test.ts")).toMatchObject({
      method: "direct",
      confidence: "high",
      shas: [sha("a")],
    });
    const two = attribute(
      f("packages/c/src/x.test.ts"),
      [
        c("a", 1, ["packages/c/src/x.test.ts"]),
        c("b", 2, ["packages/c/src/x.test.ts"]),
      ],
      GRAPH
    );
    expect(two.get("packages/c/src/x.test.ts")).toMatchObject({
      method: "ambiguous",
      confidence: "low",
    });
  });

  // M3 (review of #513): PR A renames an export in package a; PR B edits
  // unrelated lines of b's file F; F fails. "B changed F" is not proof.
  it("one PR changed the file but ANOTHER can reach it: medium, and it goes to the bisect with B as the suspect", () => {
    const F = "packages/b/src/f.test.ts";
    const a = attribute(
      f(F),
      [c("a", 1, ["packages/a/src/index.ts"]), c("b", 2, [F])],
      GRAPH
    );
    expect(a.get(F)).toMatchObject({
      method: "direct",
      confidence: "medium",
      shas: [sha("b")],
      others: 1,
    });
    expect(needsBisect(f(F), a).map((x: any) => x.file)).toEqual([F]);
    expect(bisectHints([F], a).get(F)).toBe(sha("b"));
  });

  it("only one PR can REACH it (a dependency of its package): medium", () => {
    const a = attribute(
      f("packages/b/src/x.test.ts"),
      [c("a", 1, ["packages/a/src/y.ts"]), c("b", 2, ["packages/c/src/z.ts"])],
      GRAPH
    );
    expect(a.get("packages/b/src/x.test.ts")).toMatchObject({
      method: "reach",
      confidence: "medium",
      shas: [sha("a")],
    });
  });

  it("a tripwire reads across the tree: every PR reaches it; a docs-only PR reaches nothing; an unread PR reaches everything", () => {
    const t = attribute(
      f("packages/b/src/__tripwires__/t.test.ts"),
      [c("a", 1, ["packages/c/src/z.ts"]), c("b", 2, ["packages/c/src/w.ts"])],
      GRAPH
    );
    expect(t.get("packages/b/src/__tripwires__/t.test.ts")).toMatchObject({
      method: "ambiguous",
    });
    const d = attribute(
      f("packages/b/src/x.test.ts"),
      [c("a", 1, ["docs/guide.md"]), c("b", 2, ["packages/a/src/y.ts"])],
      GRAPH
    );
    expect(d.get("packages/b/src/x.test.ts")).toMatchObject({
      method: "reach",
      shas: [sha("b")],
    });
    const u = attribute(
      f("packages/c/src/x.test.ts"),
      [c("a", 1, null), c("b", 2, ["packages/a/src/y.ts"])],
      GRAPH
    );
    expect(u.get("packages/c/src/x.test.ts")).toMatchObject({
      method: "reach",
      shas: [sha("a")],
    });
  });

  it("the real 29 Oct range: the lint red is #467's own file but other PRs reach it (medium); everything goes to ONE bisect", () => {
    const g = CHECKOUT;
    const candidates = REAL.prs.map((p: any) => ({
      sha: p.mergeSha,
      pr: p.number,
      files: p.files,
    }));
    const failing = [
      ...failingFiles(FULL_SUITE_LOG),
      ...failingFiles(RELEASE_GATE_LOG),
    ];
    const a = attribute(failing, candidates, { ...g, isTripwire });
    expect(a.get(MIG)).toMatchObject({
      method: "direct",
      confidence: "medium",
      shas: [PR[467].mergeSha],
    });
    for (const file of [OBS, GRANT, TRIG])
      expect(a.get(file).confidence).toBe("low");
    expect(needsBisect(failing, a).map((x: any) => x.file)).toEqual([
      OBS,
      GRANT,
      TRIG,
      MIG,
    ]);
  }, 30_000);
});

describe("bisect: only the unsettled files, at a few commits, in one job", () => {
  const shas = REAL.prs.map((p: any) => p.mergeSha);
  const idx = (s: string) => shas.indexOf(s);
  const breaker = (by: Record<string, string>) => {
    const calls: Array<{ sha: string; files: string[] }> = [];
    const probe = async (s: string, files: string[]) => {
      calls.push({ sha: s, files });
      return new Map(
        files.map((f) => [f, idx(s) >= idx(by[f]) ? "fail" : "pass"])
      );
    };
    return { calls, probe };
  };

  it("29 Oct: #476 for the three test files, #467 for the lint file (its hint confirmed in 2 probes), each confirmed by a repeat, within MAX_PROBES", async () => {
    const by = {
      [OBS]: PR[476].mergeSha,
      [GRANT]: PR[476].mergeSha,
      [TRIG]: PR[476].mergeSha,
      [MIG]: PR[467].mergeSha,
    };
    const { calls, probe } = breaker(by);
    const { results, probes } = await bisect(
      shas,
      [OBS, GRANT, TRIG, MIG],
      probe,
      { hints: new Map([[MIG, PR[467].mergeSha]]) }
    );
    for (const f of [OBS, GRANT, TRIG])
      expect(results.get(f)).toMatchObject({
        sha: PR[476].mergeSha,
        confidence: "high",
      });
    expect(results.get(MIG)).toMatchObject({
      sha: PR[467].mergeSha,
      confidence: "high",
    });
    expect(results.get(OBS).why).toContain(PR[467].mergeSha.slice(0, 9)); // its first parent passes
    expect(results.get(OBS).why).toContain("failed again on a repeat");
    // The hint: the suspect, then its first parent, first.
    expect(calls.slice(0, 2).map((c) => c.sha)).toEqual([
      PR[467].mergeSha,
      PR[465].mergeSha,
    ]);
    // The confirmation: one fresh probe per named commit, its files together.
    expect(calls.at(-2)).toEqual({ sha: PR[467].mergeSha, files: [MIG] });
    expect(calls.at(-1)).toEqual({
      sha: PR[476].mergeSha,
      files: [OBS, GRANT, TRIG],
    });
    expect(probes).toBe(6); // 2 for the hint, the red commit, 1 search step, 2 repeats
    expect(probes).toBeLessThanOrEqual(MAX_PROBES);
  });

  it("a hint that is wrong (the file fails before the suspect) falls back to the search", async () => {
    const { probe } = breaker({ [OBS]: PR[467].mergeSha });
    const { results } = await bisect(shas, [OBS], probe, {
      hints: new Map([[OBS, PR[476].mergeSha]]),
    });
    expect(results.get(OBS).sha).toBe(PR[467].mergeSha);
  });

  it("a flake that failed once at a probed commit is not named: the repeat passes (N8)", async () => {
    let n = 0;
    const probe = async (s: string, files: string[]) => {
      // fails only on its first run at #470 and every run at the red commit
      const fail = s === shas.at(-1) || (s === PR[470].mergeSha && n++ === 0);
      return new Map(files.map((f) => [f, fail ? "fail" : "pass"]));
    };
    const { results } = await bisect(shas, [OBS], probe);
    expect(results.get(OBS)).toMatchObject({ sha: null, confidence: "low" });
    expect(results.get(OBS).why).toContain("did not fail on a repeat");
  });

  it("a file that passes alone at the red commit names nobody (low); a file absent earlier counts as passing there", async () => {
    const flaky = await bisect(
      shas,
      [OBS],
      async (_s: string, files: string[]) =>
        new Map(files.map((f) => [f, "pass"]))
    );
    expect(flaky.results.get(OBS)).toMatchObject({
      sha: null,
      confidence: "low",
    });
    expect(flaky.results.get(OBS).why).toContain("did not fail when run alone");
    const added = await bisect(
      shas,
      [OBS],
      async (s: string, files: string[]) =>
        new Map(
          files.map((f) => [
            f,
            idx(s) >= idx(PR[475].mergeSha) ? "fail" : "absent",
          ])
        )
    );
    expect(added.results.get(OBS).sha).toBe(PR[475].mergeSha);
  });

  it(`stops at the probe budget (default ${MAX_PROBES}) and says where it got to`, async () => {
    const { probe } = breaker({ [OBS]: PR[476].mergeSha });
    const { results, probes } = await bisect(shas, [OBS], probe, {
      maxProbes: 2,
    });
    expect(probes).toBe(2);
    expect(results.get(OBS)).toMatchObject({ sha: null, confidence: "low" });
    expect(results.get(OBS).why).toContain("used its 2 probes");
  });

  it("a file pinned on the FIRST commit has the last all-green main PROBED: failing there too is low (a sibling repo, the environment), never that commit", async () => {
    const BASE = REAL.lastGreen;
    const calls: string[] = [];
    const everywhere = async (s: string, files: string[]) => {
      calls.push(s);
      return new Map(files.map((f) => [f, "fail"]));
    };
    // The search pins it on shas[0], as run 42126553031's did (#852).
    const drift = await bisect(shas, [OBS], everywhere, { base: BASE });
    expect(drift.results.get(OBS)).toMatchObject({
      sha: null,
      confidence: "low",
    });
    expect(drift.results.get(OBS).why).toContain(
      `fails at the last all-green main ${BASE.slice(0, 9)} too`
    );
    expect(calls).toContain(BASE);
    expect(drift.results.get(OBS).cleared).toBe(true); // shown innocent, not undecided
    // A hint on the first commit (a one-commit range): its parent IS base.
    const one = [shas[0]];
    const hinted = await bisect(one, [OBS], everywhere, {
      base: BASE,
      hints: new Map([[OBS, shas[0]]]),
    });
    expect(hinted.results.get(OBS)).toMatchObject({
      sha: null,
      confidence: "low",
    });
    // No base given: the first commit cannot be told apart from a red that
    // was already there.
    const blind = await bisect(shas, [OBS], everywhere);
    expect(blind.results.get(OBS)).toMatchObject({
      sha: null,
      confidence: "low",
    });
    expect(blind.results.get(OBS).why).toContain(
      "last all-green main is unknown"
    );
    expect(blind.results.get(OBS).cleared).toBeUndefined(); // undecided, not shown innocent
    // Base passes: the first commit is named, and the why names base.
    const real = async (s: string, files: string[]) =>
      new Map(files.map((f) => [f, s === BASE ? "pass" : "fail"]));
    const ok = await bisect(one, [OBS], real, {
      base: BASE,
      hints: new Map([[OBS, shas[0]]]),
    });
    expect(ok.results.get(OBS)).toMatchObject({
      sha: shas[0],
      confidence: "high",
    });
    expect(ok.results.get(OBS).why).toContain(
      `passes at the last all-green main ${BASE.slice(0, 9)}`
    );
    expect(ok.probes).toBe(3); // the commit, base, the repeat
  });

  it("a bisect that CLEARS the range un-names the mapping's medium suspect (it goes unattributed); one that could not decide keeps it named, not revertable", () => {
    const F = OBS;
    const medium = new Map([
      [F, { method: "range", confidence: "medium", shas: [PR[476].mergeSha] }],
    ]);
    const plan = {
      bisect: [F],
      candidates: REAL.prs.map((p: any) => ({ sha: p.mergeSha, pr: p.number })),
    };
    const run = (r: any) =>
      verdict({
        failing: [{ file: F, kind: "test" }],
        candidates: plan.candidates,
        attribution: medium,
        bisected: trustedBisect(plan, { bisected: { [F]: r } }),
        lastGreen: REAL.lastGreen,
      });
    const cleared = run({
      sha: null,
      why: "fails at the last all-green main x too",
      cleared: true,
    });
    expect(cleared.culprits).toEqual([]);
    expect(cleared.unattributed[0].why).toContain(
      "fails at the last all-green main"
    );
    const undecided = run({ sha: null, why: "the bisect used its 8 probes" });
    expect(undecided.culprits.map((c: any) => [c.pr, c.confidence])).toEqual([
      [476, "medium"],
    ]);
    expect(undecided.revertable).toBe(false);
    // A named commit cannot also be cleared (trustedBisect drops the flag).
    expect(
      trustedBisect(plan, {
        bisected: { [F]: { sha: PR[476].mergeSha, cleared: true } },
      }).get(F).cleared
    ).toBeUndefined();
  });

  it("the post job keeps only what the plan allows from a bisect result (it ran merged code)", () => {
    const plan = {
      bisect: [OBS],
      candidates: REAL.prs.map((p: any) => ({ sha: p.mergeSha, pr: p.number })),
    };
    const t = trustedBisect(plan, {
      bisected: {
        [OBS]: { sha: PR[476].mergeSha, confidence: "high", why: "x" },
        [GRANT]: { sha: PR[476].mergeSha, confidence: "high", why: "added" },
        [TRIG]: { sha: sha("f"), confidence: "high", why: "outside" },
      },
    });
    expect([...t.keys()]).toEqual([OBS]);
    expect(
      trustedBisect(plan, {
        bisected: { [OBS]: { sha: sha("f"), confidence: "high" } },
      }).size
    ).toBe(0);
  });
});

describe("makeProbe: what one probe runs on a real checkout (a fake shell)", () => {
  it("checks the commit out, installs, builds CI's set, migrates a FRESH database, runs each file by its kind", async () => {
    const calls: Array<{
      cmd: string;
      args: string[];
      cwd: string;
      db?: string;
    }> = [];
    const sh = (cmd: string, args: string[], o: any) => {
      calls.push({ cmd, args, cwd: o.cwd, db: o.env?.DATABASE_URL });
      return {
        code: cmd === "pnpm" && args.includes("vitest") ? 1 : 0,
        out: "",
      };
    };
    const filters = buildFilters(
      readFileSync(
        join(REPO, ".github/actions/monorepo-setup/action.yml"),
        "utf8"
      )
    );
    const probe = makeProbe({
      sh,
      root: REPO,
      log: () => {},
      env: { DATABASE_ADMIN_URL: "postgresql://u:p@localhost:5432/postgres" },
      filters,
      kinds: new Map([
        [OBS, "test"],
        [MIG, "lint"],
        ["packages/c/src/missing.test.ts", "test"],
      ]),
    });
    const s = PR[476].mergeSha;
    const res = await probe(s, [OBS, MIG, "packages/c/src/missing.test.ts"]);
    expect(Object.fromEntries(res)).toEqual({
      [OBS]: "fail",
      [MIG]: "pass",
      "packages/c/src/missing.test.ts": "absent",
    });
    const seq = calls.map((c) => `${c.cmd} ${c.args.slice(0, 2).join(" ")}`);
    expect(seq.slice(0, 3)).toEqual([
      "git checkout --force",
      "git clean -fdq",
      "pnpm install --frozen-lockfile",
    ]);
    expect(calls.find((c) => c.args[0] === "turbo")?.args).toEqual([
      "turbo",
      "build",
      ...filters.map((f: string) => `--filter=${f}`),
    ]);
    const create = calls.find((c) => c.cmd === "psql")!.args.at(-1)!;
    const db = /CREATE DATABASE "(probe_[^"]+)"/.exec(create)![1];
    expect(db.startsWith(`probe_${s.slice(0, 12)}`)).toBe(true);
    const url = `postgresql://u:p@localhost:5432/${db}`;
    expect(calls.find((c) => c.args.includes("migrate"))?.db).toBe(url);
    const vitest = calls.find((c) => c.args.includes("vitest"))!;
    expect(vitest.cwd).toBe(join(REPO, "packages/api"));
    expect(vitest.args.at(-1)).toBe(
      "src/routers/hub-protocol/observations.contract.test.ts"
    );
    expect(vitest.db).toBe(url);
    expect(
      calls.some((c) => c.args.includes("prettier") && c.args.includes(MIG))
    ).toBe(true);
    expect(
      calls.some((c) => c.args.includes("eslint") && c.args.includes(MIG))
    ).toBe(true);
  });

  it("a checkout or install that fails answers `error` for every file (never a pass)", async () => {
    const probe = makeProbe({
      sh: () => ({ code: 1, out: "boom" }),
      root: REPO,
      log: () => {},
      env: {},
      filters: [],
      kinds: new Map([[OBS, "test"]]),
    });
    expect(Object.fromEntries(await probe(sha("a"), [OBS]))).toEqual({
      [OBS]: "error",
    });
  });
});

describe("verdict: who is named, and when a revert is even possible", () => {
  const candidates = REAL.prs.map((p: any) => ({
    sha: p.mergeSha,
    pr: p.number,
  }));
  const failing = [
    ...failingFiles(FULL_SUITE_LOG),
    ...failingFiles(RELEASE_GATE_LOG),
  ];
  const high = (s: string) => ({
    method: "direct",
    confidence: "high",
    shas: [s],
  });
  const low = (shas: string[]) => ({
    method: "ambiguous",
    confidence: "low",
    shas,
  });
  const base = { candidates, lastGreen: REAL.lastGreen };
  const one = (over: Record<string, any> = {}) =>
    verdict({
      ...base,
      failing: [{ file: MIG, kind: "lint" }],
      attribution: new Map([[MIG, high(PR[467].mergeSha)]]),
      ...over,
    });

  it("29 Oct: #476 (bisected, three files) and #467 (its own file): two culprits, no automatic revert", () => {
    const attribution = new Map<string, any>([
      [OBS, low(candidates.map((c: any) => c.sha))],
      [GRANT, low(candidates.map((c: any) => c.sha))],
      [TRIG, low(candidates.map((c: any) => c.sha))],
      [MIG, high(PR[467].mergeSha)],
    ]);
    const b = { sha: PR[476].mergeSha, confidence: "high", why: "fails at …" };
    const v = verdict({
      ...base,
      failing,
      attribution,
      bisected: new Map([
        [OBS, b],
        [GRANT, b],
        [TRIG, b],
      ]),
    });
    expect(
      v.culprits.map((c: any) => [c.pr, c.confidence, c.files.length])
    ).toEqual([
      [476, "high", 3],
      [467, "high", 1],
    ]);
    expect(v.revertable).toBe(false);
    expect(v.why.join()).toContain("2 culprits");
  });

  it("one culprit explaining every failing file at high: revertable; medium, or a file left unexplained: not", () => {
    expect(one().revertable).toBe(true);
    expect(
      one({
        attribution: new Map([
          [
            MIG,
            { method: "reach", confidence: "medium", shas: [PR[467].mergeSha] },
          ],
        ]),
      }).revertable
    ).toBe(false);
    const loose = verdict({
      ...base,
      failing: [
        { file: MIG, kind: "lint" },
        { file: OBS, kind: "test" },
      ],
      attribution: new Map<string, any>([
        [MIG, high(PR[467].mergeSha)],
        [OBS, low([])],
      ]),
    });
    expect(loose.revertable).toBe(false);
    expect(loose.unattributed.map((u: any) => u.file)).toEqual([OBS]);
  });

  it("S6: a failed job that names no file (an audit, a Docker build) makes the red not revertable", () => {
    const v = one({ silentJobs: ["API e2e"] });
    expect(v.revertable).toBe(false);
    expect(v.why.join()).toContain("API e2e failed and named no file");
  });

  it("S14: never for a ratchet-baseline red (fixed / stale), never for a PR that adds a migration", () => {
    for (const kind of ["fixed", "stale"]) {
      const v = one({ failing: [{ file: MIG, kind }] });
      expect(v.revertable, kind).toBe(false);
      expect(v.why.join()).toContain("baseline red");
    }
    const m = one({
      candidates: candidates.map((c: any) => ({
        ...c,
        migration: c.pr === 467,
      })),
    });
    expect(m.revertable).toBe(false);
    expect(m.why.join()).toContain("adds a migration");
  });

  it("a failing TEST the culprit changed itself passed in its own run: main moved under it, so not revertable (and not when its files are unknown)", () => {
    const T = OBS;
    const test = (cands: any[]) =>
      verdict({
        ...base,
        candidates: cands,
        failing: [{ file: T, kind: "test", check: "Full suite" }],
        attribution: new Map([[T, high(PR[476].mergeSha)]]),
      });
    const withFiles = (files: string[] | null, own?: string[] | null) =>
      candidates.map((c: any) =>
        c.pr === 476
          ? {
              ...c,
              files,
              ...(own !== undefined ? { touchesFailing: own } : {}),
            }
          : c
      );
    // Another PR's change broke it: revertable.
    expect(test(withFiles(["packages/api/src/x.ts"])).revertable).toBe(true);
    // Its own test (from files, as in the name job; from touchesFailing, as
    // in the post job's plan): not.
    for (const v of [
      test(withFiles([T, "packages/api/src/x.ts"])),
      test(withFiles(undefined as any, [T])),
    ]) {
      expect(v.revertable).toBe(false);
      expect(v.why.join()).toContain(`#476 changed ${T} itself`);
    }
    // Files never read: not known, so not revertable.
    const unknown = test(withFiles(null));
    expect(unknown.revertable).toBe(false);
    expect(unknown.why.join()).toContain("not known whether it changed");
    // A static red in its own file stays the PR's own (#467's lint error).
    expect(one().revertable).toBe(true);
    // The failing step rides on the named file (for the uncertain comment).
    expect(test(withFiles(null)).culprits[0].files[0].check).toBe("Full suite");
  });

  it("N7: no all-green main below the range: not revertable", () => {
    const v = one({ lastGreen: null });
    expect(v.revertable).toBe(false);
    expect(v.why.join()).toContain("no all-green main");
  });

  it("isFixMerge: a fix/main-red-* or revert merge, nothing else", () => {
    expect(
      isFixMerge(
        "Merge pull request #9 from Synap-core/fix/main-red-x\n\nfix: main red"
      )
    ).toBe(true);
    expect(
      isFixMerge(
        "Merge pull request #9 from Synap-core/fix/main-red-revert-1-abcdef12\n\nRevert #1: x"
      )
    ).toBe(true);
    expect(
      isFixMerge(
        'Merge pull request #9 from Synap-core/feat/x\n\nRevert "feat: y"'
      )
    ).toBe(true);
    expect(
      isFixMerge("Merge pull request #9 from Synap-core/feat/x\n\nfeat: x")
    ).toBe(false);
  });
});

// ── the revert rule ─────────────────────────────────────────────────────────
const NAMED = Date.parse("2026-10-29T01:50:00Z");
const MERGED = "2026-10-29T01:00:16Z";
function input(over: Record<string, any> = {}) {
  const culprit = {
    sha: PR[467].mergeSha,
    pr: 467,
    confidence: "high",
    files: [{ file: MIG, kind: "lint", confidence: "high", why: "own file" }],
    namedAt: iso(NAMED),
    namedFiles: [MIG],
  };
  return {
    now: NAMED + (GRACE_MINUTES + 1) * MIN,
    main: {
      latest: { conclusion: "failure", head_sha: sha("r") },
      fixRunning: false,
    },
    record: {
      revertable: true,
      why: [],
      lastGreen: REAL.lastGreen,
      culprits: [culprit],
    },
    culpritPr: {
      number: 467,
      title: "fix: automation run count backfill",
      head: "fix/automation-run-count-backfill",
      mergedAt: MERGED,
      mergeSha: PR[467].mergeSha,
      session: SESSION,
    },
    onMainLine: true,
    openPrs: [],
    priorReverts: [],
    branchExists: false,
    owners: { ok: true, sessions: [] },
    token: true,
    ...over,
  };
}

describe("revertDecision: the revert rule, row by row", () => {
  it("every condition holds: revert", () => {
    expect(revertDecision(input())).toMatchObject({
      revert: true,
      hold: null,
      reasons: [],
    });
  });

  it("the grace window: not before 30 min after the culprit was first named", () => {
    const early = revertDecision(
      input({ now: NAMED + (GRACE_MINUTES - 1) * MIN })
    );
    expect(early.revert).toBe(false);
    expect(early.reasons.join()).toContain("grace");
    expect(
      revertDecision(input({ now: NAMED + GRACE_MINUTES * MIN })).revert
    ).toBe(true);
  });

  it("an owner at work holds it: an active `main red: backend` session started after the merge", () => {
    const owner = {
      title: "main red: backend Full suite @4431d3ff",
      status: "active",
      startedAt: "2026-10-29T01:55:00Z",
    };
    const d = revertDecision(
      input({ owners: { ok: true, sessions: [owner] } })
    );
    expect(d).toMatchObject({ revert: false });
    expect(d.hold).toContain("main red: backend");
    // An owner of an OLDER red, still open, or a paused one, does not hold this red.
    expect(
      revertDecision(
        input({
          owners: {
            ok: true,
            sessions: [{ ...owner, startedAt: "2026-10-28T20:00:00Z" }],
          },
        })
      ).revert
    ).toBe(true);
    expect(
      revertDecision(
        input({
          owners: { ok: true, sessions: [{ ...owner, status: "paused" }] },
        })
      ).revert
    ).toBe(true);
  });

  it("an owner the bot cannot see is UNKNOWN, and an unknown owner holds it (a failed read is never nobody)", () => {
    const d = revertDecision(
      input({ owners: { ok: false, why: "the pod is not configured" } })
    );
    expect(d.revert).toBe(false);
    expect(d.hold).toContain("unknown");
  });

  it("a fix PR opened after the merge holds it: fix/main-red-*, or a PR from the culprit's session; older ones do not (S17)", () => {
    const fix = revertDecision(
      input({
        openPrs: [
          {
            number: 489,
            head: "fix/main-red-476-thread",
            body: "",
            createdAt: "2026-10-29T01:52:00Z",
          },
        ],
      })
    );
    expect(fix.revert).toBe(false);
    expect(fix.hold).toContain("#489");
    const stale = revertDecision(
      input({
        openPrs: [
          {
            number: 400,
            head: "fix/main-red-old",
            body: "",
            createdAt: "2026-10-27T10:00:00Z",
          },
        ],
      })
    );
    expect(stale.revert).toBe(true);
    const fromSession = revertDecision(
      input({
        openPrs: [
          {
            number: 490,
            head: "fix/run-count-lint",
            body: `Pod session: ${SESSION}`,
            createdAt: "2026-10-29T01:58:00Z",
          },
        ],
      })
    );
    expect(fromSession.hold).toContain("#490");
    expect(
      revertDecision(
        input({
          openPrs: [
            {
              number: 300,
              head: "feat/older",
              body: `Pod session: ${SESSION}`,
              createdAt: "2026-10-27T10:00:00Z",
            },
          ],
        })
      ).revert
    ).toBe(true);
  });

  it("no app token: never reverts, says what it would do", () => {
    const d = revertDecision(input({ token: false }));
    expect(d.revert).toBe(false);
    expect(d.reasons.join()).toContain("would revert");
  });

  it("S4: the record's commit must be the culprit PR's merge, on main's first-parent line", () => {
    expect(
      revertDecision(
        input({ culpritPr: { ...input().culpritPr, mergeSha: sha("9") } })
      ).reasons.join()
    ).toContain("is not #467's merge");
    expect(
      revertDecision(input({ onMainLine: false })).reasons.join()
    ).toContain("not on main's first-parent line");
  });

  it("never a revert of a revert; never two reverts for one red; never over an existing branch", () => {
    expect(
      revertDecision(
        input({
          culpritPr: { ...input().culpritPr, title: 'Revert "feat: x"' },
        })
      ).revert
    ).toBe(false);
    expect(
      revertDecision(
        input({
          culpritPr: {
            ...input().culpritPr,
            head: "fix/main-red-revert-466-abcdef12",
          },
        })
      ).revert
    ).toBe(false);
    const prior = {
      number: 500,
      head: "fix/main-red-revert-476-b22676ce",
      body: `Red-main-base: ${REAL.lastGreen}`,
      state: "closed",
    };
    expect(
      revertDecision(input({ priorReverts: [prior] })).reasons.join()
    ).toContain("already had its revert");
    const same = {
      number: 501,
      head: revertBranch(467, PR[467].mergeSha),
      body: "",
      state: "closed",
    };
    expect(
      revertDecision(input({ priorReverts: [same] })).reasons.join()
    ).toContain("already had its revert");
    expect(revertDecision(input({ branchExists: true })).revert).toBe(false);
  });

  it("main green, a newer FIX run still going, no record, a record that is not revertable, other files now: no revert", () => {
    expect(
      revertDecision(
        input({
          main: { latest: { conclusion: "success" }, fixRunning: false },
        })
      ).reasons
    ).toEqual(["main is green"]);
    expect(
      revertDecision(
        input({ main: { latest: { conclusion: "failure" }, fixRunning: true } })
      ).revert
    ).toBe(false);
    expect(revertDecision(input({ record: null })).revert).toBe(false);
    expect(
      revertDecision(
        input({
          record: { ...input().record, revertable: false, why: ["2 culprits"] },
        })
      ).reasons.join()
    ).toContain("2 culprits");
    const other = input();
    other.record.culprits[0].namedFiles = ["packages/c/src/other.test.ts"];
    expect(revertDecision(other).reasons.join()).toContain("no longer fail");
  });
});

// ── end to end: a fake GitHub, a fake pod, a fake shell ─────────────────────
type Call = { method: string; path: string; body?: any; token?: string };
function fakeGitHub(
  routes: Array<[RegExp, (m: RegExpExecArray, c: Call) => any]>
) {
  const calls: Call[] = [];
  return {
    calls,
    rest(path: string, opts: any = {}) {
      const call = {
        method: opts.method ?? "GET",
        path,
        body: opts.body,
        token: opts.token,
      };
      calls.push(call);
      for (const [re, fn] of routes) {
        const m = re.exec(`${call.method} ${path}`);
        if (m) return fn(m, call);
      }
      throw new Error(`gh api -X ${call.method} ${path}: Not Found (HTTP 404)`);
    },
  };
}
function fakePod(sessions: any = []) {
  const calls: Array<{ method: string; url: string; body: any }> = [];
  const fetchImpl = async (url: string, init: any) => {
    calls.push({
      method: init.method,
      url,
      body: init.body ? JSON.parse(init.body) : null,
    });
    const ok = (v: any) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(v),
    });
    if (/\/focus-sessions\?/.test(url)) return ok(sessions);
    if (/\/focus-sessions\//.test(url))
      return ok({ id: SESSION, channelId: "chan-1", userId: "user-1" });
    if (/\/threads\/chan-1\/messages$/.test(url)) return ok({ id: "m1" });
    return { ok: false, status: 404, text: async () => "no" };
  };
  return { calls, fetchImpl };
}
const POD_ENV = {
  SYNAP_POD_URL: "https://pod.example",
  SYNAP_OBS_KEY: "k",
  SYNAP_POD_WORKSPACE_ID: "ws-1",
};

describe("podClient.activeSessions: a reply that is not a list is an unknown owner, never an empty one", () => {
  it("a list: the sessions; an object, null or an error string at HTTP 200: THROWS", async () => {
    const ok = podClient(
      POD_ENV,
      fakePod([
        { title: "main red: backend x", status: "active", startedAt: "t" },
      ]).fetchImpl
    );
    expect(await ok.activeSessions()).toEqual([
      { title: "main red: backend x", status: "active", startedAt: "t" },
    ]);
    for (const body of [{ items: [] }, null, "oops"]) {
      const pod = podClient(POD_ENV, fakePod(body).fetchImpl);
      await expect(pod.activeSessions(), JSON.stringify(body)).rejects.toThrow(
        /not a list/
      );
    }
  });
});

/** The name flow for a red run whose range is #467's merge alone. */
function nameWorld() {
  const red = PR[467];
  const comments: any[] = [];
  const gh = fakeGitHub([
    [
      /^GET repos\/o\/r\/actions\/runs\/77$/,
      () => ({
        event: "push",
        head_branch: "main",
        head_sha: red.mergeSha,
        html_url: "https://ci/77",
      }),
    ],
    [
      /^GET repos\/o\/r\/actions\/runs\/77\/jobs/,
      () => ({
        jobs: [
          { id: 1, name: "Release gate: lint", conclusion: "failure" },
          { id: 2, name: "API e2e", conclusion: "success" },
        ],
      }),
    ],
    [/^GET repos\/o\/r\/actions\/jobs\/1\/logs$/, () => RELEASE_GATE_LOG],
    [
      /^GET repos\/o\/r\/pulls\/467\/files/,
      () => red.files.map((f: string) => ({ filename: f, status: "modified" })),
    ],
    [/^GET repos\/o\/r\/issues\/467\/comments/, () => comments],
    [
      /^POST repos\/o\/r\/issues\/467\/comments$/,
      (_m, c) => (
        comments.push({
          body: c.body.body,
          created_at: "2026-10-29T01:50:00Z",
        }),
        {}
      ),
    ],
    [
      /^GET repos\/o\/r\/pulls\/467$/,
      () => ({
        number: 467,
        title: red.title,
        head: { ref: red.head },
        body: `x\nPod session: ${SESSION}\n`,
        merged_at: red.mergedAt,
        merge_commit_sha: red.mergeSha,
        html_url: "https://gh/467",
      }),
    ],
    [/^POST repos\/o\/r\/check-runs$/, () => ({})],
  ]);
  const sh = (cmd: string, args: string[]) => {
    if (cmd === "git" && args[0] === "log")
      return {
        code: 0,
        out: `${red.mergeSha}\tMerge pull request #467 from Synap-core/${red.head}\n${REAL.lastGreen}\tMerge pull request #484 from x/y\n`,
      };
    return { code: 1, out: "unexpected" };
  };
  return { gh, sh, comments };
}
const lastGreenOnly = (c: string) => ({
  verdict: c === REAL.lastGreen ? "pass" : "fail",
});

describe("end to end: name and post", () => {
  it("a red run whose range is one PR: comments on it once, tells its pod session, writes the record", async () => {
    const { gh, sh, comments } = nameWorld();
    const pod = fakePod();
    const env = { GITHUB_REPOSITORY: "o/r", RUN_ID: "77", ...POD_ENV };
    const r: any = await main({
      argv: ["name"],
      env,
      gh,
      sh,
      fetchImpl: pod.fetchImpl,
      now: NAMED,
      log: () => {},
      root: REPO,
      readVerdict: lastGreenOnly,
    });
    expect(r.bisect).toBe(false);
    expect(comments).toHaveLength(1);
    expect(readMarker(comments[0].body)).toMatchObject({
      merge: PR[467].mergeSha,
      files: [MIG],
      namedAt: iso(NAMED),
    });
    expect(comments[0].body).toContain(revertBranch(467, PR[467].mergeSha));
    const post = pod.calls.find((c) => c.method === "POST");
    expect(pod.calls[0].url).toBe(
      `https://pod.example/api/hub/focus-sessions/${SESSION}`
    );
    expect(post?.url).toBe(
      "https://pod.example/api/hub/threads/chan-1/messages"
    );
    expect(post?.body).toMatchObject({ role: "assistant", userId: "user-1" });
    const rec = gh.calls.find(
      (c) => c.method === "POST" && c.path === "repos/o/r/check-runs"
    );
    expect(rec?.body).toMatchObject({
      name: RECORD_CHECK,
      head_sha: PR[467].mergeSha,
      conclusion: "neutral",
    });
    const record = readRecord(rec?.body.output.text);
    expect(record).toMatchObject({
      revertable: true,
      lastGreen: REAL.lastGreen,
      redSha: PR[467].mergeSha,
    });
    expect(record.culprits.map((c: any) => [c.pr, c.confidence])).toEqual([
      [467, "high"],
    ]);

    // A second red run of the same red: no second comment or room post; the
    // record keeps the FIRST naming time (the grace window does not restart).
    const before = pod.calls.length;
    await main({
      argv: ["name"],
      env,
      gh,
      sh,
      fetchImpl: pod.fetchImpl,
      now: NAMED + 20 * MIN,
      log: () => {},
      root: REPO,
      readVerdict: lastGreenOnly,
    });
    expect(comments).toHaveLength(1);
    expect(pod.calls.length).toBe(before);
    const second = gh.calls
      .filter((c) => c.method === "POST" && c.path === "repos/o/r/check-runs")
      .at(-1);
    expect(readRecord(second?.body.output.text).culprits[0].namedAt).toBe(
      iso(NAMED)
    );
  });

  it("S6 end to end: a failed job whose log names no file, beside a named lint red, makes it not revertable", async () => {
    const { gh, sh } = nameWorld();
    const jobs = gh.rest.bind(gh);
    const wrapped = {
      calls: gh.calls,
      rest(path: string, opts: any = {}) {
        if (/actions\/runs\/77\/jobs/.test(path))
          return {
            jobs: [
              { id: 1, name: "Release gate: lint", conclusion: "failure" },
              {
                id: 3,
                name: "Release gate: Docker image",
                conclusion: "failure",
              },
              { id: 4, name: "Release gate", conclusion: "failure" },
            ],
          };
        if (/actions\/jobs\/[34]\/logs/.test(path))
          return "ERROR: failed to build: exit code 1\n";
        return jobs(path, opts);
      },
    };
    await main({
      argv: ["name"],
      env: { GITHUB_REPOSITORY: "o/r", RUN_ID: "77" },
      gh: wrapped,
      sh,
      now: NAMED,
      log: () => {},
      root: REPO,
      readVerdict: lastGreenOnly,
    });
    const rec = readRecord(
      gh.calls
        .filter((c) => c.method === "POST" && c.path === "repos/o/r/check-runs")
        .at(-1)?.body.output.text
    );
    expect(rec.revertable).toBe(false);
    expect(rec.silentJobs).toEqual(["Release gate: Docker image"]); // the judge "Release gate" is not silent
  });

  it("the real 29 Oct red: every file goes to ONE bisect (the lint file with #467 as its hint), and nothing is posted yet", async () => {
    const red = PR[474];
    const line = [...REAL.prs]
      .reverse()
      .map(
        (p: any) =>
          `${p.mergeSha}\tMerge pull request #${p.number} from Synap-core/${p.head}`
      );
    const gh = fakeGitHub([
      [
        /^GET repos\/o\/r\/actions\/runs\/40797830929$/,
        () => ({
          event: "push",
          head_branch: "main",
          head_sha: red.mergeSha,
          html_url: "https://ci/40797830929",
        }),
      ],
      [
        /^GET repos\/o\/r\/actions\/runs\/40797830929\/jobs/,
        () => ({
          jobs: [
            { id: 1, name: "Release gate", conclusion: "failure" },
            { id: 2, name: "Full suite", conclusion: "failure" },
          ],
        }),
      ],
      [/^GET repos\/o\/r\/actions\/jobs\/1\/logs$/, () => RELEASE_GATE_LOG],
      [/^GET repos\/o\/r\/actions\/jobs\/2\/logs$/, () => FULL_SUITE_LOG],
      [
        /^GET repos\/o\/r\/pulls\/(\d+)\/files/,
        (m) =>
          PR[Number(m[1])].files.map((f: string) => ({
            filename: f,
            status: "modified",
          })),
      ],
    ]);
    const sh = () => ({
      code: 0,
      out: `${line.join("\n")}\n${REAL.lastGreen}\tMerge pull request #484 from x/y\n`,
    });
    const dir = mkdtempSync(join(tmpdir(), "culprit-"));
    try {
      const out = join(dir, "out");
      writeFileSync(out, "");
      const r: any = await main({
        argv: ["name"],
        env: {
          GITHUB_REPOSITORY: "o/r",
          RUN_ID: "40797830929",
          GITHUB_OUTPUT: out,
        },
        gh,
        sh,
        now: NAMED,
        log: () => {},
        root: REPO,
        readVerdict: lastGreenOnly,
      });
      expect(r.bisect).toBe(true);
      expect(r.plan.candidates.map((c: any) => c.pr)).toEqual([
        465, 467, 476, 470, 475, 474,
      ]);
      expect(r.plan.bisect).toEqual([MIG, OBS, GRANT, TRIG]);
      expect(r.plan.hints).toEqual({ [MIG]: PR[467].mergeSha });
      const o = readFileSync(out, "utf8");
      expect(o).toContain("bisect<<__CULPRIT__\ntrue\n__CULPRIT__");
      expect(
        JSON.parse(/plan<<__CULPRIT__\n(.*)\n__CULPRIT__/.exec(o)![1]).bisect
      ).toEqual([MIG, OBS, GRANT, TRIG]);
      expect(gh.calls.filter((c) => c.method !== "GET")).toEqual([]);

      // post: main's finder, the plan from name, the bisect's result (checked).
      const posts = fakeGitHub([
        [/^GET repos\/o\/r\/issues\/\d+\/comments/, () => []],
        [/^POST repos\/o\/r\/issues\/(\d+)\/comments$/, () => ({})],
        [
          /^GET repos\/o\/r\/pulls\/(\d+)$/,
          (m) => ({
            number: Number(m[1]),
            body: "",
            html_url: `https://gh/${m[1]}`,
          }),
        ],
        [/^POST repos\/o\/r\/check-runs$/, () => ({})],
      ]);
      const b476 = {
        sha: PR[476].mergeSha,
        confidence: "high",
        why: "bisect: …",
      };
      const result = {
        bisected: {
          [OBS]: b476,
          [GRANT]: b476,
          [TRIG]: b476,
          [MIG]: {
            sha: PR[467].mergeSha,
            confidence: "high",
            why: "bisect: …",
          },
        },
      };
      const rec: any = await main({
        argv: ["post"],
        env: {
          GITHUB_REPOSITORY: "o/r",
          PLAN: JSON.stringify(r.plan),
          RESULT: JSON.stringify(result),
        },
        gh: posts,
        now: NAMED,
        log: () => {},
      });
      expect(rec.culprits.map((c: any) => c.pr)).toEqual([467, 476]);
      expect(rec.revertable).toBe(false);
      expect(
        posts.calls
          .filter(
            (c) => c.method === "POST" && /issues\/\d+\/comments/.test(c.path)
          )
          .map((c) => c.path)
      ).toEqual([
        "repos/o/r/issues/467/comments",
        "repos/o/r/issues/476/comments",
      ]);
      // No bisect result (the job failed): the mapping's verdict still posts.
      const none: any = await main({
        argv: ["post"],
        env: {
          GITHUB_REPOSITORY: "o/r",
          PLAN: JSON.stringify(r.plan),
          RESULT: "",
        },
        gh: posts,
        now: NAMED,
        log: () => {},
      });
      expect(none.revertable).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

/** The sweep's world: main red at the record's commit, the culprit #467. */
function sweepWorld(
  over: {
    record?: any;
    sessions?: any;
    openPrs?: any[];
    recordWorkflow?: string;
    runs?: any[];
    checkRun?: Record<string, any>;
  } = {}
) {
  const red = PR[467];
  const latest = sha("e");
  const culprit = {
    sha: red.mergeSha,
    pr: 467,
    confidence: "high",
    files: [
      {
        file: MIG,
        kind: "lint",
        confidence: "high",
        why: "the only PR in the range that changed this file",
      },
    ],
    namedAt: iso(NAMED),
    namedFiles: [MIG],
  };
  const record = over.record ?? {
    v: 1,
    redSha: latest,
    runUrl: "https://ci/77",
    lastGreen: REAL.lastGreen,
    culprits: [culprit],
    unattributed: [],
    revertable: true,
    why: [],
  };
  const comments: any[] = [];
  const gh = fakeGitHub([
    [
      /^GET repos\/o\/r\/actions\/workflows\/ci\.yml\/runs/,
      () => ({
        workflow_runs: over.runs ?? [
          {
            status: "completed",
            conclusion: "failure",
            head_sha: latest,
            created_at: "2026-10-29T01:10:00Z",
          },
        ],
      }),
    ],
    [
      /^GET repos\/o\/r\/commits\/[0-9a-f]+\/check-runs/,
      () => ({
        // The REAL shape (1 Dec 2026, all 38 records of 30 days): GitHub
        // filed the record under the merge queue's ci.yml suite, not under
        // the red-main.yml run that wrote it.
        check_runs: [
          {
            name: RECORD_CHECK,
            app: { slug: "github-actions" },
            external_id: `${RECORD_WRITER_PREFIX}4242`,
            started_at: "2026-10-29T01:50:00Z",
            check_suite: { id: 55 },
            output: { text: recordText(record) },
            ...over.checkRun,
          },
        ],
      }),
    ],
    [
      /^GET repos\/o\/r\/actions\/runs\?check_suite_id=55$/,
      () => ({
        workflow_runs: [
          {
            path: ".github/workflows/ci.yml",
            head_branch: "gh-readonly-queue/main/pr-467-abc",
          },
        ],
      }),
    ],
    [
      /^GET repos\/o\/r\/actions\/runs\/4242$/,
      () => ({
        path: over.recordWorkflow ?? RECORD_WORKFLOW,
        head_branch: "main",
        status: "completed",
        run_started_at: "2026-10-29T01:47:00Z",
        updated_at: "2026-10-29T01:51:00Z",
      }),
    ],
    [
      /^GET repos\/o\/r\/pulls\/467$/,
      () => ({
        number: 467,
        title: red.title,
        head: { ref: red.head },
        body: `Pod session: ${SESSION}`,
        merged_at: red.mergedAt,
        merge_commit_sha: red.mergeSha,
        html_url: "https://gh/467",
      }),
    ],
    [/^GET repos\/o\/r\/pulls\?state=open/, () => over.openPrs ?? []],
    [/^GET repos\/o\/r\/pulls\?state=all/, () => []],
    [/^GET repos\/o\/r\/issues\/467\/comments/, () => comments],
    [
      /^POST repos\/o\/r\/issues\/467\/comments$/,
      (_m, c) => (comments.push({ body: c.body.body }), {}),
    ],
    [
      /^POST repos\/o\/r\/pulls$/,
      () => ({ number: 999, html_url: "https://gh/999" }),
    ],
  ]);
  const git: string[][] = [];
  const sh = (cmd: string, args: string[]) => {
    if (cmd === "git") git.push(args);
    if (args[0] === "rev-list")
      return { code: 0, out: `${red.mergeSha} ${sha("1")} ${sha("2")}\n` };
    if (args[0] === "log")
      return {
        code: 0,
        out: `${latest}\n${red.mergeSha}\n${PR[465].mergeSha}\n`,
      };
    return { code: 0, out: "" };
  };
  const pod = fakePod(over.sessions ?? []);
  return { gh, sh, git, comments, pod };
}
const sweepEnv = (token = "app-tok") => ({
  GITHUB_REPOSITORY: "o/r",
  REVERT_TOKEN: token,
  ...POD_ENV,
});
const pushes = (git: string[][]) => git.filter((a) => a.includes("push"));
const sweepAt = (
  w: any,
  minutes: number,
  env: any = sweepEnv(),
  log: (l: string) => void = () => {}
) =>
  main({
    argv: ["sweep"],
    env,
    gh: w.gh,
    sh: w.sh,
    fetchImpl: w.pod.fetchImpl,
    now: NAMED + minutes * MIN,
    log,
  }) as any;

describe("end to end: sweep", () => {
  it("30 min after naming, still red, nobody owns it: pushes ONLY the revert branch and opens the PR with the app token", async () => {
    const w = sweepWorld();
    const d = await sweepAt(w, 31);
    expect(d.revert).toBe(true);
    const branch = revertBranch(467, PR[467].mergeSha);
    expect(branch).toMatch(REVERT_BRANCH_RE);
    expect(w.git.find((a) => a[0] === "revert")).toEqual([
      "revert",
      "--no-commit",
      "-m",
      "1",
      PR[467].mergeSha,
    ]);
    const p = pushes(w.git);
    expect(p).toHaveLength(1);
    expect(p[0].at(-1)).toBe(`HEAD:refs/heads/${branch}`);
    for (const a of p)
      for (const arg of a)
        expect(arg).not.toMatch(/(^|:)(refs\/heads\/)?main$/);
    expect(p[0].find((a) => a.startsWith("https://"))).toBe(
      "https://github.com/o/r.git"
    );
    const pr = w.gh.calls.find(
      (c) => c.method === "POST" && c.path === "repos/o/r/pulls"
    );
    expect(pr?.token).toBe("app-tok");
    expect(pr?.body).toMatchObject({
      head: branch,
      base: "main",
      draft: false,
    });
    for (const s of [
      `Pod session: ${SESSION}`,
      "founder decision 0b4db9f7",
      `Red-main-base: ${REAL.lastGreen}`,
      MIG,
    ])
      expect(pr?.body.body).toContain(s);
    // The prior-revert read asks for THIS branch, in any state.
    expect(
      w.gh.calls.some(
        (c) =>
          c.path.includes(`head=${encodeURIComponent(`o:${branch}`)}`) &&
          c.path.includes("state=all")
      )
    ).toBe(true);
  });

  it("S4: the record is trusted by its writer run (external_id), not by the suite GitHub filed it under; anything else is ignored and nothing is reverted", async () => {
    // The real shape: the suite is the merge queue's ci.yml run, the writer
    // a red-main.yml run on main. Until 1 Dec 2026 recordOf read the suite
    // and ignored every record of 30 days.
    expect(recordOf(sweepWorld().gh, "o/r", sha("e"))).toMatchObject({
      redSha: sha("e"),
      revertable: true,
    });
    const forged: Array<[string, any]> = [
      [
        "another workflow wrote it",
        { recordWorkflow: ".github/workflows/evil.yml" },
      ],
      ["no writer named", { checkRun: { external_id: null } }],
      [
        "a writer that is not a run id",
        { checkRun: { external_id: "red-main-run:x" } },
      ],
      ["another app", { checkRun: { app: { slug: "some-app" } } }],
      [
        "written before its writer ran",
        { checkRun: { started_at: "2026-10-29T01:00:00Z" } },
      ],
      [
        "written after its writer ended",
        { checkRun: { started_at: "2026-10-29T03:00:00Z" } },
      ],
      [
        "a record for another commit",
        {
          record: {
            v: 1,
            redSha: sha("f"),
            revertable: true,
            why: [],
            culprits: [],
          },
        },
      ],
    ];
    for (const [why, over] of forged) {
      const w = sweepWorld(over);
      const logs: string[] = [];
      const d = await sweepAt(w, 45, sweepEnv(), (l) => logs.push(l));
      expect(d.revert, why).toBe(false);
      expect(d.reasons.join(), why).toContain("no culprit record");
      expect(logs.join("\n"), why).toContain(
        "is not a record of .github/workflows/red-main.yml on main"
      );
      expect(pushes(w.git), why).toEqual([]);
    }
  });

  it("the name job writes the record's provenance: external_id = red-main-run:<GITHUB_RUN_ID>", async () => {
    const { gh, sh } = nameWorld();
    await main({
      argv: ["name"],
      env: { GITHUB_REPOSITORY: "o/r", RUN_ID: "77", GITHUB_RUN_ID: "4242" },
      gh,
      sh,
      now: NAMED,
      log: () => {},
      root: REPO,
      readVerdict: lastGreenOnly,
    });
    const rec = gh.calls.find(
      (c) => c.method === "POST" && c.path === "repos/o/r/check-runs"
    );
    expect(rec?.body.external_id).toBe(`${RECORD_WRITER_PREFIX}4242`);
  });

  it("S7: a newer running main run holds it only when it is a main-red fix or a revert", async () => {
    const red = {
      status: "completed",
      conclusion: "failure",
      head_sha: sha("e"),
      created_at: "2026-10-29T01:10:00Z",
    };
    const busy = {
      status: "in_progress",
      created_at: "2026-10-29T02:30:00Z",
      head_commit: {
        message: "Merge pull request #520 from Synap-core/feat/x\n\nfeat: x",
      },
    };
    expect((await sweepAt(sweepWorld({ runs: [busy, red] }), 45)).revert).toBe(
      true
    );
    const fix = {
      ...busy,
      head_commit: {
        message:
          "Merge pull request #521 from Synap-core/fix/main-red-lint\n\nfix: main red",
      },
    };
    const w = sweepWorld({ runs: [fix, red] });
    expect((await sweepAt(w, 45)).revert).toBe(false);
    expect(pushes(w.git)).toEqual([]);
  });

  it("before the grace window ends: nothing is written", async () => {
    const w = sweepWorld();
    const d = await sweepAt(w, 10);
    expect(d.revert).toBe(false);
    expect(w.git.filter((a) => a[0] !== "log")).toEqual([]);
    expect(w.gh.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("an owner at work (a `main red: backend` session): no revert, says so ONCE on the culprit PR", async () => {
    const w = sweepWorld({
      sessions: [
        {
          title: "main red: backend Release gate @86d87b77",
          status: "active",
          startedAt: "2026-10-29T01:52:00Z",
        },
      ],
    });
    expect((await sweepAt(w, 45)).revert).toBe(false);
    await sweepAt(w, 55);
    expect(pushes(w.git)).toEqual([]);
    expect(w.comments).toHaveLength(1);
    expect(w.comments[0].body).toContain("held");
  });

  it("the pod answers 200 with a non-list: the owner is unknown, so no revert", async () => {
    const w = sweepWorld({ sessions: { error: "rate limited" } });
    const d = await sweepAt(w, 45);
    expect(d.revert).toBe(false);
    expect(d.hold).toContain("unknown");
  });

  it("an open fix/main-red-* PR opened after the merge: no revert", async () => {
    const w = sweepWorld({
      openPrs: [
        {
          number: 489,
          state: "open",
          head: { ref: "fix/main-red-run-count-lint" },
          body: "",
          created_at: "2026-10-29T01:52:00Z",
        },
      ],
    });
    const d = await sweepAt(w, 45);
    expect(d.revert).toBe(false);
    expect(d.hold).toContain("#489");
    expect(pushes(w.git)).toEqual([]);
  });

  it("no app token (the secrets unset): logs what it would do, pushes nothing, opens nothing", async () => {
    const w = sweepWorld();
    const logs: string[] = [];
    const d = await sweepAt(w, 45, sweepEnv(""), (l) => logs.push(l));
    expect(d.revert).toBe(false);
    expect(logs.join("\n")).toContain("would revert");
    expect(pushes(w.git)).toEqual([]);
    expect(w.gh.calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("no pod configured: the owner is unknown, so no revert", async () => {
    const w = sweepWorld();
    const d = (await main({
      argv: ["sweep"],
      env: { GITHUB_REPOSITORY: "o/r", REVERT_TOKEN: "app-tok" },
      gh: w.gh,
      sh: w.sh,
      now: NAMED + 45 * MIN,
      log: () => {},
    })) as any;
    expect(d.revert).toBe(false);
    expect(d.hold).toContain("unknown");
    expect(pushes(w.git)).toEqual([]);
  });

  it("a revert that conflicts with main: aborted, said once, no push", async () => {
    const w = sweepWorld();
    const sh = (cmd: string, args: string[]) =>
      args[0] === "revert" && args[1] === "--no-commit"
        ? (w.git.push(args), { code: 1, out: "CONFLICT" })
        : w.sh(cmd, args);
    await main({
      argv: ["sweep"],
      env: sweepEnv(),
      gh: w.gh,
      sh,
      fetchImpl: w.pod.fetchImpl,
      now: NAMED + 45 * MIN,
      log: () => {},
    });
    expect(w.git.some((a) => a[0] === "revert" && a[1] === "--abort")).toBe(
      true
    );
    expect(pushes(w.git)).toEqual([]);
    expect(w.comments[0].body).toContain("conflicts");
  });
});

describe("the wire and the workflow", () => {
  it("ghTransport through a fake `gh` binary: method, body on stdin, the token per call", () => {
    const dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
    try {
      const fake = join(dir, "gh");
      writeFileSync(
        fake,
        `#!/usr/bin/env node\nlet s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify({argv:process.argv.slice(2),stdin:s,token:process.env.GH_TOKEN})));\n`
      );
      chmodSync(fake, 0o755);
      const gh = ghTransport({
        ghBin: fake,
        env: { ...process.env, GH_TOKEN: "job-token" },
      });
      const out = gh.rest("repos/o/r/pulls", {
        method: "POST",
        body: { head: "x" },
        token: "app-tok",
      });
      expect(out.argv).toEqual([
        "api",
        "-X",
        "POST",
        "repos/o/r/pulls",
        "--input",
        "-",
      ]);
      expect(JSON.parse(out.stdin)).toEqual({ head: "x" });
      expect(out.token).toBe("app-tok");
      expect(gh.rest("repos/o/r").token).toBe("job-token");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ghTransport reads a job log that carries terminal escape sequences, on a new gh and an old one", () => {
    // A new gh refuses escapes without --allow-escape-sequences; an old gh
    // rejects that flag. The log text must come back either way.
    // The shape of run 40930185444's Full suite log: timestamped, colours on
    // the vitest lines, the ratchet's list plain.
    const LOG = [
      "2026-10-29T19:07:20.0000000Z \u001b[31m FAIL \u001b[39m a/b.test.ts > x",
      "2026-10-29T19:07:26.2125347Z   [new-failure]",
      "2026-10-29T19:07:26.2127262Z       a/b.test.ts",
      "",
    ].join("\n");
    const fakes = {
      newGh: `const a=process.argv.slice(2);if(a.includes("--allow-escape-sequences")){process.stdout.write(${JSON.stringify(LOG)})}else{console.error("the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway");process.exit(1)}`,
      oldGh: `const a=process.argv.slice(2);if(a.includes("--allow-escape-sequences")){console.error("unknown flag: --allow-escape-sequences");process.exit(1)}process.stdout.write(${JSON.stringify(LOG)})`,
    };
    for (const [name, body] of Object.entries(fakes)) {
      const dir = mkdtempSync(join(tmpdir(), `fake-gh-${name}-`));
      try {
        const fake = join(dir, "gh");
        writeFileSync(fake, `#!/usr/bin/env node\n${body}\n`);
        chmodSync(fake, 0o755);
        const gh = ghTransport({ ghBin: fake });
        const text = gh.rest("repos/o/r/actions/jobs/1/logs", { raw: true });
        expect(text, name).toBe(LOG);
        expect(
          failingFiles(text).map((f: { file: string }) => f.file),
          name
        ).toEqual(["a/b.test.ts"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  const wf = readFileSync(join(REPO, RECORD_WORKFLOW), "utf8");
  const jobsText = wf.slice(wf.indexOf("\njobs:\n"));
  /** One job's block (two-space-indented key under `jobs:`). */
  const job = (name: string) => {
    const m = new RegExp(
      `\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|$)`
    ).exec(jobsText);
    expect(m, name).toBeTruthy();
    return m![1];
  };

  it("red-main.yml: names on a FAILED push run of CI on main, sweeps on a schedule", () => {
    expect(wf).toMatch(
      /workflow_run:\n\s+workflows: \[CI\]\n\s+types: \[completed\]/
    );
    expect(wf).toMatch(/schedule:\n\s+- cron: "[^"]+"/);
    expect(wf).not.toMatch(/^\s*pull_request:/m);
    for (const s of [
      "github.event.workflow_run.event == 'push'",
      "github.event.workflow_run.head_branch == 'main'",
      "github.event.workflow_run.conclusion == 'failure'",
    ])
      expect(job("name")).toContain(s);
  });

  it("red-main.yml: the revert sweep ticks on every finished CI run, one at a time (the schedule is best effort)", () => {
    const sweep = job("sweep");
    expect(sweep).toMatch(/github\.event_name == 'workflow_run'/);
    expect(sweep).toMatch(
      /\n {4}concurrency:\n {6}group: red-main-sweep\n {6}cancel-in-progress: false\n/
    );
  });

  it("red-main.yml: no event gives the workflow the concurrency group one of its jobs waits on (GitHub fails such a job at once: 115 of 118 scheduled sweeps, run 46535259998)", () => {
    // The workflow-level group: `prefix${{ COND && A || B }}`. Evaluate it
    // per event: `workflow_run` takes A, every other event takes B.
    const top = wf.slice(0, wf.indexOf("\njobs:\n"));
    const m =
      /\nconcurrency:\n(?: {2}#[^\n]*\n)* {2}group: ([^\n$]*)\$\{\{ github\.event_name == 'workflow_run' && (.+?) \|\| (.+?) \}\}\n/.exec(
        top
      );
    expect(m, "the workflow-level group keeps its shape").toBeTruthy();
    const [, prefix, onRun, otherwise] = m!;
    /** A literal ('x') is one group for every run; anything else names the run. */
    const value = (expr: string) => {
      const lit = /^'([^']*)'$/.exec(expr.trim());
      return lit ? `${prefix}${lit[1]}` : null;
    };
    const jobGroups = [...jobsText.matchAll(/\n {6}group: ([^\n]+)\n/g)].map(
      (g) => g[1].trim()
    );
    expect(jobGroups).toContain("red-main-sweep"); // non-vacuity: the sweep's own group is seen
    for (const [event, expr] of [
      ["workflow_run", onRun],
      ["schedule / workflow_dispatch", otherwise],
    ]) {
      const v = value(expr);
      if (v) expect(jobGroups, event).not.toContain(v);
      else
        expect(expr, event).toMatch(/github\.(run_id|event\.workflow_run\.id)/);
    }
  });

  it("every job that comments on a culprit PR holds pull-requests: write (issues: write alone is a 403 on a PR: no culprit comment ever landed before 1 Dec 2026)", () => {
    const commenters = ["name", "post", "sweep"];
    for (const name of commenters) {
      const body = job(name);
      expect(body, name).toMatch(
        new RegExp(`node scripts/ci/culprit-finder\\.mjs ${name}\\b`)
      ); // non-vacuity: the job really runs the commenting mode
      expect(body, name).toMatch(/\n {6}pull-requests: write\n/);
    }
  });

  it("the merge bot app's secrets: only in jobs of environment ci-bots; the probe job holds no token and no pod secret", () => {
    const jobs = [...jobsText.matchAll(/\n {2}([a-z-]+):\n/g)].map((m) => m[1]);
    expect(jobs).toEqual(["name", "rerun", "bisect", "post", "sweep"]); // non-vacuity: every job is looked at
    for (const name of jobs) {
      const body = job(name);
      if (/SYNAP_MERGE_BOT_/.test(body))
        expect(body, name).toMatch(/\n {4}environment: ci-bots\n/);
    }
    expect(job("sweep")).toContain("SYNAP_MERGE_BOT_KEY");
    const probe = job("bisect");
    expect(probe).toMatch(/permissions:\n {6}contents: read\n(?! {6}\w)/);
    for (const s of [
      "GH_TOKEN",
      "SYNAP_OBS_KEY",
      "SYNAP_POD_URL",
      "SYNAP_MERGE_BOT",
      "github.token",
    ])
      expect(probe, s).not.toContain(s);
    // The post job runs main's finder, never the bisect job's copy.
    expect(job("post")).toContain("node scripts/ci/culprit-finder.mjs post");
    expect(job("post")).not.toContain("RUNNER_TEMP");
  });

  it("the bisect job copies every module the finder imports (derived from its imports, so a new one joins by existing)", () => {
    const seen = new Set<string>();
    const walk = (rel: string) => {
      if (seen.has(rel)) return;
      seen.add(rel);
      const text = readFileSync(join(REPO, rel), "utf8");
      for (const m of text.matchAll(/from "(\.\.?\/[^"]+\.mjs)"/g))
        walk(join(rel, "..", m[1]).replaceAll("\\", "/"));
    };
    walk("scripts/ci/culprit-finder.mjs");
    expect(seen.size).toBeGreaterThanOrEqual(5); // non-vacuity: the finder, affected, release-gate-wait, tripwire-discovery, pod-observation
    const copied = [...wf.matchAll(/^\s+cp ([^\n]+)$/gm)]
      .flatMap((m) => m[1].split(/\s+/))
      .filter((x) => x.endsWith(".mjs"));
    expect(copied.sort()).toEqual([...seen].sort());
  });

  it("the probes build what CI builds: the composite action's --filter list, read from it", () => {
    const filters = buildFilters(
      readFileSync(
        join(REPO, ".github/actions/monorepo-setup/action.yml"),
        "utf8"
      )
    );
    expect(filters.length).toBeGreaterThanOrEqual(5);
    expect(filters).toContain("@synap/api");
  });

  it("a revert branch jumps as a main-red fix (merge-bot.mjs, backend#508: /^fix\\/main-red-/)", () => {
    expect(revertBranch(467, PR[467].mergeSha)).toMatch(FIX_BRANCH_RE);
    expect(revertBranch(467, PR[467].mergeSha)).toMatch(/^fix\/main-red-/);
  });
});

// ── THE RE-RUN RULE (lane R, 29 Nov 2026) ────────────────────────────────────
// Main 212fc51f (run 46167404618) went red on ONE file, on a sick runner; the
// finder named the range's only PR, #1371. The judge's real log is the fixture.
const INCIDENT = {
  redSha: "212fc51f21b69463499b7d32f531b04f153e3d7c",
  lastGreen: "960a8ff683abb986cf23538db1da4b6d000e40c1",
  file: "packages/api/src/routers/relations.create-idempotent.test.ts",
  log: readFileSync(
    join(
      REPO,
      "scripts/ci/__fixtures__/ratchet-infra/full-suite-46167404618-a1.txt"
    ),
    "utf8"
  ),
};
// What #1371 changed besides one packages/api file (its CI tooling): a diff
// the import graph cannot take to a router test.
const TOOLING = [
  "scripts/ci/read-patterns.allowlist.json",
  "scripts/ci/read-patterns.d.mts",
  "scripts/ci/read-patterns.mjs",
  "scripts/ci/read-patterns.tripwire.test.ts",
];

describe("rerunDecision: re-run a red no commit can reach, once", () => {
  const failing = [{ file: INCIDENT.file, kind: "test" }];
  const candidates = [{ sha: INCIDENT.redSha, pr: 1371, files: TOOLING }];
  const unreached = {
    scope: "selected",
    tests: ["scripts/ci/read-patterns.tripwire.test.ts"],
  };
  const base = {
    attempt: 1,
    headIsMain: true,
    failing,
    silentJobs: [],
    candidates,
    tier: unreached,
  };

  it("the real incident's log names exactly the one new failure (the input the rule reads)", () => {
    expect(failingFiles(INCIDENT.log)).toEqual(failing);
  });

  it("attempt 1, main's head, only test new failures, a diff that reaches none of them: re-run", () => {
    expect(rerunDecision(base)).toEqual({ rerun: true, reasons: [] });
  });

  it.each([
    [
      "attempt 2 (never a loop)",
      { attempt: 2 },
      /attempt 2: a run is re-run at most once/,
    ],
    ["an unknown attempt", { attempt: undefined }, /attempt unknown/],
    ["main moved on", { headIsMain: false }, /no longer main's head/],
    ["no failing file", { failing: [] }, /names no failing file/],
    [
      "a lint red beside it",
      { failing: [...failing, { file: "a.ts", kind: "lint" }] },
      /not a test new failure \(a\.ts: lint\)/,
    ],
    [
      "a stale-baseline red",
      { failing: [{ file: INCIDENT.file, kind: "stale" }] },
      /not a test new failure/,
    ],
    [
      "a silent failed job",
      { silentJobs: ["API e2e"] },
      /API e2e failed and named no file/,
    ],
    [
      "an unread diff",
      { candidates: [{ sha: INCIDENT.redSha, pr: 1371, files: null }] },
      /the diff of #1371 is not read/,
    ],
    ["no import graph", { tier: null }, /the import graph was not read/],
    [
      "a full-suite diff",
      { tier: { scope: "full", tests: [], why: ["full suite: package.json"] } },
      /runs the full suite \(full suite: package\.json\)/,
    ],
    [
      "a diff that reaches the file",
      { tier: { scope: "selected", tests: [INCIDENT.file] } },
      /reaches packages\/api\/src\/routers\/relations\.create-idempotent\.test\.ts/,
    ],
  ])("%s: no re-run", (_n, over, why) => {
    const d = rerunDecision({ ...base, ...over });
    expect(d.rerun).toBe(false);
    expect(d.reasons.join("; ")).toMatch(why);
  });
});

/** The name flow of the incident, with a chosen attempt, diff and main head. */
function incidentWorld({
  attempt,
  files,
  head = INCIDENT.redSha,
}: {
  attempt: number;
  files: string[];
  head?: string;
}) {
  const comments: any[] = [];
  const gh = fakeGitHub([
    [
      /^GET repos\/o\/r\/actions\/runs\/46167404618$/,
      () => ({
        event: "push",
        head_branch: "main",
        head_sha: INCIDENT.redSha,
        html_url: "https://ci/46167404618",
        run_attempt: attempt,
      }),
    ],
    [
      /^GET repos\/o\/r\/actions\/runs\/46167404618\/jobs/,
      () => ({
        jobs: [
          { id: 141062797761, name: "Full suite", conclusion: "failure" },
          { id: 2, name: "Full suite (shard 2/4)", conclusion: "success" },
        ],
      }),
    ],
    [
      /^GET repos\/o\/r\/actions\/jobs\/141062797761\/logs$/,
      () => INCIDENT.log,
    ],
    [
      /^GET repos\/o\/r\/pulls\/1371\/files/,
      () => files.map((f) => ({ filename: f, status: "modified" })),
    ],
    [/^GET repos\/o\/r\/branches\/main$/, () => ({ commit: { sha: head } })],
    [/^GET repos\/o\/r\/issues\/1371\/comments/, () => comments],
    [
      /^POST repos\/o\/r\/issues\/1371\/comments$/,
      (_m, c) => (
        comments.push({
          body: c.body.body,
          created_at: "2026-11-28T17:47:00Z",
        }),
        {}
      ),
    ],
    [
      /^GET repos\/o\/r\/pulls\/1371$/,
      () => ({
        number: 1371,
        title: "ci(tripwires): read patterns",
        head: { ref: "ci/read-pattern-tripwires" },
        body: "x",
        merged_at: "2026-11-28T16:51:00Z",
        merge_commit_sha: INCIDENT.redSha,
        html_url: "https://gh/1371",
      }),
    ],
    [/^POST repos\/o\/r\/check-runs$/, () => ({})],
  ]);
  const sh = (cmd: string, args: string[]) =>
    cmd === "git" && args[0] === "log"
      ? {
          code: 0,
          out: `${INCIDENT.redSha}\tMerge pull request #1371 from Synap-core/ci/read-pattern-tripwires\n${INCIDENT.lastGreen}\tMerge pull request #1370 from x/y\n`,
        }
      : { code: 1, out: "unexpected" };
  return { gh, sh, comments };
}

describe("end to end: the re-run rule in the name flow (real import graph, real incident log)", () => {
  const go = async (w: ReturnType<typeof incidentWorld>) => {
    const dir = mkdtempSync(join(tmpdir(), "rerun-"));
    const output = join(dir, "out");
    writeFileSync(output, "");
    const r: any = await main({
      argv: ["name"],
      env: {
        GITHUB_REPOSITORY: "o/r",
        RUN_ID: "46167404618",
        GITHUB_OUTPUT: output,
      },
      gh: w.gh,
      sh: w.sh,
      now: Date.parse("2026-11-28T17:46:30Z"),
      log: () => {},
      root: REPO,
      readVerdict: (c: string) => ({
        verdict: c === INCIDENT.lastGreen ? "pass" : "fail",
      }),
    });
    const out = readFileSync(output, "utf8");
    rmSync(dir, { recursive: true, force: true });
    const posted = w.gh.calls.filter((c) => c.method === "POST");
    return { r, out, posted };
  };

  it("attempt 1, a tooling diff the graph cannot take to the file: asks for the re-run, names nobody, writes no record", async () => {
    const { r, out, posted } = await go(
      incidentWorld({ attempt: 1, files: TOOLING })
    );
    expect(r.rerun).toBe(true);
    expect(out).toContain("rerun<<__CULPRIT__\ntrue\n");
    expect(out).toContain("rerun_run<<__CULPRIT__\n46167404618\n");
    expect(out).toContain(`rerun_sha<<__CULPRIT__\n${INCIDENT.redSha}\n`);
    expect(out).toContain(INCIDENT.file);
    expect(posted, "no comment, no record check run").toEqual([]);
  }, 60_000);

  it("attempt 2 of the same red: no re-run; the usual naming, which for a TEST red in a one-commit range is the bisect (#1371 its hint), nothing posted yet", async () => {
    const { r, out, posted } = await go(
      incidentWorld({ attempt: 2, files: TOOLING })
    );
    expect(r.rerun).toBeUndefined();
    expect(out).not.toContain("rerun<<");
    expect(r.bisect).toBe(true);
    expect(out).toContain("bisect<<__CULPRIT__\ntrue\n");
    expect(r.plan.hints).toEqual({ [INCIDENT.file]: INCIDENT.redSha });
    expect(posted).toEqual([]);
  }, 60_000);

  it("a diff that changes the failing test itself: no re-run (the graph reaches it)", async () => {
    const { r, out } = await go(
      incidentWorld({ attempt: 1, files: [...TOOLING, INCIDENT.file] })
    );
    expect(r.rerun).toBeUndefined();
    expect(out).not.toContain("rerun<<");
  }, 60_000);

  it("main moved on since the red commit: no re-run (its newer run measures main)", async () => {
    const { r } = await go(
      incidentWorld({ attempt: 1, files: TOOLING, head: INCIDENT.lastGreen })
    );
    expect(r.rerun).toBeUndefined();
  }, 60_000);
});

describe("red-main.yml: the re-run job", () => {
  const wf = readFileSync(join(REPO, RECORD_WORKFLOW), "utf8");
  const block =
    /\n {2}rerun:\n([\s\S]*?)(?=\n {2}[a-z-]+:\n)/.exec(
      wf.slice(wf.indexOf("\njobs:\n"))
    )?.[1] ?? "";

  it("runs only on the name job's re-run output, holds actions: write and checks: write only, checks nothing out", () => {
    expect(block).toContain("needs: name");
    expect(block).toContain("if: ${{ needs.name.outputs.rerun == 'true' }}");
    expect(block).toMatch(
      /\n {4}permissions:\n(?: {6}#.*\n)* {6}actions: write\n(?: {6}#.*\n)* {6}checks: write\n(?! {6}\w)/
    );
    for (const s of [
      "actions/checkout",
      "secrets.",
      "node scripts",
      "environment:",
    ])
      expect(block, s).not.toContain(s);
  });

  it("refuses a run past attempt 1, re-runs every job (not --failed), notes it on the red commit", () => {
    expect(block).toContain('[ "$attempt" != "1" ]');
    expect(block).toContain(
      'gh api -X POST "repos/$REPO/actions/runs/$RUN_ID/rerun"'
    );
    expect(block).not.toContain("rerun-failed-jobs");
    expect(block).toContain('-f name="Red main: auto re-run"');
    expect(block).not.toContain(RECORD_CHECK); // never a record the sweep would read
  });

  it("the name job exports what the re-run job reads", () => {
    for (const o of ["rerun", "rerun_run", "rerun_sha", "rerun_text"])
      expect(wf).toContain(`${o}: \${{ steps.name.outputs.${o} }}`);
  });
});

// ── THE REPLAY (lane M5, 1 Dec 2026) ─────────────────────────────────────────
// Every red main of 31 Oct - 30 Nov whose culprit record said "revertable",
// run again through attribute → bisect → verdict. Before: 11 revertable, and
// only #629 and #689 were the PR the fix named; the other 9 would have
// reverted an innocent PR (sibling drift x5, a flake, a guard that caught an
// older clash) or one half of a clash. The probes answer what the fixture
// says each commit returns (observed in a bisect log, or derived from the fix
// PR's stated cause: `probeEvidence`). The fixture's rows DISCRIMINATE: each
// wrong row is revertable under the old rules (a one-commit range is high;
// the last all-green main is taken as passing; a culprit's own test counts).
const REPLAY = JSON.parse(
  readFileSync(
    join(REPO, "scripts/ci/__fixtures__/red-main-replay-2026-11.json"),
    "utf8"
  )
);
/** What the fixed finder must decide, per red commit. */
const AFTER: Record<string, { revert?: number; uncertain?: string }> = {
  fcc8e29b: { revert: 629 },
  fc86b562: { uncertain: "#653 changed" },
  "37694ffc": { revert: 689 },
  "2cb0712b": { uncertain: "fails at the last all-green main" },
  "7dfed19b": { uncertain: "#833 changed" },
  "94a90330": { uncertain: "fails at the last all-green main" },
  e27832e0: { uncertain: "fails at the last all-green main" },
  cf965005: { uncertain: "fails at the last all-green main" },
  ae5729eb: { uncertain: "fails at the last all-green main" },
  "212fc51f": { uncertain: "did not fail when run alone" },
  "2c109408": { uncertain: "#1466 changed" },
};

async function replay(ep: any, deps: any) {
  const candidates = ep.candidates.map((c: any) => ({
    sha: c.sha,
    pr: c.pr,
    files: c.changedFailing,
  }));
  const failing = ep.failing.map((f: any) => ({ ...f }));
  const at = (s: string) => candidates.findIndex((c: any) => c.sha === s);
  const from =
    ep.failsFrom == null || ep.failsFrom === "base"
      ? null
      : candidates.findIndex((c: any) => c.pr === ep.failsFrom);
  const probe = async (s: string, files: string[]) =>
    new Map(
      files.map((f) => [
        f,
        ep.failsFrom === "base" ||
        (from != null && s !== ep.lastGreen && at(s) >= from)
          ? "fail"
          : "pass",
      ])
    );
  const attribution = attribute(failing, candidates, deps);
  const toBisect = needsBisect(failing, attribution).map((f: any) => f.file);
  const { results } = await bisect(
    candidates.map((c: any) => c.sha),
    toBisect,
    probe,
    { hints: bisectHints(toBisect, attribution), base: ep.lastGreen }
  );
  return verdict({
    failing,
    candidates: candidates.map((c: any) => ({
      ...c,
      touchesFailing: touchesFailing(c.files, failing),
    })),
    attribution,
    bisected: results,
    lastGreen: ep.lastGreen,
    silentJobs: [],
  });
}

describe("replay: 30 days of recorded red main, 0 reverts of a PR the fix did not name", () => {
  const eps = REPLAY.episodes;

  it("the fixture is the whole recorded set and discriminates (before: 11 revertable, 9 not the fix's culprit)", () => {
    expect(eps).toHaveLength(11);
    expect(Object.keys(AFTER).sort()).toEqual(
      eps.map((e: any) => e.redSha.slice(0, 8)).sort()
    );
    expect(eps.every((e: any) => e.recorded.revertable)).toBe(true);
    const wrong = eps.filter((e: any) => e.recorded.blamed !== e.truth.culprit);
    expect(wrong.map((e: any) => e.recorded.blamed)).toEqual([
      653, 819, 833, 852, 1117, 1184, 1296, 1371, 1466,
    ]);
  });

  it("after: reverts only #629 and #689, the PRs their fixes named; every other red is uncertain, for the reason it really had", async () => {
    const deps = { ...CHECKOUT, isTripwire };
    const reverted: number[] = [];
    for (const ep of eps) {
      const key = ep.redSha.slice(0, 8);
      const v = await replay(ep, deps);
      const why = [...v.why, ...v.unattributed.map((u: any) => u.why)].join(
        "; "
      );
      if (v.revertable) {
        reverted.push(v.culprits[0].pr);
        expect(v.culprits[0].pr, key).toBe(ep.truth.culprit);
        expect(AFTER[key].revert, `${key}: ${why}`).toBe(v.culprits[0].pr);
      } else expect(why, key).toContain(AFTER[key].uncertain);
    }
    expect(reverted).toEqual([629, 689]);
  }, 60_000);

  it("30 Nov (#1466 + #1460, run 46477080092 at 2c109408f): #1466 is named as a suspect with the failing step, and not reverted", async () => {
    const ep = eps.find((e: any) => e.runId === 46477080092);
    const v = await replay(ep, { ...CHECKOUT, isTripwire });
    expect(v.revertable).toBe(false);
    expect(v.culprits.map((c: any) => c.pr)).toEqual([1466]);
    expect(v.culprits[0].files[0].check).toBe("Full suite");
    const text = culpritComment({
      record: {
        ...v,
        redSha: ep.redSha,
        runUrl: "https://ci/46477080092",
        failing: ep.failing,
      },
      culprit: { ...v.culprits[0], namedAt: iso(NAMED) },
      revertable: v.revertable,
    });
    expect(text).toContain("Uncertain: no automatic revert");
    expect(text).toContain("Failing step: Full suite");
    expect(text).toContain("Suspects named for this red: #1466");
    expect(text).not.toContain("fix/main-red-revert-");
  }, 60_000);
});
