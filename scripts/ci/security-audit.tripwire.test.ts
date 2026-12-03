/**
 * An advisory is MAIN's red to own, never every PR's (founder, 2026-12-02;
 * scripts/ci/security-audit.mjs). Pinned here:
 *   1. compare: a PR is red ONLY for a high/critical advisory its head adds
 *      against its base; one already on the base is main's (never red); no
 *      base or an unreadable one counts every head advisory (fail closed).
 *   2. the wiring, DERIVED from .github/workflows/*.yml and the scripts: no
 *      bare `pnpm audit` anywhere; every compare call site is given the
 *      event's base; every release door (each docker-publish.yml job after
 *      ci-gate) waits on the `full` audit; a schedule runs `own`.
 *   3. own: one `security` issue per advisory, titled for the one-owner rule.
 * Offline: the reports are `pnpm audit --prod --json` output (pnpm 10.28.0),
 * TRIMMED from real runs on 2026-12-02: ff4524f2 (main before #1503, ws
 * GHSA-37g9-w4hg-h9qr high) and baeb8d61 (main after it). No registry call.
 *
 * NOT COVERED: that the npm registry answers (the step fails, exit 2, when it
 * does not: a failed audit is never green); that GitHub evaluates the
 * AUDIT_BASE_SHA expression to the event's base (read as text here; proven by
 * a CI run: PR #1510's Preflight logged AUDIT_BASE_SHA = its base); that the
 * issue writes succeed (they run on main's schedule). The bare-audit scans
 * read .github/workflows, .github/actions and scripts/{,ci}/*.{mjs,js,sh};
 * they do NOT see package.json scripts, .husky, a single-quoted ['audit'] or a
 * command string built at runtime. Every release door is checked through the
 * `needs` graph, job-level continue-on-error and status functions in `if:`;
 * workflows other than docker-publish.yml (publish-types.yml publishes npm
 * types, never audited) and a release cut from a commit older than this check
 * are out of scope.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ISSUE_LABEL,
  ISSUE_PREFIX,
  compareAudit,
  compareSets,
  issueTitle,
  issuePlan,
  parseAudit,
  resolveBase,
  // @ts-expect-error — plain ESM script, no declarations
} from "./security-audit.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { CHECKS } from "../preflight.mjs";

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const SCRIPT = join(REPO, "scripts/ci/security-audit.mjs");
const FIX = join(REPO, "scripts/ci/__fixtures__/security-audit");
const WS_HEAD = join(FIX, "ff4524f2-ws.json"); // ws high + qs low
const CLEAN = join(FIX, "baeb8d61-main.json"); // qs low only
const WS = "GHSA-37g9-w4hg-h9qr";

type Adv = { key: string; severity: string; module: string };
const report = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const set = (r: unknown) => parseAudit(JSON.stringify(r)) as Map<string, Adv>;
const keys = (xs: Adv[]) => xs.map((a) => a.key);
const tmp = mkdtempSync(join(tmpdir(), "security-audit-test-"));
const write = (name: string, r: unknown) => {
  const f = join(tmp, name);
  writeFileSync(f, JSON.stringify(r));
  return f;
};
const cli = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_ACTIONS: "",
      GITHUB_STEP_SUMMARY: "",
      ...env,
    },
  });

describe("security-audit: the advisory set (real pnpm --json shape)", () => {
  it("keeps high and critical, keyed by GHSA, and drops the rest", () => {
    const head = set(report(WS_HEAD));
    expect([...head.keys()]).toEqual([WS]); // the low qs advisory is dropped
    expect(head.get(WS)).toMatchObject({
      severity: "high",
      module: "ws",
      vulnerable: ">=8.0.0 <8.23.0",
      versions: ["8.21.0"],
      paths: ["apps__api>ws"],
    });
    expect(set(report(CLEAN)).size).toBe(0);
  });

  it("an npm-only advisory (no GHSA) is keyed by its npm id", () => {
    const r = report(WS_HEAD);
    for (const a of Object.values(r.advisories) as Record<string, unknown>[])
      a.github_advisory_id = null;
    expect([...set(r).keys()]).toEqual(["npm:1251030"]);
  });

  it("an error printed instead of a report is never an empty set", () => {
    expect(() =>
      parseAudit(
        "ERR_PNPM_AUDIT_BAD_RESPONSE  The audit endpoint responded with 503"
      )
    ).toThrow(/not a pnpm audit report/);
    expect(() => parseAudit("{}")).toThrow(/no `advisories`/);
    expect(() => parseAudit("")).toThrow(/not a pnpm audit report/);
  });
});

describe("security-audit compare: red only for what the change ADDS", () => {
  const head = () => set(report(WS_HEAD));
  // Each row rules out a rule: the bare audit (row 1), "never red" (row 2),
  // "no base = green" (row 3), keying by package (row 4).
  it("1. the advisory is already on the base (main's): not red", () => {
    const r = compareSets(head(), head());
    expect(r.red).toBe(false);
    expect(keys(r.introduced)).toEqual([]);
    expect(keys(r.preexisting)).toEqual([WS]);
  });

  it("2. the change adds it (base clean): red, named", () => {
    const r = compareSets(head(), set(report(CLEAN)));
    expect(r.red).toBe(true);
    expect(keys(r.introduced)).toEqual([WS]);
    expect(keys(r.preexisting)).toEqual([]);
  });

  it("3. no base, or a base that could not be read: every advisory counts", () => {
    const r = compareSets(head(), null);
    expect(r.red).toBe(true);
    expect(keys(r.introduced)).toEqual([WS]);
  });

  it("4. the base has ANOTHER advisory of the same package: still red", () => {
    const base = report(WS_HEAD);
    const ws = base.advisories["1251030"];
    ws.github_advisory_id = "GHSA-aaaa-bbbb-cccc";
    ws.id = 1;
    const r = compareSets(head(), set(base));
    expect(keys(r.introduced)).toEqual([WS]);
  });

  it("5. the level stays --audit-level=high: moderate added is not red, critical added is", () => {
    const moderate = report(WS_HEAD);
    moderate.advisories["1251030"].severity = "moderate";
    expect(compareSets(set(moderate), set(report(CLEAN))).red).toBe(false);
    const critical = report(WS_HEAD);
    critical.advisories["1251030"].severity = "critical";
    expect(compareSets(set(critical), set(report(CLEAN))).red).toBe(true);
  });

  it("the base: AUDIT_BASE_SHA set and empty or zeros = none; a flag wins", async () => {
    expect(await resolveBase({ env: { AUDIT_BASE_SHA: "" } })).toBeNull();
    expect(
      await resolveBase({ env: { AUDIT_BASE_SHA: "0".repeat(40) } })
    ).toBeNull();
    expect(await resolveBase({ env: { AUDIT_BASE_SHA: "ff4524f2" } })).toBe(
      "ff4524f2"
    );
    expect(
      await resolveBase({ flag: "abc1234", env: { AUDIT_BASE_SHA: "" } })
    ).toBe("abc1234");
  });

  it("compareAudit with no base never reads a base and fails closed", async () => {
    const r = await compareAudit({ base: null, headJson: WS_HEAD });
    expect(r.red).toBe(true);
    expect(r.baseNote).toMatch(/no base/);
  });

  it("a base that cannot be read (or an unsafe ref) fails closed, never green", async () => {
    for (const base of ["bad ref!", "--output"]) {
      const r = await compareAudit({ base, headJson: WS_HEAD });
      expect(r.red, base).toBe(true);
      expect(keys(r.introduced)).toEqual([WS]);
      expect(r.baseNote).toMatch(/unreadable.*refusing ref/);
    }
  });

  it("the CLI (the seam ci.yml runs): exit 1 naming the added advisory, 0 for main's", () => {
    const env = { AUDIT_BASE_SHA: "" };
    const added = cli(
      ["compare", `--head-json=${WS_HEAD}`, `--base-json=${CLEAN}`],
      env
    );
    expect(added.status, added.stderr).toBe(1);
    expect(added.stdout).toContain(`ADDED  high ${WS} ws`);
    const mains = cli(
      ["compare", `--head-json=${WS_HEAD}`, `--base-json=${WS_HEAD}`],
      env
    );
    expect(mains.status, mains.stderr).toBe(0);
    expect(mains.stdout).toContain(`MAIN'S high ${WS} ws`);
    const clean = cli(
      ["compare", `--head-json=${CLEAN}`, `--base-json=${WS_HEAD}`],
      env
    );
    expect(clean.status, clean.stderr).toBe(0);
  });

  it("the CLI in CI annotates: an error for an added one, a warning for main's", () => {
    const env = { AUDIT_BASE_SHA: "", GITHUB_ACTIONS: "true" };
    expect(
      cli(["compare", `--head-json=${WS_HEAD}`, `--base-json=${CLEAN}`], env)
        .stdout
    ).toMatch(
      new RegExp(
        `^::error title=Security advisory added by this change ${WS}::`,
        "m"
      )
    );
    expect(
      cli(["compare", `--head-json=${WS_HEAD}`, `--base-json=${WS_HEAD}`], env)
        .stdout
    ).toMatch(
      new RegExp(
        `^::warning title=Security advisory already on main ${WS}::.*"${ISSUE_PREFIX}${WS}"`,
        "m"
      )
    );
  });

  it("full (the release): red for ANY open high advisory, whatever the base", () => {
    expect(cli(["full", `--head-json=${WS_HEAD}`]).status).toBe(1);
    expect(cli(["full", `--head-json=${CLEAN}`]).status).toBe(0);
    const broken = write("broken.txt", "ERR_PNPM_AUDIT_BAD_RESPONSE 503");
    // Not a report: exit 2, never 0 (a failed audit releases nothing).
    expect(cli(["full", `--head-json=${broken}`]).status).not.toBe(0);
  });
});

describe("preflight security-audit: the same verdict, the event's base", () => {
  const check = CHECKS.find((c: { id: string }) => c.id === "security-audit");
  const seen: unknown[] = [];
  // The REAL compareAudit, driven from the fixture reports, through the check.
  const via =
    (headJson: string, baseJson?: string) => (o: Record<string, unknown>) => {
      seen.push(o.base);
      return compareAudit({
        ...o,
        headJson,
        baseJson,
        base: baseJson ? o.base : null,
      });
    };

  it("is a tier-0 check that annotates its warning on the PR", () => {
    expect(check?.tier).toBe(0);
    expect(check?.annotate).toBe(true);
    expect(check?.mirrors).toBe("Full suite (shard 1/4) › Security Audit");
  });

  it("added: FAIL; main's: WARN (never red); none: PASS; unaudited: WARN", async () => {
    const env = { AUDIT_BASE_SHA: "baeb8d61a8" };
    const added = await check.run({ env, compareAudit: via(WS_HEAD, CLEAN) });
    expect(added.verdict).toBe("FAIL");
    expect(added.detail).toContain(WS);
    const mains = await check.run({ env, compareAudit: via(WS_HEAD, WS_HEAD) });
    expect(mains.verdict).toBe("WARN");
    expect(mains.detail).toMatch(/main's red, not this change's/);
    expect(
      (await check.run({ env, compareAudit: via(CLEAN, WS_HEAD) })).verdict
    ).toBe("PASS");
    const failed = await check.run({
      env,
      compareAudit: async () => ({ error: "could not audit (exit 1): 503" }),
    });
    expect(failed.verdict).toBe("WARN");
    expect(seen).toEqual(["baeb8d61a8", "baeb8d61a8", "baeb8d61a8"]);
  });

  it("no base (a new branch): an advisory is the change's", async () => {
    const r = await check.run({
      env: { AUDIT_BASE_SHA: "0".repeat(40) },
      compareAudit: via(WS_HEAD),
    });
    expect(r.verdict).toBe("FAIL");
  });
});

describe("security-audit own: one `security` issue per advisory on main", () => {
  const advisories = () => set(report(WS_HEAD));
  const issue = (
    n: number,
    title: string,
    labels = [ISSUE_LABEL],
    pr = false
  ) => ({
    number: n,
    title,
    labels: labels.map((name) => ({ name })),
    ...(pr ? { pull_request: { url: "x" } } : {}),
  });

  it("the title is what 'one owner per red' looks for", () => {
    expect(ISSUE_PREFIX).toBe("main red: security advisory ");
    expect(issueTitle(advisories().get(WS))).toBe(
      `main red: security advisory ${WS}`
    );
    expect(ISSUE_LABEL).toBe("security");
  });

  it("opens one, keeps an existing one, closes one main no longer reports", () => {
    expect(issuePlan(advisories(), []).open.map(issueTitle)).toEqual([
      `${ISSUE_PREFIX}${WS}`,
    ]);
    const kept = issuePlan(advisories(), [issue(7, `${ISSUE_PREFIX}${WS}`)]);
    expect(kept.open).toEqual([]);
    expect(kept.keep.map((i: { number: number }) => i.number)).toEqual([7]);
    const gone = issuePlan(set(report(CLEAN)), [
      issue(7, `${ISSUE_PREFIX}${WS}`),
    ]);
    expect(gone.close.map((i: { number: number }) => i.number)).toEqual([7]);
  });

  it("never counts a pull request, an unlabelled issue or another title as the owner", () => {
    const plan = issuePlan(advisories(), [
      issue(8, `${ISSUE_PREFIX}${WS}`, [ISSUE_LABEL], true),
      issue(9, `${ISSUE_PREFIX}${WS}`, []),
      issue(10, `fix: main red: patch ws`),
    ]);
    expect(plan.open.map(issueTitle)).toEqual([`${ISSUE_PREFIX}${WS}`]);
    expect(plan.close).toEqual([]);
  });

  it("an owner whose title was edited still owns its advisory (never closed by mistake)", () => {
    const plan = issuePlan(advisories(), [
      issue(11, `${ISSUE_PREFIX}${WS} (fixing in #1600)`),
    ]);
    expect(plan.open).toEqual([]);
    expect(plan.close).toEqual([]);
    expect(plan.keep.map((i: { number: number }) => i.number)).toEqual([11]);
  });

  it("the CLI plans offline (--issues-json) and writes nothing", () => {
    const issues = write("issues.json", [
      issue(3, `${ISSUE_PREFIX}GHSA-old0-0000-0000`),
    ]);
    const r = cli(["own", `--head-json=${WS_HEAD}`, `--issues-json=${issues}`]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "")).toEqual({
      open: [`${ISSUE_PREFIX}${WS}`],
      keep: [],
      close: [3],
    });
  });
});

// ── the wiring, derived from the workflows ───────────────────────────────────
type Job = {
  file: string;
  id: string;
  needs: string[];
  block: string;
  steps: string[];
};
const WF_DIR = join(REPO, ".github/workflows");
const workflows = readdirSync(WF_DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ file: f, text: readFileSync(join(WF_DIR, f), "utf8") }));
// Composite actions run steps too: a bare audit there counts.
const ACTIONS_DIR = join(REPO, ".github/actions");
const actions = readdirSync(ACTIONS_DIR, { recursive: true })
  .map(String)
  .filter((f) => /(^|\/)action\.ya?ml$/.test(f))
  .map((f) => ({
    file: `actions/${f}`,
    text: readFileSync(join(ACTIONS_DIR, f), "utf8"),
  }));
const jobsOf = (file: string, text: string): Job[] =>
  text
    .slice(text.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[A-Za-z0-9_-]+:\s*\n)/)
    .slice(1)
    .map((block) => {
      const inline = /^ {4}needs: (.+)$/m.exec(block)?.[1];
      const list = /^ {4}needs:\s*\n((?: {6}- .+\n?)+)/m.exec(block)?.[1];
      const needs = inline
        ? inline
            .replace(/[[\]]/g, "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [...(list ?? "").matchAll(/^ {6}- (.+)$/gm)].map((m) => m[1].trim());
      return {
        file,
        id: /^ {2}([A-Za-z0-9_-]+):/.exec(block)?.[1] ?? "",
        needs,
        block,
        steps: (block.split(/^ {4}steps:\n/m)[1] ?? "")
          .split(/^ {6}- /m)
          .slice(1),
      };
    });
const allJobs = workflows.flatMap((w) => jobsOf(w.file, w.text));
const CALL = /node scripts\/ci\/security-audit\.mjs (compare|full|own)\b/;
const calls = allJobs.flatMap((j) =>
  j.steps
    .filter((s) => CALL.test(s))
    .map((s) => ({ job: j, step: s, mode: CALL.exec(s)?.[1] }))
);
// A bare audit: `pnpm audit` on a line that is not a comment.
const BARE = /^(?!\s*#).*\bpnpm\s+audit\b/m;
const AUDIT_BASE =
  "AUDIT_BASE_SHA: ${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha || github.event.before }}";

describe("the audit wiring (derived from .github/workflows)", () => {
  it("the scans are not vacuous", () => {
    expect(workflows.length).toBeGreaterThan(8);
    expect(allJobs.length).toBeGreaterThan(20);
    expect(workflows.map((w) => w.file)).toContain("ci.yml");
    // Self-check: the patterns still see literal samples of what they hunt.
    expect(BARE.test("        run: pnpm audit --prod --audit-level=high")).toBe(
      true
    );
    expect(BARE.test("      # `pnpm audit` needs pnpm")).toBe(false);
    expect(
      CALL.exec("        run: node scripts/ci/security-audit.mjs compare")?.[1]
    ).toBe("compare");
  });

  it("no workflow runs a bare `pnpm audit` (it would red every PR again)", () => {
    expect(actions.length).toBeGreaterThanOrEqual(1);
    expect(
      [...workflows, ...actions]
        .filter((w) => BARE.test(w.text))
        .map((w) => w.file)
    ).toEqual([]);
  });

  it("no script but security-audit.mjs spawns the audit", () => {
    const scripts = ["scripts", "scripts/ci"].flatMap((d) =>
      readdirSync(join(REPO, d))
        .filter((f) => /\.(mjs|js|sh)$/.test(f))
        .map((f) => join(d, f))
    );
    expect(scripts.length).toBeGreaterThan(20);
    // A spawn is an argv array starting with "audit" (.mjs/.js) or a
    // `pnpm audit` command line (.sh). Prose in a string ("fix: pnpm audit
    // --prod …") is not a spawn; a shell string built at runtime is NOT SEEN.
    const SPAWN = {
      js: /\[\s*"audit"\s*,/,
      sh: /^(?!\s*#).*\bpnpm\s+audit\b/m,
    };
    expect(
      SPAWN.js.test('sh("pnpm", ["audit", "--prod", "--audit-level=high"]')
    ).toBe(true);
    const spawning = scripts.filter((f) =>
      (f.endsWith(".sh") ? SPAWN.sh : SPAWN.js).test(
        readFileSync(join(REPO, f), "utf8")
      )
    );
    expect(spawning).toEqual(["scripts/ci/security-audit.mjs"]);
  });

  it("each mode is called where it belongs", () => {
    const where = calls
      .map((c) => `${c.job.file}:${c.job.id}:${c.mode}`)
      .sort();
    expect(where).toEqual(
      [
        "ci.yml:full-suite-shard:compare",
        "docker-publish.yml:release-checks:full",
        "security-audit.yml:own:own",
      ].sort()
    );
  });

  it("every compare call site (and the Preflight step) is given the event's base", () => {
    const preflightSteps = allJobs.flatMap((j) =>
      j.steps.filter((s) => /node scripts\/preflight\.mjs --ci/.test(s))
    );
    const sites = [
      ...calls.filter((c) => c.mode === "compare").map((c) => c.step),
      ...preflightSteps,
    ];
    expect(preflightSteps.length).toBeGreaterThanOrEqual(1);
    for (const s of sites) {
      expect(s).toContain(AUDIT_BASE);
      // Without it a shallow runner cannot read the base: every PR red again.
      expect(s).toContain("GH_TOKEN: ${{ github.token }}");
    }
  });

  it("every release door waits on the `full` audit, which nothing skips", () => {
    const jobs = allJobs.filter((j) => j.file === "docker-publish.yml");
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const reaches = (
      id: string,
      target: string,
      seen = new Set<string>()
    ): boolean =>
      id === target ||
      (!seen.has(id) &&
        (byId.get(id)?.needs ?? []).some((n) =>
          reaches(n, target, seen.add(id))
        ));
    const doors = jobs.filter(
      (j) => j.id !== "ci-gate" && j.id !== "release-checks"
    );
    expect(doors.length).toBeGreaterThanOrEqual(4); // the build jobs, publish, notify
    // A job's own `if:` (one line, or a folded block under it).
    const jobIf = (j: Job) =>
      /^ {4}if:(.*(?:\n {6,}.*)*)/m.exec(j.block)?.[1] ?? "";
    expect(jobIf(byId.get("release-checks") as Job)).toMatch(/event_name/);
    for (const j of doors) {
      expect(reaches(j.id, "release-checks"), j.id).toBe(true);
      // A status function would run the door after a red audit.
      expect(jobIf(j), j.id).not.toMatch(/\b(always|cancelled|failure)\(\)/);
    }
    for (const j of [...doors, byId.get("release-checks") as Job])
      expect(j.block, j.id).not.toMatch(/^ {4}continue-on-error:/m);
    const step = calls.find((c) => c.mode === "full")?.step ?? "";
    expect(step).not.toMatch(/^\s*(if|continue-on-error):/m);
    const rc = byId.get("release-checks");
    const order = (rc?.steps ?? []).map((s) =>
      CALL.test(s)
        ? "audit"
        : /docker\/build-push-action/.test(s)
          ? "build"
          : ""
    );
    expect(order.indexOf("audit")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("audit")).toBeLessThan(order.indexOf("build"));
  });

  it("a schedule owns main's advisories with issue write access", () => {
    const own =
      workflows.find((w) => w.file === "security-audit.yml")?.text ?? "";
    // A comment line may sit between `schedule:` and its cron.
    expect(own).toMatch(/^ {2}schedule:\n(?: {4}#.*\n)* {4}- cron: "[^"]+"/m);
    expect(own).toMatch(/^ {6}issues: write$/m);
    expect(own).toContain(
      'node scripts/ci/security-audit.mjs own --repo="$REPO"'
    );
  });
});
