/**
 * ci-changes.mjs decides which CI checks a change may skip. A wrong "skip" lets
 * a change merge unchecked, so this file pins the decision, guards the one
 * list that can go stale (the docs-only paths, which must be paths no test
 * reads), and reads ci.yml to prove every required check RUNS and passes a
 * skipped tier only through an explicit, logged "Not affected" step.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM script, no declarations
import {
  BASELINE,
  COMMITTED_PLAN,
  NEAR_HOPS,
  ROOT_FULL,
  SUITE_NEUTRAL,
  TEST_FILE,
  loadGraph,
  packageJsonInert,
  selectTier,
  suiteDirs,
} from "./ci/affected.mjs";
import {
  MAIN_SHARDS,
  SELECTION_MAX_SHARDS,
  loadShardPlan,
  ownerDir,
  selectionProblems,
  // @ts-expect-error — plain ESM script, no declarations
} from "./test-ratchet-shards.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { isTripwire } from "./tripwire-discovery.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { TEST_FILE as GRAPH_TEST_FILE, reach } from "./ci/import-graph.mjs";
import {
  QUEUED_BASES,
  QUEUE_MAX_SHARDS,
  QUEUE_REUSE_CHECKS,
  TESTED_SCOPE_STEP,
  TESTED_STEP,
  decide,
  siblingTests,
  queueFull,
  isDocsOnly,
  isImageInput,
  queuePrNumber,
  changedFiles,
  addedFiles,
  withoutDeletedTests,
  collectionInert,
  sidesOf,
  reusableRun,
  redAtBase,
  newFailuresInLog,
  shardMatrix,
  withPlan,
  suitesPassed,
  summary,
  withSiblingPinReaders,
  movedPins,
  namesSibling,
  siblingReaderFiles,
  // @ts-expect-error — plain ESM script, no declarations
} from "./ci-changes.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { isInfraPath } from "./ci/merge-bot.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const none = () => [];
// The real graph of this checkout: the decision under test is the one CI makes
// (ci-changes.mjs tierOfCheckout: the tier, then its shard plan).
const graph = loadGraph(REPO, isTripwire);
const SUITES: string[] = suiteDirs(REPO);
const countByDir: Record<string, number> = {};
for (const f of graph.imports.files as string[])
  if (TEST_FILE.test(f))
    countByDir[ownerDir(f)] = (countByDir[ownerDir(f)] ?? 0) + 1;
const allSuiteTests = (graph.imports.files as string[]).filter(
  (f) => TEST_FILE.test(f) && (isTripwire(f) || SUITES.includes(ownerDir(f)))
);
const shardPlan = loadShardPlan();
const everyTest = (graph.imports.files as string[]).filter((f) =>
  TEST_FILE.test(f)
);
// The production wrappers (ci-changes.mjs queueFull and withPlan), not a
// copy of them; a queue entry asks with `{ queue: true }` (tierOfCheckout).
const tierAt =
  (budgetSeconds?: number) =>
  (files: string[], { queue = false, near = false } = {}) => {
    const t = selectTier(files, graph, { near });
    return withPlan(queue ? queueFull(t) : t, {
      everyTest,
      suiteDirs: SUITES,
      plan: shardPlan,
      countByDir,
      ...(queue ? { maxShards: QUEUE_MAX_SHARDS } : {}),
      ...(budgetSeconds ? { budgetSeconds } : {}),
    });
  };
const tier = tierAt();
const pr = (files: string[] | null, extra = {}) =>
  decide({
    event: "pull_request",
    headRef: "fix/x",
    draft: false,
    files,
    siblingTests: none,
    tier,
    ...extra,
  });

describe("ci-changes: every check runs unless a narrow match says otherwise", () => {
  it("a push or a manual run checks everything (tier 2: main)", () => {
    for (const event of ["push", "workflow_dispatch"]) {
      const d = decide({
        event,
        headRef: "negctl/x",
        draft: true,
        files: ["docs/x.md"],
        siblingTests: none,
        tier,
      });
      expect([d.gate, d.image, d.suites, d.e2e, d.scope, d.negctl]).toEqual([
        true,
        true,
        true,
        true,
        "full",
        false,
      ]);
    }
  });

  it("unknown changed files check everything", () => {
    const d = pr(null);
    expect([d.gate, d.image, d.suites, d.e2e, d.scope]).toEqual([
      true,
      true,
      true,
      true,
      "full",
    ]);
  });

  it("no dependency graph (it failed to load): the full suite, never a guess", () => {
    const d = pr(["apps/pod-admin/app/x.tsx"], { tier: null });
    expect([d.suites, d.scope, d.e2e]).toEqual([true, "full", true]);
    expect(d.reason).toContain("could not be read");
  });

  // The image tiers (founder, 2026-10-29, decision ffaafe15): a PR or a
  // queue entry runs the Docker image and the deploy tests only when it
  // touches what they are made of; a push to main always does (the push row
  // above). Each row is one the old deny-list (IMAGE_NEUTRAL) or an
  // always-on rule decides differently.
  it("a source-only PR: no image (application source, its tests, a CI script, a tsconfig)", () => {
    for (const files of [
      ["packages/api/src/routers/x.ts", "packages/api/src/routers/x.test.ts"],
      // Not application source: the old deny-list ran the image for these.
      ["scripts/ci/affected.mjs"],
      ["packages/api/tsconfig.json"],
      ["scripts/smoke-test.sh"],
    ]) {
      const d = pr(files);
      expect([d.gate, d.image, d.suites], files.join()).toEqual([
        true,
        false,
        true,
      ]);
      expect(d.reason).toContain("Docker image and deploy tests not affected");
      expect(d.imageWhy).toContain("IMAGE_INPUTS");
    }
  });

  it("a Dockerfile, a lockfile or anything else the image is made of: the image", () => {
    for (const f of [
      "deploy/Dockerfile",
      "apps/pod-admin/Dockerfile",
      ".dockerignore",
      "pnpm-lock.yaml",
      "package.json",
      "packages/api/package.json",
      "packages/database/migrations/0400_x.sql",
      "packages/database/src/schema/x.ts",
      "packages/api/src/services/skills/runner/index.ts",
      "packages/api/tsup.provision.config.ts",
      "skills/synap/SKILL.md",
      "kratos/kratos.yml",
      "deploy/__tests__/x.test.sh",
      "synap",
      "scripts/skill-runner-sandbox-smoke.mjs",
      "scripts/ci/image-smoke.sh",
      ".github/workflows/ci.yml",
      ".github/workflows/docker-publish.yml",
    ]) {
      expect(isImageInput(f), f).toBe(true);
      const d = pr(["packages/api/src/x.ts", f]);
      expect(d.image, f).toBe(true);
      expect(d.imageWhy, f).toBe("");
    }
  });

  it("unknown changed files and every push run the image", () => {
    expect(pr(null).image).toBe(true);
    for (const event of ["push", "workflow_dispatch", "schedule"])
      expect(
        decide({
          event,
          headRef: "main",
          draft: false,
          files: ["packages/api/src/x.ts"],
          siblingTests: none,
          tier,
        }).image,
        event
      ).toBe(true);
  });

  it("a merge-queue entry follows the same rule, whether or not its PR's suites passed", () => {
    const q = (files: string[] | null, suitesPassed: boolean) =>
      decide({
        event: "merge_group",
        headRef: "",
        draft: false,
        files,
        siblingTests: none,
        tier,
        queue: { pr: 480, headSha: "fc6b05901", suitesPassed, reuse: null },
      });
    for (const passed of [true, false]) {
      expect(q(["packages/api/src/x.ts"], passed).image, `${passed}`).toBe(
        false
      );
      expect(q(["packages/api/src/x.ts"], passed).reason).toContain(
        "not affected"
      );
      expect(q(["deploy/Dockerfile"], passed).image, `${passed}`).toBe(true);
      expect(q(["pnpm-lock.yaml"], passed).image, `${passed}`).toBe(true);
      expect(q(null, passed).image, `${passed}`).toBe(true);
    }
  });

  // DERIVED: what deploy/Dockerfile copies and builds, and every repo path a
  // deploy test reads, must be an image input. A new COPY or a new
  // "$HERE/<path>" in a deploy test joins the check by existing.
  describe("IMAGE_INPUTS covers what the image and the deploy tests read", () => {
    const dockerfile = readFileSync(join(REPO, "deploy/Dockerfile"), "utf8");
    // `x/*` → `x/x`: a sample path under a glob.
    const sample = (p: string) => p.replace(/\*/g, "x");

    it("every source deploy/Dockerfile copies, the manifests it reads and the configs it builds", () => {
      const sources: string[] = [];
      for (const m of dockerfile.matchAll(/^COPY (.+)$/gm)) {
        const words = m[1].split(/\s+/).filter((w) => !w.startsWith("--"));
        const from = /--from=(\w+)/.exec(m[1])?.[1];
        for (const w of words.slice(0, -1)) {
          if (w === ".") continue; // the whole context: built, then copied
          if (from === "manifests") continue; // the stage below
          const path = from ? w.replace(/^\/app\//, "") : w;
          // Build outputs of `pnpm turbo build`, `pnpm deploy`: their inputs
          // are application source, which the Build step already checks.
          if (
            /(^|\/)dist(\/|$)/.test(path) ||
            /^deploy\/(api|realtime)$/.test(path)
          )
            continue;
          sources.push(path);
        }
      }
      const manifests = /for f in ([^;]+); do/.exec(dockerfile)?.[1] ?? "";
      sources.push(...manifests.split(/\s+/).filter(Boolean));
      for (const m of dockerfile.matchAll(/--config ([\w./-]+)/g))
        sources.push(`packages/api/${m[1]}`);
      // Non-vacuity: the scan still sees a literal sample of each form.
      expect(sources).toEqual(
        expect.arrayContaining([
          "pnpm-lock.yaml",
          "kratos",
          "packages/database/migrations/*.sql",
          "skills",
          "apps/*/package.json",
          "packages/api/tsup.provision.config.ts",
        ])
      );
      for (const src of sources) {
        const path = sample(src);
        const isDir =
          existsSync(join(REPO, path)) &&
          statSync(join(REPO, path)).isDirectory();
        const probe = isDir ? `${path}/x` : path;
        expect(isImageInput(probe), `${src} (deploy/Dockerfile)`).toBe(true);
      }
    });

    it("every repo path a deploy test reads", () => {
      const tests = execFileSync(
        "git",
        ["ls-files", "deploy/__tests__/*.test.sh"],
        {
          cwd: REPO,
          encoding: "utf8",
        }
      )
        .split("\n")
        .filter(Boolean);
      expect(tests.length).toBeGreaterThanOrEqual(30);
      const read = new Map<string, string>();
      for (const t of tests) {
        const src = readFileSync(join(REPO, t), "utf8");
        for (const m of src.matchAll(
          /\$\{?HERE\}?\/([A-Za-z0-9_.][A-Za-z0-9_./-]*)/g
        )) {
          const rel = m[1].replace(/\/$/, "");
          // HERE is the repo root in most tests, deploy/ in a few.
          for (const base of ["", "deploy/"]) {
            const path = normalize(`${base}${rel}`).replace(/\/$/, "");
            if (path.startsWith("..")) continue; // a sibling repo
            if (existsSync(join(REPO, path)) && !read.has(path))
              read.set(path, t);
          }
        }
      }
      // Non-vacuity: paths outside deploy/ that tests are known to read.
      expect([...read.keys()]).toEqual(
        expect.arrayContaining([
          "synap",
          "kratos",
          "apps/api/src/index.ts",
          "scripts/check-migrations-forward-only.mjs",
          ".github/workflows/docker-publish.yml",
          "packages/api/src/services/skills/runner",
        ])
      );
      // A directory a test reads under a NAME it computes ("$HERE/<dir>/$x").
      // What it reads there is pinned by the rows below, not by the scan.
      const COMPUTED_UNDER: Record<string, string[]> = {
        // install-manifest-signature: the workflow named in the signer identity.
        ".github/workflows": [".github/workflows/docker-publish.yml"],
        // kratos-recovery-config: `for page in recovery settings/security`.
        "apps/pod-admin/app": [
          "apps/pod-admin/app/recovery/page.tsx",
          "apps/pod-admin/app/(admin)/settings/security/page.tsx",
        ],
      };
      // NOT COVERED, on purpose (measured): caddy-routes greps the WHOLE API
      // source for a header neither caddy nor the API may send
      // (X-XSS-Protection). Making apps/api/src an image input would run the
      // image for most PRs; a PR that adds that header is caught by main's
      // post-merge run and before any release.
      const SCANS_SOURCE: Record<string, string> = {
        "apps/api/src": "deploy/__tests__/caddy-routes.test.sh",
      };
      for (const [path, test] of read) {
        if (COMPUTED_UNDER[path]) {
          for (const f of COMPUTED_UNDER[path])
            expect(isImageInput(f), `${f} (${test})`).toBe(true);
          continue;
        }
        if (SCANS_SOURCE[path]) {
          expect(test).toBe(SCANS_SOURCE[path]);
          continue;
        }
        const probe = statSync(join(REPO, path)).isDirectory()
          ? `${path}/x`
          : path;
        expect(isImageInput(probe), `${path} (read by ${test})`).toBe(true);
      }
    });
  });

  it("a draft runs the Release gate, not the suites, and holds the suite checks red", () => {
    const d = pr(["packages/api/src/x.ts"], { draft: true });
    expect([d.gate, d.suites, d.e2e, d.draftHold]).toEqual([
      true,
      false,
      false,
      true,
    ]);
  });

  it("docs only skips everything; one non-doc file brings it back", () => {
    const docs = pr(["docs/DEVELOPER.md", "README.md"]);
    expect([docs.gate, docs.suites, docs.e2e, docs.scope]).toEqual([
      false,
      false,
      false,
      "none",
    ]);
    const mixed = pr(["docs/DEVELOPER.md", "CLAUDE.md"]);
    expect([mixed.gate, mixed.suites, mixed.scope]).toEqual([
      true,
      true,
      "selected",
    ]);
  });

  it("a docs-only file beside package source never widens the tier", () => {
    const src = "apps/pod-admin/app/(admin)/review/_lib/review-rows.ts";
    const d = pr([src, "README.md"]);
    expect(d.scope).toBe("selected");
    expect(d.selection?.tests).toEqual(pr([src]).selection?.tests);
  });

  it("files that tests read are never docs-only", () => {
    for (const f of [
      "CLAUDE.md",
      "AGENTS.md",
      "docs/decisions/capture-vs-library.md",
      "docs/reference/openapi.json",
      "docs/architecture/official-catalog-signing.md",
      "skills/synap/SKILL.md",
      ".claude/rules/guards-and-tests.md",
    ])
      expect(isDocsOnly(f), f).toBe(false);
  });

  it("a changed baseline .sql selects the migrations tests that read it by name (backend#2180)", () => {
    const got = siblingTests(
      "packages/database/migrations/0000_baseline_schema.sql"
    );
    for (const n of ["0469", "0476", "0506", "0528", "0534"])
      expect(got, n).toContain(
        `packages/database/src/migrations-${n}.pglite.test.ts`
      );
  });

  it("a negctl branch runs only its test files and their siblings", () => {
    const d = decide({
      event: "pull_request",
      headRef: "negctl/fix-x",
      draft: true,
      files: ["packages/api/src/a.ts", "packages/jobs/src/b.test.ts"],
      siblingTests: (f: string) =>
        f === "packages/api/src/a.ts" ? ["packages/api/src/a.test.ts"] : [],
      tier,
    });
    expect([d.gate, d.image, d.suites, d.e2e, d.negctl]).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(d.negctlTests).toEqual([
      "packages/api/src/a.test.ts",
      "packages/jobs/src/b.test.ts",
    ]);
  });
});

// The PR tier on the real graph (lane L8, 2026-10-29): test FILES the change
// reaches, every tripwire, root config full. Each row rules out a looser or a
// tighter rule: "the touched package and its dependents" (the tier before L8)
// fails row 1's exclusions; "only direct importers" fails row 1b; "shared
// code runs everything" fails row 2; "anything outside a package is full"
// fails row 3; "root config is a path like any other" fails row 4.
const nonTripwire = (tests: string[]) => tests.filter((f) => !isTripwire(f));
const MIGRATION =
  "packages/database/migrations/0372_inbound_deliveries_and_observation_keys.sql";
const tests = (d: { selection: { tests: string[] } | null }) =>
  d.selection?.tests ?? [];

describe("ci-changes: the PR tier on the real graph", () => {
  it("1. a pod-admin module: its importers' tests and every tripwire, no other package, no e2e", () => {
    const d = pr(["apps/pod-admin/app/(admin)/review/_lib/review-rows.ts"]);
    expect([d.scope, d.suites, d.e2e]).toEqual(["selected", true, false]);
    expect(tests(d)).toEqual(
      expect.arrayContaining([
        "apps/pod-admin/app/(admin)/review/_lib/review-rows.test.ts",
        "apps/pod-admin/app/(admin)/review/_lib/review-jobs.test.ts",
        ...graph.tripwires,
      ])
    );
    // Not the package: a pod-admin test that does not import it stays out.
    const all = graph.imports.files.filter(
      (f: string) => f.startsWith("apps/pod-admin/") && TEST_FILE.test(f)
    );
    expect(nonTripwire(tests(d)).length).toBeLessThan(
      nonTripwire(all).length / 2
    );
    expect(
      nonTripwire(tests(d)).every((f) => f.startsWith("apps/pod-admin/"))
    ).toBe(true);
    expect(d.reason).toContain("every tripwire");
  });

  it("1b. a library: its own tests and the tests of every importer, transitively", () => {
    const d = pr(["packages/governance-policy/src/index.ts"]);
    expect(d.scope).toBe("selected");
    for (const f of [
      // its own package's tests
      "packages/governance-policy/src/agent-hand-off.test.ts",
      // a test that imports it directly
      "packages/api/src/routers/proposals/__tests__/execute-executors.test.ts",
      // a test that reaches it through packages/api/src/access/grant-read.ts
      "packages/api/src/access/grant-read-coverage.tripwire.test.ts",
    ])
      expect(tests(d), f).toContain(f);
  });

  it("2. packages/types, packages/database and packages/core go through the graph", () => {
    for (const [f, reached] of [
      [
        "packages/types/src/vocabulary/index.ts",
        "packages/types/src/vocabulary/vocabulary.test.ts",
      ],
      [
        "packages/database/src/schema/entities.ts",
        "packages/database/src/migrations-0319.pglite.test.ts",
      ],
      ["packages/core/src/index.ts", "apps/api/src/dev-cwd.test.ts"],
      [
        // a test that walks its own package's src (review #522, finding 5)
        "packages/api/src/services/tracks/tracks-service.ts",
        "packages/api/src/notifications/notification-producer-allowlist.test.ts",
      ],
    ]) {
      const d = pr([f]);
      expect(d.scope, f).toBe("selected");
      expect(tests(d), `${f} → ${reached}`).toContain(reached);
      expect(tests(d).length, f).toBeLessThan(allSuiteTests.length);
    }
  });

  it("3. skills/, deploy/, .github/, scripts/ and read docs: the tests that read them, no full suite", () => {
    for (const [f, reached] of [
      [
        "skills/synap/SKILL.md",
        "packages/api/src/routers/hub-protocol/rest/skills-crud.create-projection.test.ts",
      ],
      [
        "deploy/docker-compose.yml",
        "apps/api/src/middleware/rate-limit-deploy-wiring.test.ts",
      ],
      [
        ".github/workflows/merge-bot.yml",
        "scripts/ci/merge-bot.tripwire.test.ts",
      ],
      ["scripts/preflight.mjs", "scripts/preflight.tripwire.test.ts"],
    ]) {
      const d = pr([f]);
      expect(d.scope, f).toBe("selected");
      expect(tests(d), `${f} → ${reached}`).toContain(reached);
      // Rules out "a narrowed path runs everything": far below the suite.
      expect(tests(d).length, f).toBeLessThan(allSuiteTests.length / 3);
    }
  });

  it("4. root config and the test runner run the full suite (each one, alone)", () => {
    for (const f of [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      "turbo.json",
      ".node-version",
      "tsconfig.json",
      "tsconfig.base.json",
      "vitest.config.ts",
      "scripts/test-ratchet.mjs",
      "scripts/test-ratchet-shards.mjs",
      "scripts/test-ratchet-retry.mjs",
      "scripts/tripwire-discovery.mjs",
      "scripts/test-floors.json",
      // the selector: a PR must never run its own weakened selection
      "scripts/ci-changes.mjs",
      "scripts/ci/affected.mjs",
      "scripts/ci/import-graph.mjs",
      "scripts/strip-comments.mjs",
      // the shard plans the shard jobs read
      "scripts/ci/shard-plan.json",
      "scripts/ci/shard-plan-8.json",
      "scripts/ci/shard-plan-12.json",
      // the shard jobs: database service, env, migrate step, install layout
      ".github/workflows/ci.yml",
      ".github/actions/monorepo-setup/action.yml",
      // every DATABASE_URL test runs on the migrated schema
      "packages/database/migrations/0372_inbound_deliveries_and_observation_keys.sql",
      // fail-safe: unknown outside paths, and a dir that is not a package
      ".husky/pre-push",
      "kratos-unknown/x",
      "packages/ghost/src/x.ts",
    ]) {
      const d = pr([f]);
      expect([d.scope, d.suites, d.e2e], f).toEqual(["full", true, true]);
      if (COMMITTED_PLAN.some((re: RegExp) => re.test(f))) {
        // The runner, the selector, ci.yml, what vitest collects: never a
        // cost-sized plan; the committed 8-shard plan, in the full mode.
        expect(d.selection, f).toBeNull();
        expect(shardMatrix(d), f).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      } else {
        // Every test file, planned by cost (lead decision, 29 Oct): more
        // than 4 shards, never more than the cap.
        expect(d.selection?.full, f).toBe(true);
        expect(shardMatrix(d).length, f).toBeGreaterThan(4);
        expect(shardMatrix(d).length, f).toBeLessThanOrEqual(
          SELECTION_MAX_SHARDS
        );
      }
    }
    // Both kinds are in the list above (non-vacuity of the two branches).
    expect(
      COMMITTED_PLAN.some((re: RegExp) => re.test("scripts/ci-changes.mjs"))
    ).toBe(true);
    // What vitest collects is a committed-plan change too (run 40930625305:
    // main collects packages/auth's dist/*.test.js, a plan does not).
    for (const f of [
      "pnpm-lock.yaml",
      "apps/pod-admin/package.json",
      "packages/database/vitest.config.ts",
      // what is built before the tests run (whether a dist exists)
      "turbo.json",
      ".github/actions/monorepo-setup/action.yml",
      // what the shard jobs read to place packages
      "scripts/ci/shard-plan.json",
      "scripts/ci/shard-plan-8.json",
      "scripts/ci/shard-plan-12.json",
    ]) {
      expect(
        COMMITTED_PLAN.some((re: RegExp) => re.test(f)),
        f
      ).toBe(true);
      expect([pr([f]).scope, pr([f]).selection], f).toEqual(["full", null]);
    }
    expect(COMMITTED_PLAN.some((re: RegExp) => re.test(MIGRATION))).toBe(false);
    // A migration beside a committed-plan change: the committed plan.
    expect(pr([MIGRATION, "scripts/ci/import-graph.mjs"]).selection).toBeNull();
    // The control: a narrowed script beside them is not full on its own.
    expect(pr(["scripts/pod-observation.mjs"]).scope).toBe("selected");
    for (const f of [
      "CLAUDE.md",
      ".claude/rules/x.md",
      "docs/decisions/README.md",
    ])
      expect(pr([f]).scope, f).toBe("selected");
  });

  it("4b. a package's tsconfig or build config reaches every importer, not just its own tests", () => {
    for (const f of [
      "packages/database/tsconfig.json",
      "packages/database/tsup.config.ts",
    ]) {
      const d = pr([f]);
      expect(d.scope, f).toBe("selected");
      // api tests load @synap/database through exports → dist.
      expect(tests(d), f).toContain(
        "packages/api/src/routers/agent-runs.summary.test.ts"
      );
      expect(nonTripwire(tests(d)).length, f).toBeGreaterThan(1000);
    }
  });

  it("4d. a package.json that only adds an export or bumps its version goes through the graph", () => {
    const PKG = "packages/types/package.json";
    const before = readFileSync(join(REPO, PKG), "utf8");
    const j = JSON.parse(before);
    const withKey = (k: string, v: unknown) =>
      JSON.stringify({ ...j, [k]: v }, null, 2);
    // The shapes of #474 (an exports subpath) and #463 (a version bump).
    const exportsAdded = withKey("exports", {
      ...j.exports,
      "./i18n": { types: "./dist/i18n/index.d.ts" },
    });
    const bumped = withKey("version", "99.0.0");
    // What can change collection or how tests run: never inert.
    const scripts = withKey("scripts", { ...j.scripts, test: "vitest run x" });
    const deps = withKey("devDependencies", {
      ...j.devDependencies,
      vitest: "0.0.1",
    });
    const type = withKey("type", j.type === "module" ? "commonjs" : "module");
    expect(packageJsonInert(before, exportsAdded)).toBe(true);
    expect(packageJsonInert(before, bumped)).toBe(true);
    for (const after of [scripts, deps, type])
      expect(packageJsonInert(before, after)).toBe(false);
    // Added, deleted, unparsable: full.
    expect(packageJsonInert(null, before)).toBe(false);
    expect(packageJsonInert(before, null)).toBe(false);
    expect(packageJsonInert(before, "{")).toBe(false);

    // Through the production seam: collectionInert, selectTier, withPlan.
    const tierRead = (files: string[], after: string) =>
      withPlan(
        selectTier(files, graph, {
          collectionInert: collectionInert(files, () => [before, after]),
        }),
        { everyTest, suiteDirs: SUITES, plan: shardPlan, countByDir }
      );
    const inert = tierRead([PKG], exportsAdded);
    expect(inert.scope).toBe("selected");
    // a package config edge: its own tests and every importer's
    expect(inert.tests).toContain(
      "packages/api/src/routers/agent-runs.summary.test.ts"
    );
    expect(
      (inert.tests as string[]).some((f) => f.startsWith("packages/types/"))
    ).toBe(true);
    const live = tierRead([PKG], scripts);
    expect([live.scope, live.committedPlan, live.selection]).toEqual([
      "full",
      true,
      undefined,
    ]);
    // The root package.json is never inert (it is root config).
    expect(tierRead(["package.json"], bumped).scope).toBe("full");
    expect(
      collectionInert(["package.json", PKG, "packages/types/src/x.ts"], () => [
        before,
        bumped,
      ])
    ).toEqual([PKG]);

    // sidesOf reads the merge base and the head (a real repository).
    const dir = mkdtempSync(join(tmpdir(), "ci-changes-pkg-"));
    const git = (...a: string[]) =>
      execFileSync("git", a, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      }).trim();
    git("init", "-q");
    mkdirSync(join(dir, "packages/types"), { recursive: true });
    writeFileSync(join(dir, PKG), before);
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, PKG), exportsAdded);
    git("commit", "-qam", "export");
    const head1 = git("rev-parse", "HEAD");
    writeFileSync(join(dir, PKG), scripts);
    git("commit", "-qam", "script");
    const head2 = git("rev-parse", "HEAD");
    expect(collectionInert([PKG], sidesOf(base, head1, dir))).toEqual([PKG]);
    expect(collectionInert([PKG], sidesOf(base, head2, dir))).toEqual([]);
    // git cannot say: not inert.
    expect(collectionInert([PKG], sidesOf(base, "nope", dir))).toEqual([]);
  });

  it("4c. the changed paths list a rename's old path too (git diff --no-renames)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-changes-git-"));
    const git = (...a: string[]) =>
      execFileSync("git", a, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      }).trim();
    git("init", "-q");
    writeFileSync(join(dir, "old.yml"), "a: 1\nb: 2\nc: 3\n");
    git("add", ".");
    git("commit", "-qm", "one");
    const base = git("rev-parse", "HEAD");
    git("mv", "old.yml", "new.yml");
    git("commit", "-qm", "rename");
    expect(changedFiles(base, "HEAD", dir).sort()).toEqual([
      "new.yml",
      "old.yml",
    ]);
    // What the change ADDS: a rename's new path, never the edited or old one.
    expect(addedFiles(base, "HEAD", dir)).toEqual(["new.yml"]);
    expect(addedFiles(base, "nope", dir)).toEqual([]);
  });

  it("4e. a test file the PR deletes is not planned", () => {
    const kept = "packages/api/src/routers/agent-runs.summary.test.ts";
    const deleted = "packages/jobs/src/workers/gone.test.ts";
    const t = selectTier([kept, deleted], graph);
    // Non-vacuity: the tier names both, as it names any changed test.
    expect(t.tests).toEqual(expect.arrayContaining([kept, deleted]));
    const left = withoutDeletedTests(t, (f: string) => f !== deleted);
    expect(left.tests).toContain(kept);
    expect(left.tests).not.toContain(deleted);
    expect(left.scope).toBe(t.scope);
  });

  it("4e. the test files a PR adds reach the plan (the judge's not-collected-new)", () => {
    const added = "packages/api/src/routers/agent-runs.summary.test.ts";
    const t = withPlan(selectTier([added], graph), {
      everyTest,
      suiteDirs: SUITES,
      plan: shardPlan,
      countByDir,
      added: [added],
    });
    expect(t.selection.added).toEqual([added]);
    // No added test: no field (the plan of every other PR is unchanged).
    expect(tier([added]).selection.added).toBeUndefined();
  });

  it("5a. one test-file pattern: the graph's, in the selection and in ci-changes", () => {
    expect(TEST_FILE).toBe(GRAPH_TEST_FILE);
    // ci-changes' own use (a negctl branch's test files) sees .cts and .cjs.
    const d = decide({
      event: "pull_request",
      headRef: "negctl/x",
      draft: false,
      files: ["packages/a/src/x.test.cts", "scripts/y.test.cjs"],
      siblingTests: none,
      tier,
    });
    expect(d.negctlTests).toEqual([
      "packages/a/src/x.test.cts",
      "scripts/y.test.cjs",
    ]);
  });

  it("5. a changed TEST file runs itself, not its package", () => {
    const f = "packages/types/src/vocabulary/goal-words.test.ts";
    const d = pr([f]);
    expect(d.scope).toBe("selected");
    expect(tests(d)).toContain(f);
    expect(tests(d)).not.toContain(
      "packages/types/src/vocabulary/sign-in-way-labels.test.ts"
    );
  });

  it("6. the known-red baseline changed: every file it names runs, before and after", () => {
    const d = selectTier([BASELINE], graph, {
      baseBaseline: [
        "packages/api/src/services/capabilities/install-layers.test.ts",
      ],
    });
    expect(d.scope).toBe("selected");
    expect(d.tests).toEqual(
      expect.arrayContaining([
        ...graph.baseline,
        "packages/api/src/services/capabilities/install-layers.test.ts",
      ])
    );
    expect(graph.baseline.length).toBeGreaterThan(5);
  });

  it("7. docs only: no suite, an explicit not-affected verdict", () => {
    const d = pr(["docs/DEVELOPER.md"]);
    expect([d.scope, d.suites, d.e2e, d.gate]).toEqual([
      "none",
      false,
      false,
      false,
    ]);
    expect(summary(d, ["docs/DEVELOPER.md"])).toContain(
      "| Full suite | not affected |"
    );
  });

  it("API e2e runs only for the API surface", () => {
    for (const [f, e2e] of [
      ["packages/api/src/routers/proposals.ts", true],
      ["packages/api/src/middleware/auth.ts", true],
      ["apps/api/src/index.ts", true],
      ["packages/test-e2e/src/core-flows.test.ts", true],
      ["packages/hub-protocol/src/index.ts", true],
      ["packages/api/src/services/capabilities/install-layers.ts", false],
      ["apps/pod-admin/app/x.tsx", false],
    ] as const)
      expect(pr([f]).e2e, f).toBe(e2e);
  });

  it("a selection comes with its shard plan: 1 shard when small, more when large, never above the cap", () => {
    // "Small" = a leaf whose selection is the tripwires plus its own tests.
    // Its one-shard case says so with the budget, never by the tripwire floor
    // staying under one shard's worth: every PR runs that floor, it grows
    // with every PR that adds a tripwire, and it sits AT the budget (main on
    // 10 Dec 2026: this seed's 520 files predicted 359.95 s of 360; backend
    // #1652's one new tripwire made it 360.4 s, 2 shards). A review-page seed
    // went the same way with backend#1532. As in
    // test-ratchet-select.tripwire.test.ts (7 Dec 2026). At the real budget
    // the small leaf still plans fewer shards than a large change.
    const SMALL = ["apps/pod-admin/lib/member-console-words.ts"];
    const small = pr(SMALL, { tier: tierAt(1e9) });
    expect(small.selection?.shards).toBe(1);
    const smallAtBudget = pr(SMALL);
    const large = pr(["packages/governance-policy/src/index.ts"]);
    expect(large.selection?.shards).toBeGreaterThan(
      smallAtBudget.selection!.shards
    );
    expect(large.selection?.shards).toBeLessThanOrEqual(SELECTION_MAX_SHARDS);
    // The same files at both budgets: only the shard count differs.
    expect([...smallAtBudget.selection!.tests].sort()).toEqual(
      [...small.selection!.tests].sort()
    );
    // Every planned file in exactly one run; every tripwire planned.
    for (const d of [small, smallAtBudget, large]) {
      const planned = d.selection!.runs.flatMap(
        (r: { files: string[] }) => r.files
      );
      expect(new Set(planned).size).toBe(planned.length);
      expect(selectionProblems(d.selection, graph.tripwires)).toEqual([]);
    }
    expect(shardMatrix(small)).toEqual([1]);
    // A full PR: every test file in up to 8 cost-sized shards. A push to
    // main runs the full mode on its own committed plan (MAIN_SHARDS: 8),
    // whatever it changed; never a cost-sized selection.
    const full = pr([MIGRATION]);
    expect(full.selection?.tests.length).toBe(
      full.selection!.runs.flatMap((r: { files: string[] }) => r.files).length
    );
    expect(full.selection!.tests).toEqual(
      expect.arrayContaining(allSuiteTests)
    );
    expect(shardMatrix(full)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const pushed = decide({
      event: "push",
      files: ["package.json"],
      siblingTests: none,
      tier,
    });
    expect([pushed.scope, pushed.selection]).toEqual(["full", null]);
    expect(MAIN_SHARDS).toBe(8);
    expect(shardMatrix(pushed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  // THE QUEUE VERDICT (founder, 2026-12-18; scripts/ci/queue-verdict.mjs):
  // a push to main whose sha has an all-green queue run skips only the Full
  // suite's shards; every other check runs, and no answer runs it in full.
  it("a push takes the Full suite from the queue only with a queue run id", () => {
    const push = (queueVerdict: object | null, event = "push") =>
      decide({
        event,
        files: ["package.json"],
        siblingTests: none,
        tier,
        queueVerdict,
      });
    const taken = push({ runId: 900, url: "u" });
    expect([taken.suites, taken.scope, taken.queueVerdict]).toEqual([
      false,
      "none",
      900,
    ]);
    expect([taken.gate, taken.image, taken.e2e, taken.hold]).toEqual([
      true,
      true,
      true,
      "",
    ]);
    expect(taken.reason).toContain("merge queue's (run 900");
    expect(summary(taken, ["package.json"])).toContain(
      "taken from merge-queue run 900"
    );
    for (const v of [null, { why: "no green merge-queue run" }]) {
      const d = push(v);
      expect([d.suites, d.scope, d.queueVerdict], JSON.stringify(v)).toEqual([
        true,
        "full",
        undefined,
      ]);
    }
    expect(push({ why: "x" }).reason).toContain("Full suite: x");
    // Never for a queue entry or a pull request, whatever is passed.
    for (const event of ["merge_group", "pull_request"])
      expect(push({ runId: 900 }, event).queueVerdict, event).toBeUndefined();
  });
});

// Finding 606c00e3 (27 Oct) and the main reds of 28-29 Oct: each test file
// that went red on main after a merge, and the PR that broke it (named by the
// fix PR or commit: #446 in #451, #476 in #489, #495 in #505, #482/#483 in
// #509, #365 in 08027767c). The culprit's REAL file list (gh api
// pulls/<n>/files) must select the file it broke. Tripwires are not listed:
// every PR runs every tripwire.
// Plan b5820982 §2 P0: a bump of sibling-pins.json changes the commit every
// test reading that sibling reads, though none of them reads the pins file.
// The scan behind a pin bump (`siblingReaderFiles`): every code file is read
// once, and only a file whose raw text holds the directory name is stripped
// and matched. Rows rule out "the cheap pass drops a reader" (a string, a
// path segment), "a name in a comment or a longer name is a read", and "a
// file is read once per sibling" (the cost that ran past 5 s on CI).
// THE NEAR TIER (25 Dec 2026): a PR into a base with the merge queue follows
// the graph one import step; the queue runs every test file before it lands.
// Rows rule out "the queue is narrowed too", "a base without a queue lands on
// a near run" and "the near tier drops a tripwire, a changed test, a direct
// importer or a full-suite path".
describe("ci-changes: the near tier of a pull request into main", () => {
  const SRC = "packages/governance-policy/src/index.ts";
  const DIRECT =
    "packages/api/src/routers/proposals/__tests__/execute-executors.test.ts";
  const near = (files: string[]) => pr(files, { baseRef: "main" });

  it("runs a strict part of the reach: every tripwire, the direct importers, the changed tests", () => {
    const changedTest = "packages/types/src/vocabulary/goal-words.test.ts";
    const d = near([SRC, changedTest]);
    const all = pr([SRC, changedTest]);
    expect([d.scope, d.suites, d.hold]).toEqual(["selected", true, ""]);
    for (const f of [DIRECT, changedTest, ...graph.tripwires])
      expect(tests(d), f).toContain(f);
    const reached = new Set(tests(all));
    expect(tests(d).filter((f) => !reached.has(f))).toEqual([]);
    expect(nonTripwire(tests(d)).length).toBeLessThan(
      nonTripwire(tests(all)).length / 2
    );
    expect(selectionProblems(d.selection, graph.tripwires)).toEqual([]);
    expect(d.reason).toContain("the merge queue runs every test file");
  });

  it("changes neither API e2e nor what forces the full suite", () => {
    for (const f of ["packages/api/src/routers/proposals.ts", SRC, MIGRATION]) {
      expect(near([f]).e2e, f).toBe(pr([f]).e2e);
      expect(near([f]).scope, f).toBe(pr([f]).scope);
    }
    expect(near([MIGRATION]).scope).toBe("full");
  });

  it("only a base with the merge queue: develop and an unknown base run the whole reach", () => {
    expect(QUEUED_BASES).toEqual(["main"]);
    for (const baseRef of ["develop", undefined])
      expect(tests(pr([SRC], { baseRef })), String(baseRef)).toEqual(
        tests(pr([SRC]))
      );
  });

  it("a queue entry is never near: its tier is asked without it", () => {
    const asked: object[] = [];
    const spy = (files: string[], opts = {}) => {
      asked.push(opts);
      return tier(files, opts);
    };
    const queued = (files: string[]) =>
      decide({
        event: "merge_group",
        baseRef: "main",
        files,
        siblingTests: none,
        tier: spy,
      });
    const d = queued([SRC]);
    expect(d.scope).toBe("full");
    expect(tests(d)).toEqual(expect.arrayContaining(allSuiteTests));
    // The pod-admin exception keeps its whole reach.
    const POD_ADMIN = "apps/pod-admin/app/(admin)/review/_lib/review-rows.ts";
    expect(tests(queued([POD_ADMIN]))).toEqual(tests(pr([POD_ADMIN])));
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.some((o) => (o as { near?: boolean }).near)).toBe(false);
  });

  it("a hop is one import step, from the change and from what reads it", () => {
    expect(NEAR_HOPS).toBe(1);
    const g = {
      fileSet: new Set([
        "a.ts",
        "b.ts",
        "b.test.ts",
        "a.test.ts",
        "r.ts",
        "r.test.ts",
      ]),
      imports: new Map([
        ["b.ts", new Set(["a.ts"])],
        ["a.test.ts", new Set(["a.ts"])],
        ["b.test.ts", new Set(["b.ts"])],
        ["r.test.ts", new Set(["r.ts"])],
      ]),
      reads: new Map([["r.ts", new Set(["a.ts"])]]),
      readDirs: new Map(),
      missing: new Map(),
      wholePkg: new Map(),
    };
    expect(reach(["a.ts"], g, { hops: 1 }).tests).toEqual([
      "a.test.ts",
      "r.test.ts",
    ]);
    expect(reach(["a.ts"], g).tests).toEqual([
      "a.test.ts",
      "b.test.ts",
      "r.test.ts",
    ]);
  });

  it("CI's tier (tierOfCheckout) passes it to the selection", () => {
    const src = readFileSync(join(REPO, "scripts/ci-changes.mjs"), "utf8");
    const body = src.slice(src.indexOf("function tierOfCheckout("));
    expect(body.slice(0, body.indexOf("\n}\n"))).toMatch(
      /collectionInert: collectionInert\(files, sides\),\s*near,/
    );
  });
});

describe("ci-changes: the sibling reader scan", () => {
  it("finds the readers of each sibling, reading each file once", () => {
    const files: Record<string, string> = {
      "a.ts": 'const p = join(root, "../synap-app/packages/x");',
      "b.mjs": "const d = `../../synap-control-plane-api/src`;",
      "c.ts": '// reads "synap-app" only in a comment\nexport const x = 1;',
      "d.ts": 'export const id = "synap-app-ids";',
      "e.ts": "export const nothing = 1;",
      "f.md": '"synap-app"',
      "g.d.ts": 'declare const x: "synap-app";',
    };
    const reads: string[] = [];
    const read = (f: string) => {
      reads.push(f);
      return files[f]!;
    };
    expect(
      siblingReaderFiles(["synap-app", "synap-control-plane-api"], {
        codeFiles: Object.keys(files),
        read,
      })
    ).toEqual([
      ["synap-app", ["a.ts"]],
      ["synap-control-plane-api", ["b.mjs"]],
    ]);
    expect(reads.sort()).toEqual(["a.ts", "b.mjs", "c.ts", "d.ts", "e.ts"]);
  });
});

describe("ci-changes: a sibling pin bump runs the tests that read the sibling", () => {
  const withPins = (files: string[]) =>
    withSiblingPinReaders(files, {
      root: REPO,
      codeFiles: graph.imports.files,
    });
  // Tests that read ../synap-control-plane-api, found by hand on 2026-11-12.
  const CP_READERS = [
    "packages/api/src/__tripwires__/cp-pod-content-kind-parity.test.ts",
    "packages/api/src/__tripwires__/cp-pod-package-schema-parity.test.ts",
    "packages/api/src/__tripwires__/synap-app-ids-reserved.tripwire.test.ts",
  ];

  it("selects every CP reader, and not the full suite", () => {
    const d = pr(withPins(["sibling-pins.json"]));
    expect(d.scope).toBe("selected");
    expect(tests(d)).toEqual(expect.arrayContaining(CP_READERS));
    // Every CP reader left is a tripwire (every PR runs it); before the
    // door-tool-name mirror was deleted, a non-tripwire reader was pinned
    // here as reached only through the pin.
    expect(CP_READERS.every(isTripwire)).toBe(true);
  });

  it("CI's tier (tierOfCheckout) selects through it", () => {
    const src = readFileSync(join(REPO, "scripts/ci-changes.mjs"), "utf8");
    const body = src.slice(src.indexOf("function tierOfCheckout("));
    expect(body.slice(0, body.indexOf("\n}\n"))).toMatch(
      /selectTier\(\s*withSiblingPinReaders\(files, \{\s*root,\s*codeFiles: g\.imports\.files,\s*sides,\s*\}\)/
    );
  });

  // The pins file before and after a bump of ONE sibling (the real file is
  // the after side; the before side has that sibling's ref moved).
  const realPins = readFileSync(join(REPO, "sibling-pins.json"), "utf8");
  const bumped = (dir: string) => {
    const m = JSON.parse(realPins);
    for (const r of m.repos) if (r.dir === dir) r.ref = "f".repeat(40);
    return JSON.stringify(m);
  };
  const bumpOf = (dir: string) =>
    withSiblingPinReaders(["sibling-pins.json"], {
      root: REPO,
      codeFiles: graph.imports.files,
      sides: (f: string) =>
        f === "sibling-pins.json" ? [bumped(dir), realPins] : [null, null],
    });
  // An app-bases reader that names the sibling only as a path segment
  // ("../../../../../synap-app/packages/…"): the quoted-name match of
  // 12 Nov did not see it.
  const APP_PATH_READER =
    "packages/api/src/services/discover/space-brief.templates.test.ts";

  it("a bump of ONE sibling selects its readers and not the other sibling's", () => {
    const app = pr(bumpOf("synap-app"));
    expect(app.scope).toBe("selected");
    expect(tests(app)).toContain(APP_PATH_READER);
    // Every CP reader is a tripwire (every PR runs it), so only the app side
    // can show what a bump of the OTHER sibling leaves out (below).
    const cp = pr(bumpOf("synap-control-plane-api"));
    expect(cp.scope).toBe("selected");
    expect(tests(cp)).toEqual(expect.arrayContaining(CP_READERS));
    expect(tests(cp)).not.toContain(APP_PATH_READER);
  });

  it("movedPins: changed, added and removed rows move; a side it cannot read stands for every pin", () => {
    const pins = (rows: Array<[string, string, string]>) =>
      JSON.stringify({
        repos: rows.map(([dir, repo, ref]) => ({ dir, repo, ref })),
      });
    const CP: [string, string] = [
      "synap-control-plane-api",
      "Synap-core/control-plane-api",
    ];
    const APP: [string, string] = ["synap-app", "Synap-core/app-bases"];
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    expect(
      movedPins(
        [
          pins([
            [...CP, a],
            [...APP, a],
          ]),
          pins([
            [...CP, a],
            [...APP, b],
          ]),
        ],
        REPO
      )
    ).toEqual(["synap-app"]);
    expect(
      movedPins(
        [
          pins([[...CP, a]]),
          pins([
            [...CP, a],
            [...APP, a],
          ]),
        ],
        REPO
      )
    ).toEqual(["synap-app"]);
    expect(
      movedPins(
        [
          pins([
            [...CP, a],
            [...APP, a],
          ]),
          pins([[...CP, a]]),
        ],
        REPO
      )
    ).toEqual(["synap-app"]);
    expect(movedPins([null, pins([[...APP, a]])], REPO)).toEqual(["synap-app"]);
    const every = [
      ...new Map(
        JSON.parse(realPins).repos.map((r: { dir: string }) => [r.dir, 1])
      ).keys(),
    ];
    expect(movedPins([null, null], REPO).sort()).toEqual(every.sort());
    expect(movedPins(["{", pins([[...APP, a]])], REPO).sort()).toEqual(
      every.sort()
    );
  });

  it("namesSibling sees a quoted name and a path segment, not a longer name or a bare word", () => {
    for (const t of [
      'siblingCheckout("synap-app")',
      'join(ROOT, "synap-app")',
      '"../../../../../synap-app/packages/x.ts"',
      "`${root}/synap-app/x`",
      "'synap-app'",
    ])
      expect(namesSibling(t, "synap-app"), t).toBe(true);
    for (const t of ['"synap-app-ids-reserved"', "synap-app", '"my-synap-app"'])
      expect(namesSibling(t, "synap-app"), t).toBe(false);
  });

  it("without the pins file in the change, nothing is added", () => {
    const files = ["packages/governance-policy/src/index.ts"];
    expect(withPins(files)).toBe(files);
  });

  it("an unreadable pins file stands for every sibling: over-select, never under-select", () => {
    const out = withSiblingPinReaders(["sibling-pins.json"], {
      root: join(tmpdir(), "no-such-root"),
      codeFiles: ["a.ts", "b.ts", "c.md"],
      read: (f: string) =>
        f === "a.ts" ? 'siblingCheckout("synap-app")' : "// synap-app/x\n",
    });
    expect(out).toEqual(["sibling-pins.json", "a.ts"]);
  });

  it("the pins file lands without the merge bot's 2 h infra hold, and is not a full-suite path", () => {
    expect(isInfraPath("sibling-pins.json")).toBe(false);
    expect(ROOT_FULL.some((re: RegExp) => re.test("sibling-pins.json"))).toBe(
      false
    );
    expect(isDocsOnly("sibling-pins.json")).toBe(false);
  });
});

describe("ci-changes: every main red of 27-29 Oct is selected by the PR that caused it", () => {
  const { prs } = JSON.parse(
    readFileSync(join(REPO, "scripts/ci/finding-606c00e3-prs.json"), "utf8")
  ) as { prs: Record<string, string[]> };
  const { culprits } = JSON.parse(
    readFileSync(join(REPO, "scripts/ci/main-red-culprits.json"), "utf8")
  ) as {
    culprits: { pr: string; red: string; files: string[]; evidence: string }[];
  };
  const BROKEN_606 = [
    "packages/api/src/routers/proposals/__tests__/podwide-executor-approval.test.ts",
    "packages/api/src/routers/proposals/__tests__/batch-approve-registry.test.ts",
    "packages/api/src/routers/proposals/executors/__tests__/workspace-template-update-approve.pglite.test.ts",
    "packages/api/src/services/capabilities/install-layers.test.ts",
  ];
  const runs = (d: ReturnType<typeof pr>, f: string) =>
    d.scope === "full" || tests(d).includes(f);

  it("the fixtures hold the PRs, and every red file exists", () => {
    expect(Object.keys(prs).sort()).toEqual(
      ["#278", "#323", "#350", "#357", "#364", "#365"].sort()
    );
    expect(prs["#278"].length).toBe(162);
    expect(culprits.length).toBeGreaterThanOrEqual(6);
    for (const f of [...BROKEN_606, ...culprits.map((c) => c.red)])
      expect(
        execFileSync("git", ["ls-files", f], {
          cwd: REPO,
          encoding: "utf8",
        }).trim(),
        f
      ).toBe(f);
  });

  it("606c00e3: every broken file runs for at least one of the six, batch-approve-registry for #365", () => {
    for (const f of BROKEN_606)
      expect(
        Object.values(prs).some((files) => runs(pr(files), f)),
        f
      ).toBe(true);
    expect(
      runs(
        pr(prs["#365"]),
        "packages/api/src/routers/proposals/__tests__/batch-approve-registry.test.ts"
      )
    ).toBe(true);
  });

  it.each(culprits.map((c) => [c.pr, c.red, c] as const))(
    "%s selects %s",
    (_n, red, c) => {
      const d = pr(c.files.filter((f) => !isDocsOnly(f)));
      expect(d.suites).toBe(true);
      expect(runs(d, red), c.evidence).toBe(true);
    }
  );
});

describe("ci-changes: the real graph is derived, not empty", () => {
  it("reads every workspace package, the import graph and the cross-package test references", () => {
    expect(graph.dirs.length).toBeGreaterThan(20);
    expect(graph.imports.files.length).toBeGreaterThan(5000);
    expect(graph.refs.length).toBeGreaterThan(50);
    expect(graph.tripwires.length).toBeGreaterThan(300);
    // Tripwires run on every PR, so they never widen the tier through refs.
    expect(graph.refs.some((r: { file: string }) => isTripwire(r.file))).toBe(
      false
    );
  });

  const namesFile = (text: string, file: string) =>
    new RegExp(
      `['"\`/]${file.split("/").pop()!.replaceAll(".", "\\.")}['"\`]`
    ).test(text);

  it("no test file reads a SUITE_NEUTRAL path", () => {
    const tracked = execFileSync("git", ["ls-files"], {
      cwd: REPO,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    const neutral = tracked.filter((f) =>
      SUITE_NEUTRAL.some((re: RegExp) => re.test(f))
    );
    expect(neutral.length).toBeGreaterThan(2);
    const tests = tracked.filter(
      (f) =>
        /\.test\.(ts|tsx|mts|mjs|js|sh)$/.test(f) &&
        f !== "scripts/ci-changes.tripwire.test.ts"
    );
    const hits: string[] = [];
    for (const t of tests) {
      const text = readFileSync(join(REPO, t), "utf8");
      // The directory, and each file under it by its bare name between
      // quotes or after a slash (`events.json`, never `events.jsonl`).
      if (text.includes("docs/reference"))
        hits.push(`${t} reads docs/reference`);
      for (const f of neutral)
        if (namesFile(text, f)) hits.push(`${t} names ${f}`);
    }
    expect(hits).toEqual([]);
    // Self-check: the name match still sees a quoted file name, and only it.
    const f = "docs/reference/mcp-tools.json";
    expect([
      namesFile('read("mcp-tools.json")', f),
      namesFile('"mcp-tools.jsonl"', f),
    ]).toEqual([true, false]);
  });
});

// Same tree: a queue entry whose tree is the tree its PR's all-green run
// tested re-runs nothing. Each row rules out a looser rule: reuse on a
// different tree (main moved), on a run where a required check was skipped
// (GitHub counts that green), or on checks gathered from two runs.
describe("ci-changes: the merge queue", () => {
  const T = "a".repeat(40);
  const U = "b".repeat(40);
  const url = (id: number) =>
    `https://github.com/Synap-core/backend/actions/runs/${id}/job/1`;
  const check = (
    name: string,
    conclusion: string | null = "success",
    runId = 40776509345,
    status = "completed"
  ) => ({
    name,
    status,
    conclusion,
    details_url: url(runId),
    app: { slug: "github-actions", id: 15368 },
  });
  const allGreen = () => QUEUE_REUSE_CHECKS.map((n: string) => check(n));
  const queued = (
    reuse: unknown,
    files: string[] | null = null,
    suitesPassed = false
  ) =>
    decide({
      event: "merge_group",
      headRef: "",
      draft: false,
      files,
      siblingTests: none,
      tier,
      queue: { pr: 471, headSha: "bc328a622", suitesPassed, reuse },
    });

  // THE MERGE QUEUE (founder 2026-12-02, option A; header of ci-changes.mjs):
  // every entry runs the Release gate and the FULL suite on the combined
  // tree, planned by cost in up to QUEUE_MAX_SHARDS shards; API e2e is taken
  // from the PR's run only when its Full suite and API e2e both passed.
  it("the PR's own suites passed, main moved: the Release gate and the FULL suite, API e2e taken", () => {
    // A change whose own tier is a selection: the entry still runs every
    // test file (#1466 + #1460 broke main together on a file neither
    // selection's run could see on the combined tree).
    const files = ["packages/types/src/x.ts"];
    expect(tier(files).scope).toBe("selected");
    const d = queued(
      { runId: 1, testedCommit: "c", testedTree: T, queueTree: U },
      files,
      true
    );
    expect([d.gate, d.suites, d.scope, d.e2e, d.reuse, d.dependents]).toEqual([
      true,
      true,
      "full",
      false,
      undefined,
      false,
    ]);
    // Every test file of this checkout, planned like a PR's full tier.
    expect(d.selection.full).toBe(true);
    expect(d.selection.tests.length).toBeGreaterThan(2000);
    expect(d.selection.tests).toEqual(expect.arrayContaining(allSuiteTests));
    expect(selectionProblems(d.selection, graph.tripwires)).toEqual([]);
    // Wider than a PR's plan may go, never wider than the queue's cap.
    expect(QUEUE_MAX_SHARDS).toBeGreaterThan(SELECTION_MAX_SHARDS);
    expect(d.selection.shards).toBeGreaterThan(SELECTION_MAX_SHARDS);
    expect(d.selection.shards).toBeLessThanOrEqual(QUEUE_MAX_SHARDS);
    expect(shardMatrix(d)).toEqual(
      Array.from({ length: d.selection.shards }, (_, i) => i + 1)
    );
    expect(d.reason).toContain("the Release gate, and the full suite (");
    expect(d.reason).toContain("on the combined tree it will land");
    expect(d.reason).toContain("API e2e taken from #471's own run");
    const s = summary(d, files);
    expect(s).toContain("| Full suite | runs: everything (");
    expect(s).toContain("| API e2e | not affected |");
    expect(s).toContain("| Release gate | runs |");
  });

  it("a queue entry's tier is the full suite whatever its change selected (queueFull)", () => {
    const sel = selectTier(["packages/types/src/x.ts"], graph);
    expect(sel.scope).toBe("selected");
    const q = queueFull(sel);
    expect([q.scope, q.committedPlan, q.tests]).toEqual(["full", false, []]);
    expect(q.why.join()).toContain("merge-queue entry runs every test file");
    // A tier already full keeps its own why and committed plan.
    const root = selectTier(["pnpm-lock.yaml"], graph);
    expect(root.scope).toBe("full");
    expect(queueFull(root)).toBe(root);
  });

  it("a tier that answers a selection for a queue entry is not trusted: the committed full suite", () => {
    const d = decide({
      event: "merge_group",
      headRef: "",
      draft: false,
      files: ["packages/types/src/x.ts"],
      siblingTests: none,
      // An old tier function that ignores `{ queue: true }`.
      tier: (files: string[]) => tier(files),
      queue: { pr: 471, headSha: "bc328a622", suitesPassed: true, reuse: null },
    });
    expect([d.suites, d.scope, d.selection]).toEqual([true, "full", null]);
    expect(shardMatrix(d)).toHaveLength(QUEUE_MAX_SHARDS);
    expect(d.reason).toContain('the tier answered "selected"');
  });

  it("a queue entry that changes only docs runs no suite; an unreadable graph runs the full suite", () => {
    const docs = queued(
      { runId: 1, testedCommit: "c", testedTree: T, queueTree: U },
      ["docs/DEVELOPER.md"],
      true
    );
    expect([docs.gate, docs.suites, docs.scope, docs.e2e]).toEqual([
      true,
      false,
      "none",
      false,
    ]);
    const blind = decide({
      event: "merge_group",
      headRef: "",
      draft: false,
      files: ["packages/types/src/x.ts"],
      siblingTests: none,
      tier: () => null,
      queue: { pr: 471, headSha: "bc328a622", suitesPassed: true, reuse: null },
    });
    expect([blind.suites, blind.scope, blind.e2e, blind.selection]).toEqual([
      true,
      "full",
      false,
      null,
    ]);
    expect(blind.reason).toContain("the dependency graph could not be read");
  });

  // THE EXCEPTION (decision D3 of the UI loop, 2026-12-21): a queue entry whose
  // whole diff is under apps/pod-admin/ runs the PR's selected tier.
  it("a pod-admin-only queue entry runs the selected tier with every tripwire, no API e2e, and says why", () => {
    const files = ["apps/pod-admin/app/page.tsx"];
    const d = queued(null, files, false);
    expect([d.gate, d.suites, d.scope, d.e2e, d.reuse]).toEqual([
      true,
      true,
      "selected",
      false,
      undefined,
    ]);
    expect(d.selection.tests).toEqual(expect.arrayContaining(graph.tripwires));
    expect(d.selection.tests.length).toBeLessThan(allSuiteTests.length);
    expect(d.reason).toContain("queue entry narrowed");
    expect(d.reason).toContain("the selected tier");
    expect(d.reason).toContain("API e2e does not run");
  });

  it("a pod-admin entry that touches any other path runs the full suite", () => {
    for (const files of [
      ["apps/pod-admin/app/page.tsx", "packages/types/src/x.ts"],
      ["apps/pod-admin/app/page.tsx", "apps/other/x.ts"],
      ["apps/pod-admin/app/page.tsx", ".github/workflows/ci.yml"],
      ["apps/pod-admin-extras/x.ts"],
    ]) {
      const d = queued(null, files, true);
      expect(
        [d.scope, d.reason.includes("queue entry narrowed")],
        `${files}`
      ).toEqual(["full", false]);
      expect(d.selection?.full ?? true).toBe(true);
    }
  });

  it("a pod-admin entry whose tier is not a selection keeps the full suite", () => {
    const d = decide({
      event: "merge_group",
      headRef: "",
      draft: false,
      files: ["apps/pod-admin/app/page.tsx"],
      siblingTests: none,
      tier: (_f: string[], o?: { queue?: boolean }) =>
        o?.queue ? tier(["pnpm-lock.yaml"], o) : tier(["pnpm-lock.yaml"]),
      queue: { pr: 471, headSha: "bc328a622", suitesPassed: true, reuse: null },
    });
    expect(d.scope).toBe("full");
    expect(d.reason).not.toContain("queue entry narrowed");
  });

  it("a docs-only queue entry is unchanged by the pod-admin exception", () => {
    const d = queued(null, ["docs/guides/x.md"], true);
    expect([d.suites, d.scope]).toEqual([false, "none"]);
  });

  it("same tree as a FULL-tier all-green PR run: nothing re-runs", () => {
    // The PR's run judged every test file on this very tree: re-running them
    // re-asks the question it answered.
    const d = queued(
      {
        runId: 1,
        testedCommit: "c",
        testedScope: "full",
        testedTree: T,
        queueTree: T,
      },
      ["packages/types/src/x.ts"],
      true
    );
    expect([d.gate, d.suites, d.scope, d.e2e, d.reuse, d.selection]).toEqual([
      false,
      false,
      "none",
      false,
      true,
      null,
    ]);
    expect(d.reason).toContain("the full suite), where all 5 required checks");
    // A docs-only PR's all-green run (no suite) vouches for its own tree too.
    expect(
      queued(
        {
          runId: 1,
          testedCommit: "c",
          testedScope: "none",
          testedTree: T,
          queueTree: T,
        },
        ["docs/DEVELOPER.md"],
        true
      ).reuse
    ).toBe(true);
  });

  it("same tree as a SELECTED-tier run, or a run naming no tier: the full suite runs", () => {
    // A selection never ran most test files on that tree (option A).
    for (const testedScope of ["selected", undefined, "", "full "]) {
      const d = queued(
        {
          runId: 1,
          testedCommit: "c",
          testedScope,
          testedTree: T,
          queueTree: T,
        },
        ["packages/types/src/x.ts"],
        true
      );
      expect(d.reuse, String(testedScope)).not.toBe(true);
      expect([d.gate, d.suites, d.scope], String(testedScope)).toEqual([
        true,
        true,
        "full",
      ]);
    }
  });

  // RED AT BASE: what main's latest FINISHED push run named as new failures
  // (every queue entry's selection carries it; test-ratchet.mjs judges it).
  describe("red at base: main's latest finished push run", () => {
    const FULL_SUITE_LOG = readFileSync(
      join(REPO, "scripts/ci/__fixtures__/red-main-40797830929/full-suite.txt"),
      "utf8"
    );
    const NAMED = newFailuresInLog(FULL_SUITE_LOG);
    const run = (id: number, conclusion: string | null, created: string) => ({
      id,
      event: "push",
      head_branch: "main",
      head_sha: `${id}`.padEnd(40, "0"),
      status: conclusion ? "completed" : "in_progress",
      conclusion,
      created_at: created,
    });
    const fake =
      (runs: object[], judge: string | null = "failure") =>
      async (path: string, opts?: { raw?: boolean }) => {
        if (path.startsWith("/actions/workflows/ci.yml/runs?branch=main"))
          return { workflow_runs: runs };
        if (/^\/actions\/runs\/\d+\/jobs/.test(path))
          return {
            jobs: [
              { id: 7, name: "Release gate", conclusion: "success" },
              ...(judge
                ? [{ id: 9, name: "Full suite", conclusion: judge }]
                : []),
            ],
          };
        if (path === "/actions/jobs/9/logs" && opts?.raw) return FULL_SUITE_LOG;
        throw new Error(`unexpected ${path}`);
      };

    it("the recorded log of a red main names its new failures, test files only", () => {
      expect(NAMED.length).toBe(3);
      for (const f of NAMED) expect(f).toMatch(/\.test\.ts$/);
    });

    it("main red: the files its Full suite named", async () => {
      const r = await redAtBase(fake([run(2, "failure", "2026-11-12T10:00Z")]));
      expect(r.run.id).toBe(2);
      expect(r.files).toEqual(NAMED);
    });

    it("a newer run still in progress, or cancelled, is not waited for: the latest FINISHED run decides", async () => {
      const r = await redAtBase(
        fake([
          run(4, null, "2026-11-12T12:00Z"),
          { ...run(3, "cancelled", "2026-11-12T11:00Z"), status: "completed" },
          run(2, "failure", "2026-11-12T10:00Z"),
          run(1, "success", "2026-11-12T09:00Z"),
        ])
      );
      expect(r.run.id).toBe(2);
      expect(r.files).toEqual(NAMED);
    });

    it("main green, or red elsewhere than the Full suite: nothing is tolerated", async () => {
      const green = await redAtBase(
        fake([
          run(3, "success", "2026-11-12T11:00Z"),
          run(2, "failure", "2026-11-12T10:00Z"),
        ])
      );
      expect([green.run.id, green.files]).toEqual([3, []]);
      const gateOnly = await redAtBase(
        fake([run(2, "failure", "2026-11-12T10:00Z")], "success")
      );
      expect(gateOnly.files).toEqual([]);
    });

    it("unreadable (no token, an API error, no finished run): null, so nothing is tolerated", async () => {
      expect(await redAtBase(null)).toBeNull();
      expect(
        await redAtBase(async () => {
          throw new Error("HTTP 502");
        })
      ).toBeNull();
      expect(
        await redAtBase(fake([run(4, null, "2026-11-12T12:00Z")]))
      ).toBeNull();
    });
  });

  it.each([
    [
      "both success",
      [
        ["Full suite", "success"],
        ["API e2e", "success"],
      ],
      true,
    ],
    [
      "a skipped suite",
      [
        ["Full suite", "skipped"],
        ["API e2e", "success"],
      ],
      false,
    ],
    [
      "a neutral e2e",
      [
        ["Full suite", "success"],
        ["API e2e", "neutral"],
      ],
      false,
    ],
    [
      "a red suite",
      [
        ["Full suite", "failure"],
        ["API e2e", "success"],
      ],
      false,
    ],
    ["API e2e missing", [["Full suite", "success"]], false],
    [
      "still running",
      [
        ["Full suite", null],
        ["API e2e", "success"],
      ],
      false,
    ],
  ] as const)("suitesPassed: %s", (_l, rows, want) => {
    expect(
      suitesPassed(
        rows.map(([name, conclusion]) => ({
          name,
          app: { slug: "github-actions" },
          conclusion,
          status: conclusion ? "completed" : "in_progress",
        }))
      )
    ).toBe(want);
    expect(suitesPassed(null as never)).toBe(false);
  });

  it("a commit run twice: the newest run of each check decides, as GitHub reads it", () => {
    // #485 on 29 Oct: a red run at 00:15, a green re-run at 01:58, one head.
    const red = { ...check("Full suite", "failure", 40792366320), id: 1 };
    const e2eRed = { ...check("API e2e", "failure", 40792366320), id: 2 };
    const green = allGreen().map((r: object, i: number) => ({
      ...r,
      id: 10 + i,
    }));
    expect(suitesPassed([red, e2eRed, ...green])).toBe(true);
    expect(reusableRun([red, e2eRed, ...green])).toBe(40776509345);
    // The newer run red (or still running): no reuse, whatever came before.
    const newerRed = { ...check("Full suite", "failure", 40792366320), id: 99 };
    expect(suitesPassed([...green, newerRed])).toBe(false);
    expect(reusableRun([...green, newerRed])).toBeNull();
    const running = { ...check("API e2e", null, 1, "in_progress"), id: 99 };
    expect(suitesPassed([...green, running])).toBe(false);
  });

  it("only GitHub Actions' own check runs decide: another app's run is invisible", () => {
    const other = { slug: "some-other-app", id: 1 };
    const forged = (n: string) => ({ ...check(n), app: other, id: 999 });
    // A success from another app stands in for nothing.
    expect(
      reusableRun(allGreen().slice(1).concat(forged("Release gate")))
    ).toBeNull();
    const noApp = allGreen().map((r: object) => ({ ...r, app: undefined }));
    expect(reusableRun(noApp)).toBeNull();
    expect(suitesPassed(noApp)).toBe(false);
    // Another app's newer green cannot mask the Actions run's red either way.
    const red = { ...check("Full suite", "failure"), id: 5 };
    const mixed = [
      ...allGreen().filter((r: { name: string }) => r.name !== "Full suite"),
      red,
      forged("Full suite"),
    ];
    expect(reusableRun(mixed)).toBeNull();
    expect(suitesPassed(mixed)).toBe(false);
    // Mixed: the Actions run still wins when a forged one sits beside it.
    expect(reusableRun([...allGreen(), forged("Full suite")])).toBe(
      40776509345
    );
  });

  it("all 4 required checks success on one run: that run", () => {
    expect(reusableRun(allGreen())).toBe(40776509345);
  });

  it.each([
    ["a skipped suite (a draft run)", ["Full suite", "skipped"]],
    ["a neutral check", ["Reference docs are current", "neutral"]],
    ["a red Release gate", ["Release gate", "failure"]],
    ["a check still running", ["API e2e", null]],
  ])("%s: no run to reuse", (_l, [name, conclusion]) => {
    const runs = allGreen().map((r: { name: string }) =>
      r.name === name
        ? check(
            name,
            conclusion,
            40776509345,
            conclusion ? "completed" : "in_progress"
          )
        : r
    );
    expect(reusableRun(runs)).toBeNull();
  });

  it("a missing check, two runs, or no run id: no run to reuse", () => {
    expect(reusableRun(allGreen().slice(1))).toBeNull();
    const two = allGreen();
    two[0] = check(two[0].name, "success", 1);
    expect(reusableRun(two)).toBeNull();
    expect(
      reusableRun(allGreen().map((r: object) => ({ ...r, details_url: "" })))
    ).toBeNull();
    expect(reusableRun(null as never)).toBeNull();
  });

  it("identical tree on an all-green run: nothing re-runs, and it says which run", () => {
    const d = queued({
      runId: 40776509345,
      testedCommit: "0a42579a9" + "0".repeat(31),
      testedScope: "full",
      testedTree: T,
      queueTree: T,
    });
    expect([d.gate, d.image, d.suites, d.e2e, d.reuse]).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(d.reason).toContain("40776509345");
    expect(d.reason).toContain("#471");
  });

  it("main moved and the PR's own suites did not both pass: the Release gate, the FULL suite and API e2e, on the combined tree", () => {
    const d = queued(
      { runId: 1, testedCommit: "c", testedTree: T, queueTree: U },
      ["packages/api/src/routers/x.ts"]
    );
    expect(d.reuse).not.toBe(true);
    expect([d.gate, d.suites, d.scope, d.e2e]).toEqual([
      true,
      true,
      "full",
      true,
    ]);
    // Every test file, planned like any queue entry (no subset: #522's
    // review ruled out a selection here, and this is none).
    expect(d.selection.full).toBe(true);
    expect(d.selection.tests).toEqual(expect.arrayContaining(allSuiteTests));
    expect(d.reason).toContain("on the combined tree it will land");
    expect(d.reason).toContain(
      "API e2e runs: the PR's own Full suite and API e2e did not both pass"
    );
  });

  it("a queue entry touching root config runs everything", () => {
    const d = queued(null, ["pnpm-lock.yaml"]);
    expect([d.gate, d.suites, d.scope, d.e2e]).toEqual([
      true,
      true,
      "full",
      true,
    ]);
  });

  it("a queue entry whose diff could not be read runs everything", () => {
    const d = queued(null, null);
    expect([d.gate, d.suites, d.scope, d.e2e]).toEqual([
      true,
      true,
      "full",
      true,
    ]);
  });

  it("a queue entry never holds (negctl, stack, draft are PR states)", () => {
    const d = decide({
      event: "merge_group",
      headRef: "negctl/x",
      baseRef: "feat/y",
      draft: true,
      files: ["packages/api/src/x.ts"],
      siblingTests: none,
      tier,
    });
    expect([d.hold, d.negctl, d.suites]).toEqual(["", false, true]);
  });

  it("a malformed or missing tree never matches", () => {
    for (const reuse of [
      { runId: 1, testedTree: undefined, queueTree: undefined },
      { runId: 1, testedTree: "", queueTree: "" },
      { runId: null, testedTree: T, queueTree: T },
    ])
      expect(queued(reuse).reuse, JSON.stringify(reuse)).not.toBe(true);
  });

  it("only a merge-queue run reuses", () => {
    const d = decide({
      event: "push",
      headRef: "",
      draft: false,
      files: null,
      siblingTests: none,
      tier,
      queue: {
        pr: 471,
        headSha: "x",
        reuse: { runId: 1, testedTree: T, queueTree: T },
      },
    });
    expect([d.gate, d.suites, d.reuse]).toEqual([true, true, undefined]);
  });

  it("the reused checks are the ruleset's required checks", () => {
    const sh = readFileSync(
      join(REPO, "scripts/apply-main-protection.sh"),
      "utf8"
    );
    const required = [
      ...(/^REQUIRED_CHECKS=\((.+)\)$/m.exec(sh)?.[1] ?? "").matchAll(
        /"([^"]+)"/g
      ),
    ].map((m) => m[1]);
    expect(required.length).toBe(5);
    expect([...QUEUE_REUSE_CHECKS].sort()).toEqual([...required].sort());
  });

  it("reads the PR from the queue branch, and nothing else", () => {
    expect(
      queuePrNumber("refs/heads/gh-readonly-queue/main/pr-402-550070005abc")
    ).toBe(402);
    expect(queuePrNumber("gh-readonly-queue/main/pr-7-abc")).toBe(7);
    expect(queuePrNumber("feat/pr-402-x")).toBeNull();
    expect(queuePrNumber(undefined)).toBeNull();
  });

  it("every run names the commit it tested, in the step the queue reads", () => {
    const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
    const changes = ci.slice(
      ci.indexOf("\n  changes:\n"),
      ci.indexOf("\n  preflight:\n")
    );
    expect(changes).toContain("- name: Tested commit ${{ github.sha }}");
    // ... and the tier it ran, which decides whether a queue entry reuses it.
    expect(changes).toContain(
      "- name: Tested scope ${{ steps.decide.outputs.scope }}"
    );
    expect(changes.indexOf("- name: Tested scope")).toBeGreaterThan(
      changes.indexOf("id: decide")
    );
    for (const scope of ["full", "selected", "none"])
      expect(TESTED_SCOPE_STEP.exec(`Tested scope ${scope}`)?.[1]).toBe(scope);
    expect(TESTED_SCOPE_STEP.exec("Tested scope ")).toBeNull();
    expect(changes).toContain("reuse: ${{ steps.decide.outputs.reuse }}");
    expect(changes).toContain(
      "QUEUE_HEAD_SHA: ${{ github.event.merge_group.head_sha }}"
    );
    expect(changes).toContain(
      "QUEUE_BASE_SHA: ${{ github.event.merge_group.base_sha }}"
    );
    expect(changes).toMatch(/^ {6}actions: read$/m);
    // the rendered name parses
    expect(TESTED_STEP.exec(`Tested commit ${T}`)?.[1]).toBe(T);
    expect(TESTED_STEP.exec("Tested commit ${{ github.sha }}")).toBeNull();
  });
});

describe("ci-changes guard: no test reads a docs-only path", () => {
  // DERIVED, not hand-listed: every tracked file the classifier calls
  // docs-only, checked against the text of every tracked test file. A test
  // that starts reading one of them must move it out of DOCS_ONLY, or a PR
  // editing that file would merge with its suites skipped.
  const tracked = execFileSync("git", ["ls-files"], {
    cwd: REPO,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  const docsOnly = tracked.filter((f) => isDocsOnly(f));
  const tests = tracked.filter(
    (f) =>
      /\.test\.(ts|tsx|mts|mjs|js|sh)$/.test(f) &&
      f !== "scripts/ci-changes.tripwire.test.ts"
  );

  it("the scan is not vacuous", () => {
    expect(docsOnly.length).toBeGreaterThan(5);
    expect(tests.length).toBeGreaterThan(2000);
  });

  // A bare file name matches any directory's file of that name. These hits were
  // read and are NOT the repo-root file: each names `README.md` only to EXCLUDE
  // the one under skills/ from its scan. A new hit must be read the same way.
  const CHECKED_NOT_ROOT: Record<string, string> = {
    "packages/api/src/__tripwires__/relation-types-in-tool-schemas.test.ts reads README.md":
      "skips skills/**/README.md",
    "packages/api/src/__tripwires__/skill-tool-tokens-resolve.test.ts reads README.md":
      "skips skills/**/README.md",
  };

  it("no test file names a docs-only path", () => {
    const hits: string[] = [];
    for (const t of tests) {
      const text = readFileSync(join(REPO, t), "utf8");
      for (const d of docsOnly)
        if (
          d.includes("/")
            ? text.includes(d)
            : new RegExp(`['"\`/]${d.replace(".", "\\.")}['"\`]`).test(text)
        )
          hits.push(`${t} reads ${d}`);
    }
    expect(hits.filter((h) => !(h in CHECKED_NOT_ROOT))).toEqual([]);
    // Self-check: the scan still sees a literal sample of what it hunts.
    expect(hits).toContain(Object.keys(CHECKED_NOT_ROOT)[0]);
  });
});

describe("ci-changes: holds never read as passed", () => {
  // GitHub counts a job skipped by its `if:` as a PASSED required check, so a
  // draft run that SKIPS "Full suite" and "API e2e" let backend#382 and #394
  // merge on marking ready. A draft must hold them red instead. Each row rules
  // out a looser rule: "hold = draft" fails the negctl, docs-only, push and
  // merge-queue rows; "hold = !suites" fails the negctl and docs-only rows.
  const src = ["packages/api/src/x.ts"];
  it.each([
    ["a draft", { draft: true, files: src }, true],
    ["a ready PR", { draft: false, files: src }, false],
    [
      "a draft negctl branch",
      { draft: true, files: src, headRef: "negctl/x" },
      false,
    ],
    [
      "a draft docs-only PR",
      { draft: true, files: ["docs/DEVELOPER.md"] },
      false,
    ],
    ["a draft, changed files unknown", { draft: true, files: null }, false],
    ["a push", { event: "push", draft: true, files: src }, false],
    [
      "a merge-queue run",
      { event: "merge_group", draft: true, files: src },
      false,
    ],
  ])("%s", (_label, extra, hold) => {
    const d = pr(extra.files, extra);
    expect(d.draftHold).toBe(hold);
    // A hold only ever stands in for suites that did not run.
    if (d.draftHold) expect([d.suites, d.e2e]).toEqual([false, false]);
  });

  it("a negctl branch and a stack hold the required checks; main-based PRs do not", () => {
    // Each row rules out a looser rule: "hold = !gate" holds docs-only;
    // "hold = base != main" misses negctl on main and holds a develop PR.
    const rows: [string, object, string][] = [
      ["negctl to main", { headRef: "negctl/x", baseRef: "main" }, "negctl"],
      [
        "negctl to a stack",
        { headRef: "negctl/x", baseRef: "feat/y" },
        "negctl",
      ],
      ["a stack", { baseRef: "feat/y" }, "stacked"],
      ["a stacked draft", { baseRef: "feat/y", draft: true }, "stacked"],
      ["a draft on main", { baseRef: "main", draft: true }, "draft"],
      ["a PR to main", { baseRef: "main" }, ""],
      ["a PR to develop", { baseRef: "develop" }, ""],
      ["base unknown", {}, ""],
    ];
    for (const [label, extra, hold] of rows)
      expect(pr(["packages/api/src/x.ts"], extra).hold, label).toBe(hold);
    // A stack keeps the Release gate; a negctl runs "Targeted tests" instead.
    expect(pr(["packages/api/src/x.ts"], { baseRef: "feat/y" }).gate).toBe(
      true
    );
    expect(pr(["packages/api/src/x.ts"], { baseRef: "feat/y" }).suites).toBe(
      false
    );
    expect(pr(["packages/api/src/x.ts"], { headRef: "negctl/x" }).negctl).toBe(
      true
    );
    // Queue entries and pushes never hold.
    for (const event of ["merge_group", "push"])
      expect(
        decide({
          event,
          headRef: "negctl/x",
          baseRef: "feat/y",
          draft: true,
          files: ["packages/api/src/x.ts"],
          siblingTests: none,
          tier,
        }).hold,
        event
      ).toBe("");
  });

  it("shared-package changes run the Dependent repos job; nothing else does", () => {
    const rows: [string, string[], boolean][] = [
      ["types", ["packages/types/src/x.ts"], true],
      ["api-types", ["packages/api-types/src/generated.d.ts"], true],
      ["markdown-core", ["packages/markdown-core/src/x.ts"], true],
      ["the job's own root", ["scripts/ci/dependent-root/package.json"], true],
      ["the job's verdict", ["scripts/ci/dependents-typecheck.mjs"], true],
      ["the Companion parser", ["scripts/layout/layout.mjs"], true],
      [
        "the layout action",
        [".github/actions/monorepo-setup/action.yml"],
        true,
      ],
      ["ci.yml", [".github/workflows/ci.yml"], true],
      ["the person-doors check", ["scripts/ci/person-doors.mjs"], true],
      ["the agent templates check", ["scripts/ci/official-agents.mjs"], true],
      [
        "the person-doors list",
        ["packages/api/src/routers/person-doors.json"],
        true,
      ],
      ["api source", ["packages/api/src/x.ts"], false],
      ["a sibling named like types", ["packages/types-extra/src/x.ts"], false],
    ];
    for (const [label, files, want] of rows)
      expect(pr(files).dependents, label).toBe(want);
    expect(pr(null).dependents, "unknown files").toBe(true);
    expect(pr(["docs/DEVELOPER.md"]).dependents, "docs only").toBe(false);
    expect(
      pr(["packages/types/src/x.ts"], { headRef: "negctl/x" }).dependents
    ).toBe(false);
    expect(
      pr(["packages/types/src/x.ts"], { draft: true }).dependents,
      "a draft"
    ).toBe(true);
  });

  it("control-plane-api parity looks at every pull request with code, nothing else", () => {
    // Which files its tests read is derived in the job (scripts/ci/cp-parity.mjs).
    expect(pr(["packages/api/src/x.ts"]).cpParity, "api source").toBe(true);
    expect(
      pr(["packages/api/src/x.ts"], { draft: true }).cpParity,
      "a draft"
    ).toBe(true);
    expect(pr(null).cpParity, "unknown files").toBe(true);
    expect(pr(["docs/DEVELOPER.md"]).cpParity, "docs only").toBe(false);
    expect(
      pr(["packages/api/src/x.ts"], { headRef: "negctl/x" }).cpParity,
      "negctl"
    ).toBe(false);
    for (const event of ["push", "merge_group", "workflow_dispatch"])
      expect(
        decide({
          event,
          headRef: "",
          draft: false,
          files: ["packages/api/src/x.ts"],
          siblingTests: none,
          tier,
        }).cpParity,
        event
      ).toBe(false);
  });

  it("the decision reaches the job outputs and the run's summary (the script's own files)", () => {
    const run = (draft: string) => {
      const dir = mkdtempSync(join(tmpdir(), "ci-changes-"));
      // HEAD...HEAD: an empty diff, so no history is needed (CI is shallow).
      execFileSync("node", ["scripts/ci-changes.mjs"], {
        cwd: REPO,
        env: {
          ...process.env,
          EVENT: "pull_request",
          HEAD_REF: "fix/x",
          DRAFT: draft,
          BASE_SHA: "HEAD",
          HEAD_SHA: "HEAD",
          GITHUB_OUTPUT: join(dir, "out"),
          GITHUB_STEP_SUMMARY: join(dir, "summary"),
          SELECTION_OUT: join(dir, "selection.json"),
        },
      });
      return {
        out: readFileSync(join(dir, "out"), "utf8").split("\n"),
        summary: readFileSync(join(dir, "summary"), "utf8"),
        selection: existsSync(join(dir, "selection.json"))
          ? JSON.parse(readFileSync(join(dir, "selection.json"), "utf8"))
          : null,
      };
    };
    const draft = run("true");
    expect(draft.out).toEqual(
      expect.arrayContaining(["suites=false", "draft_hold=true", "e2e=false"])
    );
    expect(draft.summary).toContain("| Full suite | not reported (draft");
    // An empty diff is not docs-only: the tier selects nothing to widen from,
    // and every output a judge reads is present.
    const ready = run("false");
    for (const key of [
      "suites",
      "scope",
      "shards",
      "shard_count",
      "selected",
      "select",
      "e2e",
      "reason",
    ])
      expect(
        ready.out.some((l) => l.startsWith(`${key}=`)),
        key
      ).toBe(true);
    expect(ready.out).toEqual(expect.arrayContaining(["draft_hold=false"]));
    // An empty diff selects every tripwire, written to the file the shards
    // and the judge read; a draft writes none. The outputs carry THAT plan's
    // shard count, whatever it is: the tripwire floor sits at the per-shard
    // budget (one more tripwire makes it 2 shards), and how many shards a
    // selection gets is pinned above, at a stated budget ("a selection comes
    // with its shard plan").
    const planned = ready.selection?.shards ?? 0;
    expect(planned).toBeGreaterThanOrEqual(1);
    const matrix = Array.from({ length: planned }, (_, i) => i + 1);
    expect(ready.out).toEqual(
      expect.arrayContaining([
        "scope=selected",
        `shards=${JSON.stringify(matrix)}`,
        `shard_count=${planned}`,
        "select=true",
      ])
    );
    expect(selectionProblems(ready.selection, graph.tripwires)).toEqual([]);
    expect(draft.selection).toBeNull();
    // An empty diff touches nothing the image is made of: the image jobs pass
    // through "Not affected", with the reason they print.
    expect(ready.out).toEqual(expect.arrayContaining(["image=false"]));
    expect(ready.out.find((l) => l.startsWith("image_reason="))).toContain(
      "IMAGE_INPUTS"
    );
    expect(ready.summary).toContain(
      "| Docker image + deploy tests | skipped: not affected (IMAGE_INPUTS)"
    );
    expect(ready.summary).toContain("### What this run checks");
  }, 60_000);
});

// ci.yml read as text: the jobs block, split per job at two-space indent.
describe("ci.yml: every required check runs, and passes a skipped tier only out loud", () => {
  const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");
  const jobs = ci
    .slice(ci.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[A-Za-z0-9_-]+:\s*\n)/)
    .slice(1)
    .map((block) => ({
      id: /^ {2}([A-Za-z0-9_-]+):/m.exec(block)?.[1] ?? "",
      // A job renamed on a draft is found by the name every other run reports.
      name: (/^ {4}name: (.+)$/m.exec(block)?.[1] ?? "")
        .replace(/^"|"$/g, "")
        .replace(
          /^\$\{\{ needs\.changes\.outputs\.(?:hold == 'draft'|held == 'true') && '[^']*' \|\| '([^']*)' \}\}$/,
          "$1"
        ),
      if: /^ {4}if: (.+)$/m.exec(block)?.[1] ?? "",
      env: /^ {4}env:\n((?: {6}.*\n)+)/m.exec(block)?.[1] ?? "",
      matrix: /^ {6}matrix:/m.test(block),
      steps: (block.split(/^ {4}steps:\n/m)[1] ?? "")
        .split(/^ {6}- /m)
        .slice(1),
      block,
    }));
  const HOLD = "needs.changes.outputs.hold != ''";
  const NEGCTL_HOLD = "needs.changes.outputs.hold == 'negctl'";
  // DERIVED: the jobs named like the ruleset's required checks.
  const required = jobs.filter((j) => QUEUE_REUSE_CHECKS.includes(j.name));

  it("the scan finds the 4 required checks, once each", () => {
    expect(jobs.length).toBeGreaterThan(10);
    expect(required.map((j) => j.name).sort()).toEqual(
      [...QUEUE_REUSE_CHECKS].sort()
    );
  });

  // The one skip: a draft that waits for the merge queue (`held`), and then
  // the job reports another name (scripts/ci/queue-first.tripwire.test.ts).
  it("no required check can be skipped by its `if:` (#441)", () => {
    for (const j of required)
      expect(j.if, j.name).toBe(
        "${{ !cancelled() && needs.changes.outputs.held != 'true' }}"
      );
  });

  // Each required check: a step that passes WITHOUT doing the work exists,
  // runs only on a SUCCESSFUL `changes` that named an explicit value (an
  // empty output — `changes` crashed — never reaches it), never on a hold or
  // a red preflight, and writes why to the run's summary. Every step after it
  // that does the work is gated on RUN_WORK, which is true when `changes`
  // failed.
  it.each([
    ["Release gate", "needs.changes.outputs.gate == 'false'"],
    ["Full suite", "needs.changes.outputs.suites == 'false'"],
    ["API e2e", "needs.changes.outputs.e2e == 'false'"],
    ["Reference docs are current", "needs.changes.outputs.reuse == 'true'"],
    [
      "Dependent repos typecheck",
      "needs.changes.outputs.dependents == 'false'",
    ],
  ])("%s: an explicit, logged pass; the work gated", (name, decision) => {
    const j = required.find((x) => x.name === name);
    expect(j, name).toBeDefined();
    const i = j!.steps.findIndex((s) => /^name: (Not affected|Reused)/.test(s));
    expect(i, `${name}: no "Not affected" step`).toBeGreaterThan(0);
    const pass = j!.steps[i];
    expect(pass).toContain("needs.changes.result == 'success'");
    expect(pass).toContain(decision);
    expect(pass).toContain("needs.preflight.outputs.hold != 'true'");
    expect(pass).toContain("GITHUB_STEP_SUMMARY");
    expect(pass).not.toMatch(/exit [1-9]/);
    expect(j!.env, name).toMatch(
      /RUN_WORK: \$\{\{ (needs\.changes\.result != 'success' \|\| )?needs\.changes\.outputs\.\w+ != '(false|true)' \}\}/
    );
    if (name !== "Reference docs are current")
      expect(j!.env).toContain("needs.changes.result != 'success'");
    // Every step after the pass does work: each one is gated.
    const after = j!.steps.slice(i + 1);
    expect(after.length, name).toBeGreaterThan(0);
    // "Dependent repos typecheck" has two halves: RUN_WORK (the typecheck)
    // and CP_WORK (control-plane-api parity, scripts/ci/cp-parity.mjs); a
    // step gated on CP_WORK alone must be one of the parity steps.
    for (const s of after) {
      const head = s.split("\n")[0];
      const cpStep = /Control plane parity|control-plane-api/.test(head);
      expect(s, `${name}: ${head}`).toMatch(
        cpStep
          ? /\n\s+if: \$\{\{ .*env\.CP_WORK == 'true'.* \}\}\n/
          : /\n\s+if: \$\{\{ .*env\.RUN_WORK == 'true'.* \}\}\n/
      );
    }
  });

  it("the shards and the judge read the same selection and shard count", () => {
    const shard = jobs.find((j) => j.id === "full-suite-shard");
    const judge = jobs.find((j) => j.name === "Full suite");
    const SELECT =
      "TEST_RATCHET_SELECT: ${{ needs.changes.result == 'success' && needs.changes.outputs.select == 'true' && format('{0}/selection/selection.json', runner.temp) || '' }}";
    const COUNT =
      "${{ needs.changes.result == 'success' && needs.changes.outputs.shard_count || 8 }}";
    for (const j of [shard, judge]) {
      expect(j?.block).toContain(SELECT);
      expect(j?.block).toContain(COUNT);
      // Each downloads the one selection file the changes job uploads.
      expect(j?.block).toMatch(
        /download-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+name: selection\n/
      );
    }
    // The shard matrix is the decision's own, the committed plan's 8 when it failed.
    expect(shard?.block).toContain(
      "shard: ${{ fromJSON(needs.changes.result == 'success' && needs.changes.outputs.shards || '[1,2,3,4,5,6,7,8]') }}"
    );
    expect(shard?.block).toContain(`--shard=\${{ matrix.shard }}/${COUNT}`);
    expect(judge?.block).toContain(`--shards=${COUNT}`);
    const changes = jobs.find((j) => j.name === "What changed");
    for (const o of [
      "scope",
      "shards",
      "shard_count",
      "selected",
      "select",
      "e2e",
      "reason",
    ])
      expect(changes?.block).toContain(
        `${o}: \${{ steps.decide.outputs.${o} }}`
      );
    expect(changes?.block).toContain(
      "SELECTION_OUT: ${{ runner.temp }}/selection/selection.json"
    );
    expect(changes?.block).toMatch(
      /upload-artifact@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+name: selection\n\s+path: \$\{\{ runner\.temp \}\}\/selection\/selection\.json\n\s+if-no-files-found: error/
    );
  });

  it("the changes job exports hold and passes the base ref", () => {
    const changes = jobs.find((j) => j.name === "What changed");
    expect(changes?.block).toContain("hold: ${{ steps.decide.outputs.hold }}");
    expect(changes?.block).toContain(
      "image_reason: ${{ steps.decide.outputs.image_reason }}"
    );
    expect(changes?.block).toContain("BASE_REF: ${{ github.base_ref }}");
  });

  it("ci.yml runs for a pull request to ANY base", () => {
    const on = ci.slice(ci.indexOf("\non:\n"), ci.indexOf("\njobs:\n"));
    const prBlock = /^ {2}pull_request:\n((?: {4}.*\n| *#.*\n)*)/m.exec(on);
    expect(prBlock).not.toBeNull();
    expect(prBlock?.[1]).not.toMatch(/^ {4}branches:/m);
  });

  it("the Release gate's FIRST step fails a negctl hold", () => {
    const gate = jobs.find((j) => j.name === "Release gate");
    const first = gate?.steps[0] ?? "";
    expect(first).toContain(`if: \${{ ${NEGCTL_HOLD} }}`);
    expect(first).toMatch(/\n\s+exit 1\n/);
  });

  it("Reference docs reports red for a negctl branch instead of skipping", () => {
    const job = jobs.find((j) => j.name === "Reference docs are current");
    expect(job?.steps[0]).toContain("startsWith(github.head_ref, 'negctl/')");
    expect(job?.steps[0]).toMatch(/\n\s+exit 1\n/);
  });

  it("both suite checks fail a hold at their FIRST step", () => {
    for (const name of ["Full suite", "API e2e"]) {
      const first = jobs.find((j) => j.name === name)?.steps[0] ?? "";
      expect(first, name).toContain(`if: \${{ ${HOLD} }}`);
      expect(first, name).toMatch(/\n\s+exit 1\n/);
    }
  });

  it.each(["Full suite", "API e2e"])(
    "%s: a draft reports no check of that name; every other run does",
    (name) => {
      const job = jobs.find((j) => j.name === name)!;
      const raw = /^ {4}name: (.+)$/m.exec(job.block)?.[1] ?? "";
      // The name GitHub gives the job, for one value of `changes`' hold.
      const named = (expr: string, hold: string) => {
        const m =
          /^\$\{\{ needs\.changes\.outputs\.hold == 'draft' && '([^']+)' \|\| '([^']+)' \}\}$/.exec(
            expr
          );
        return m ? (hold === "draft" ? m[1] : m[2]) : expr;
      };
      expect(QUEUE_REUSE_CHECKS).not.toContain(named(raw, "draft"));
      // "" is also a crashed `changes`: the required name, and the work runs.
      for (const hold of ["", "stacked", "negctl"])
        expect(named(raw, hold)).toBe(name);
      // Negative control: a plain name reports the required check on a draft.
      expect(QUEUE_REUSE_CHECKS).toContain(named(name, "draft"));

      // The hold step passes ONLY for the draft, the case that was renamed.
      const script = (job.steps[0].split(/^ {8}run: \|\n/m)[1] ?? "").replace(
        /^ {10}/gm,
        ""
      );
      const exit = (HOLD: string) =>
        spawnSync("bash", ["-c", script], { env: { ...process.env, HOLD } })
          .status;
      expect(["draft", "stacked", "negctl"].map(exit)).toEqual([0, 1, 1]);
    }
  );

  it("a red main names the commits since the last all-green main", () => {
    const job = jobs.find((j) => j.id === "red-main");
    expect(job, "job exists").toBeDefined();
    expect(job?.if).toContain("github.event_name == 'push'");
    expect(job?.if).toContain("github.ref == 'refs/heads/main'");
    expect(job?.if).toContain("!cancelled()");
    for (const id of [
      "release-gate",
      "full-suite",
      "api-e2e",
      "reference-docs",
    ])
      expect(job?.if).toContain(`needs.${id}.result != 'success'`);
    expect(job?.block).toContain(
      'node scripts/ci/release-gate-wait.mjs --culprits "$REPO" "$SHA"'
    );
    expect(job?.block).toMatch(/fetch-depth: \d+/);
  });

  it("the Dependent repos job checks out the three repos, with the Reader App token", () => {
    const job = jobs.find((j) => j.name === "Dependent repos typecheck");
    expect(job, "job exists").toBeDefined();
    // a required check (2026-11-09): skipped only for a draft that waits
    expect(job?.if).toBe(
      "${{ !cancelled() && needs.changes.outputs.held != 'true' }}"
    );
    expect(job?.block).toContain("repository: Synap-core/browser");
    expect(job?.block).toContain("repository: Synap-core/relay-app");
    // app-bases comes through monorepo-setup, whose token covers it.
    expect(job?.block).toContain("uses: ./.github/actions/monorepo-setup");
    expect(job?.block).toMatch(
      /repositories: \|\n\s+app-bases\n\s+browser\n\s+relay-app/
    );
    expect(job?.block).toContain("permission-contents: read");
    const changes = jobs.find((j) => j.name === "What changed");
    expect(changes?.block).toContain(
      "dependents: ${{ steps.decide.outputs.dependents }}"
    );
    expect(changes?.block).toContain(
      "cp_parity: ${{ steps.decide.outputs.cp_parity }}"
    );
  });

  it("the Dependent repos job runs control-plane-api's parity tests on a PR, head vs base", () => {
    const job = jobs.find((j) => j.name === "Dependent repos typecheck")!;
    expect(job.env).toContain(
      "CP_WORK: ${{ github.event_name == 'pull_request' && (needs.changes.result != 'success' || needs.changes.outputs.cp_parity != 'false') }}"
    );
    const step = (name: string) => {
      const s = job.steps.find(
        (x) => x.startsWith(`name: ${name}`) || x.startsWith(`name: "${name}`)
      );
      expect(s, name).toBeDefined();
      return s!;
    };
    // The Companion parser hands a control-plane-api branch to its checkout.
    expect(step("Companion refs")).toContain(
      'synap-control-plane-api) echo "cp=$r"'
    );
    expect(step("Mint control-plane-api read token")).toMatch(
      /repositories: control-plane-api\n\s+permission-contents: read/
    );
    expect(step("Checkout control-plane-api")).toContain(
      "ref: ${{ steps.companions.outputs.cp }}"
    );
    expect(step("Control plane parity: which")).toContain(
      "cp-parity.mjs affected --cp .cp-parity-checkout"
    );
    const runs = step("Control plane parity: run the tests");
    expect(runs).toContain('--backend "$ROOT/backend-head"');
    expect(runs).toContain('--backend "$ROOT/backend-base"');
    // Nothing installs or runs unless a test reads what the PR changed.
    for (const name of [
      "Control plane parity: Node 22",
      "Control plane parity: pnpm store path",
      "Control plane parity: pnpm store cache",
      "Control plane parity: run the tests",
      "Control plane parity: Verdict",
    ])
      expect(step(name), name).toContain(
        "steps.cp-affected.outputs.affected == 'true'"
      );
    const v = step("Control plane parity: Verdict");
    expect(v).toContain("cp-parity.mjs verdict");
    expect(v).not.toContain("continue-on-error");
    // A red typecheck never hides it.
    for (const s of job.steps.filter((x) =>
      /Control plane parity|control-plane-api/.test(x.split("\n")[0])
    ))
      expect(s, s.split("\n")[0]).toContain("!cancelled()");
  });

  it("the Dependent repos job fails on what the change breaks, at a companion when named", () => {
    const job = jobs.find((j) => j.name === "Dependent repos typecheck")!;
    const step = (name: string) => {
      const s = job.steps.find((x) => x.startsWith(`name: ${name}`));
      expect(s, name).toBeDefined();
      return s!;
    };
    // No typecheck may pass by itself: no continue-on-error left on the job.
    expect(job.block).not.toContain(
      "continue-on-error: true\n        working-directory"
    );
    for (const s of job.steps)
      if (/typecheck|type-check|Verdict/i.test(s.split("\n")[0]))
        expect(s, s.split("\n")[0]).not.toContain("continue-on-error");
    // The PR body's Companion lines pin the dependents' refs.
    expect(step("Companion refs")).toContain(
      "node scripts/layout/layout.mjs companions --body-env PR_BODY --self backend"
    );
    expect(step("Monorepo layout")).toContain(
      "refs: ${{ steps.companions.outputs.layout }}"
    );
    expect(step("Checkout browser")).toContain(
      "ref: ${{ steps.companions.outputs.browser }}"
    );
    expect(step("Checkout relay-app")).toContain(
      "ref: ${{ steps.companions.outputs.relay }}"
    );
    // The backend's own node_modules (its @trpc/* hoist) never shadows the
    // slice's: the linked packages resolve like the devbox's one root install.
    expect(step("Lay out the root workspace slice")).toContain(
      "rm -rf node_modules packages/*/node_modules"
    );
    // The app dists the devbox builds before typechecking (APP_DIST_FILTER).
    expect(step("Build the app packages")).toContain(
      '--filter "./browser^..."'
    );
    // Head, then (only when red) the base's shared packages, then the verdict.
    expect(step("Typecheck the dependents at this head")).toContain(
      "dependents-typecheck.mjs run"
    );
    expect(step("Typecheck the red ones again")).toContain(
      "steps.head.outputs.red == 'true'"
    );
    expect(step("Verdict")).toContain("dependents-typecheck.mjs verdict");
    // Person doors: runs on the laid-out siblings even after a red typecheck,
    // and reads both sides from git (the base step rewrites api-types).
    const doors = step("Person doors");
    expect(doors).toContain("!cancelled()");
    expect(doors).toContain("person-doors.mjs check --root ..");
    expect(doors).toContain(
      'git show "$1:packages/api-types/src/generated.d.ts"'
    );
    // The built-in agent templates: on app-bases main, the copy read from git.
    const agents = step("Built-in agent templates");
    expect(agents).toContain("!cancelled()");
    expect(agents).toContain("official-agents.mjs check --copy");
    expect(agents).toContain('git show "HEAD:');
  });
});
