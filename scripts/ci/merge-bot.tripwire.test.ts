/**
 * merge-bot.mjs enqueues backend PRs into the merge queue and runs main's
 * victims again. A wrong "enqueue" puts a red, draft, unowned or
 * self-certifying PR in front of main; a wrong "run again" spends ~6 of the
 * org's 20 jobs per PR, forever if the once-only guard breaks. So this pins
 * each eligibility condition both ways, the CI-infrastructure refusal, the
 * red-main default, the jump rule, the red window, the once-only guard, the
 * fail-safe without the app's secrets, the secrets' environment, and the
 * writes the bot must never make, through the real script driving a fake
 * `gh` (the argument shapes are the wire).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 *
 * NOT covered (needs the live API): that GitHub accepts the mutations from
 * the app's token, that `jump` is allowed for an app, that an app's
 * `ready_for_review` starts CI without approval, the exact text of GitHub's
 * "already queued" error (ALREADY_QUEUED is a guess at it).
 */
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALREADY_QUEUED,
  GITHUB_ACTIONS_APP_ID,
  HOLD_ASSOCIATIONS,
  INFRA_HOLD_HOURS,
  INFRA_PATHS,
  INFRA_REASON,
  MAX_INFRA_RETRIES_PER_HEAD,
  MAX_WHY_COMMENTS,
  MAX_QUEUE_FAILURES_PER_HEAD,
  MAX_TOGGLES_PER_SWEEP,
  MERGE_BOT_LOGIN,
  NOT_MERGEABLE,
  RERUN_CHECK_NAME,
  COMPANION_MARKER,
  commitCarriers,
  countedFailures,
  companionHolds,
  hasMarker,
  notQueuedWhy,
  descendantNumbers,
  dependabotOnly,
  dependsState,
  dequeueReason,
  enqueueDecision,
  enqueueReasons,
  ghTransport,
  greenSince,
  headCiSince,
  holdOf,
  holdTerms,
  markHolders,
  infraFilesOf,
  isInfraPath,
  isMainRedFix,
  jumpReason,
  latestEnqueueOf,
  liveRequiredChecks,
  mainRedFixWindow,
  mainRedWindow,
  mainState,
  prGates,
  queueDraftMarker,
  queueFailuresSince,
  requiredChecksState,
  runBot,
  sameFiles,
  settleHolds,
  sharedCommitOf,
  sweepDecisions,
  victimDecision,
  // @ts-expect-error — plain ESM script, no declarations
} from "./merge-bot.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { FIX_NAMES_MARKER } from "./fix-names.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { classifyRun, CODE_STEPS, shown } from "./queue-failure.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { REQUIRED_CHECKS } from "./release-gate-wait.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { evaluateAll, parseCompanions } from "../layout/layout.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const SID = "4a33beb9-716a-4b54-a0ac-51255a973db5";
const HEAD = "a".repeat(40);

type Pr = Record<string, any>;
const pr = (over: Pr = {}): Pr => ({
  id: "PR_kwDOabc",
  number: 500,
  title: "feat: a thing",
  body: `What.\n\nPod session: ${SID}\n`,
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefName: "feat/a-thing",
  headRefOid: HEAD,
  isCrossRepository: false,
  mergeable: "MERGEABLE",
  isInMergeQueue: false,
  author: { login: "Antoinesrvt" },
  labels: { nodes: [] },
  // One commit of its own, as the GraphQL listing returns it.
  commits: { nodes: [{ commit: { oid: `own-${over.number ?? 500}` } }] },
  ...over,
});
const labelled = (...names: string[]) => ({
  labels: { nodes: names.map((name) => ({ name })) },
});
const checkRun = (
  name: string,
  conclusion: string | null = "success",
  over: Pr = {}
) => ({
  id: 1,
  name,
  head_sha: HEAD,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  started_at: "2026-10-29T10:00:00Z",
  app: { id: GITHUB_ACTIONS_APP_ID },
  ...over,
});
const greenRuns = () => REQUIRED_CHECKS.map((n: string) => checkRun(n));
const greenChecks = () => requiredChecksState(greenRuns(), HEAD);
// The required checks of greenRuns() went green at 10:00Z.
const GREEN_AT = Date.parse("2026-10-29T10:00:00Z");
const LANDED = { state: "landed", behind: [] };
const SOURCE_FILES = [{ filename: "packages/api/src/x.ts" }];
const decide = (p: Pr, over: Pr = {}) =>
  enqueueDecision({
    companions: [],
    pr: p,
    checks: greenChecks(),
    depends: LANDED,
    files: SOURCE_FILES,
    shared: null,
    ...over,
  });

// 29 Oct 2026: #310, green on its own checks, was enqueued at one head three
// times while the queue failed it on a real type error.
describe("merge-bot: a head the queue keeps failing is held until a push", () => {
  const removed = (createdAt: string, reason = "failed_checks") => ({
    createdAt,
    reason,
  });
  const withRemovals = (...nodes: Pr[]) => pr({ timelineItems: { nodes } });
  const since = headCiSince(greenRuns(), HEAD); // 10:00Z
  it("the head's CI began at its earliest check run on that head", () => {
    expect(since).toBe(Date.parse("2026-10-29T10:00:00Z"));
    const older = checkRun("Preflight", "success", {
      started_at: "2026-10-29T09:58:00Z",
    });
    const otherHead = checkRun("Preflight", "success", {
      head_sha: "b".repeat(40),
      started_at: "2026-10-29T08:00:00Z",
    });
    expect(headCiSince([...greenRuns(), older, otherHead], HEAD)).toBe(
      Date.parse("2026-10-29T09:58:00Z")
    );
    expect(headCiSince([], HEAD)).toBeNull();
  });
  it("only red removals after the head's CI began count", () => {
    const p = withRemovals(
      removed("2026-10-29T09:00:00Z"), // an older head's red
      removed("2026-10-29T10:20:00Z", "merge_conflict"), // not the PR's red
      removed("2026-10-29T10:30:00Z", "manual"),
      removed("2026-10-29T10:40:00Z")
    );
    expect(queueFailuresSince(p, since)).toBe(1);
    expect(queueFailuresSince(pr(), since)).toBe(0);
    expect(queueFailuresSince(p, null)).toBe(0);
  });
  it("one red is retried (a flake); the second at the same head holds it", () => {
    expect(MAX_QUEUE_FAILURES_PER_HEAD).toBe(2);
    expect(decide(pr(), { queueFailures: 1 }).enqueue).toBe(true);
    const d = decide(pr(), { queueFailures: 2 });
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join(" ")).toMatch(/failed it 2 times at this head/);
  });
});

describe("merge-bot: the Pod session line (pod-observation.mjs's parser)", () => {
  it.each([
    ["a plain line", `Pod session: ${SID}`],
    ["text after the id", `Pod session: ${SID} (child of wave session x).`],
    ["a code-spanned id", "Pod session: `" + SID + "`"],
    ["indented, any case", `  pod Session: ${SID.toUpperCase()}`],
  ])("enqueued: %s", (_n, line) => {
    expect(decide(pr({ body: `x\n${line}\ny` })).enqueue).toBe(true);
  });
  it.each([
    ["no line", "What and why."],
    ["mid-line mention", `Devbox at 2c19950c7 (pod session ${SID}):`],
    ["a short id", "Pod session: 9307efb5"],
  ])("not enqueued: %s", (_n, body) => {
    const d = decide(pr({ body }));
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join("; ")).toContain("Pod session");
  });
});

describe("merge-bot: the jump rule", () => {
  const RED = { mainRed: true };
  it.each([
    [
      "a fix/main-red-* branch",
      { headRefName: "fix/main-red-tokens-mirror" },
      "main-red fix",
    ],
    [
      "the culprit finder's revert branch",
      { headRefName: "fix/main-red-revert-409270a3" },
      "main-red fix",
    ],
    [
      "a fix: main red title",
      { title: "fix: main red, the ochre-tokens mirror" },
      "main-red fix",
    ],
    [
      "a fix(scope): main red title",
      { title: "fix(ci): main red @409270a3" },
      "main-red fix",
    ],
    ["any case", { title: "Fix: Main red after #476" }, "main-red fix"],
    [
      "GitHub's revert title",
      { title: 'Revert "feat: purpose-first keys"' },
      "revert",
    ],
    ["the security label", labelled("security"), "security fix"],
    [
      "the Security label, any case",
      labelled("ci", "Security"),
      "security fix",
    ],
  ])("jumps while main is red: %s", (_n, over: Pr, why: string) => {
    expect(jumpReason(pr(over), RED)).toBe(why);
    expect(decide(pr(over), { mainRed: "red" })).toMatchObject({
      enqueue: true,
      jump: true,
      jumpReason: why,
    });
  });
  it.each([
    ["a fix/main-red-* branch", { headRefName: "fix/main-red-x" }],
    ["a fix: main red title", { title: "fix: main red" }],
    ["GitHub's revert title", { title: 'Revert "feat: x"' }],
  ])("does NOT jump while main is green: %s", (_n, over: Pr) => {
    expect(jumpReason(pr(over), { mainRed: false })).toBeNull();
    expect(decide(pr(over))).toMatchObject({ enqueue: true, jump: false });
  });
  it("the security label jumps while main is green too", () => {
    expect(decide(pr(labelled("security")))).toMatchObject({
      jump: true,
      jumpReason: "security fix",
    });
  });
  it.each([
    ["an ordinary PR", {}],
    [
      "a fix/security-* branch (anyone can name a branch)",
      { headRefName: "fix/security-token-leak" },
    ],
    [
      "a fix(security) title (anyone can write a title)",
      { title: "fix(security): scope the hub key" },
    ],
    [
      "a label that only contains the word",
      labelled("security-review", "insecure"),
    ],
    ["fix/main-redo-cache", { headRefName: "fix/main-redo-cache" }],
    ["feat/main-red-banner", { headRefName: "feat/main-red-banner" }],
    ["feat: main red banner", { title: "feat: main red banner" }],
    ["fix: mainly red tests", { title: "fix: mainly red tests" }],
    ["chore: fix main red later", { title: "chore: fix main red later" }],
    ["a revert: title (no quote)", { title: "revert: the old banner" }],
    ['a "Reverted" title', { title: 'Reverted "x" by hand' }],
    ["Revert in the middle", { title: 'fix: Revert "x" partly' }],
  ])("never jumps, even while main is red: %s", (_n, over: Pr) => {
    expect(jumpReason(pr(over), RED)).toBeNull();
  });
  it("isMainRedFix reads the branch and the title", () => {
    expect(isMainRedFix(pr({ headRefName: "fix/main-red-y" }))).toBe(true);
    expect(isMainRedFix(pr())).toBe(false);
  });
});

describe("merge-bot: while main is red, only jumpers are enqueued (founder default)", () => {
  it("an ordinary green PR waits while main is red", () => {
    const d = decide(pr(), { mainRed: "red" });
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join("; ")).toMatch(/main is red/);
  });
  it("main's state unknown: only a security fix", () => {
    expect(decide(pr(), { mainRed: "unknown" }).enqueue).toBe(false);
    expect(
      decide(pr({ headRefName: "fix/main-red-x" }), { mainRed: "unknown" })
        .enqueue
    ).toBe(false);
    expect(
      decide(pr(labelled("security")), { mainRed: "unknown" }).enqueue
    ).toBe(true);
  });
  it("the founder's override enqueues every eligible PR", () => {
    expect(decide(pr(), { mainRed: "red", whileRed: true }).enqueue).toBe(true);
  });
  it("main's state from its finished push runs", () => {
    expect(
      mainState([
        mainRun(2, "failure", "2026-10-29T09:00:00Z"),
        mainRun(1, "success", "2026-10-29T08:00:00Z"),
      ])
    ).toBe("red");
    expect(
      mainState([
        mainRun(2, "cancelled", "2026-10-29T09:00:00Z"),
        mainRun(1, "success", "2026-10-29T08:00:00Z"),
      ])
    ).toBe("green");
    expect(mainState([])).toBe("unknown");
  });
  // Lane R (29 Nov 2026): red-main.yml re-runs a red main run whose files no
  // commit reaches. A re-run keeps its id and created_at; while it runs it is
  // not a verdict, and its green ends the hold on the pass its completion
  // triggers (workflow_run fires per attempt: 17:46Z and 21:34Z for run
  // 46167404618's attempts 1 and 2).
  it("an auto re-run of the red run: not a verdict while it runs; its green ends the main-red hold", () => {
    const before = mainRun(1, "success", "2026-11-28T14:24:57Z");
    const red = mainRun(2, "failure", "2026-11-28T16:51:50Z");
    expect(mainState([red, before])).toBe("red");
    const rerunning = { ...red, status: "in_progress", conclusion: null };
    expect(mainState([rerunning, before])).toBe("green");
    expect(mainState([rerunning])).toBe("unknown");
    const green = { ...red, conclusion: "success", run_attempt: 2 };
    expect(mainState([green, before])).toBe("green");
    expect(decide(pr(), { mainRed: mainState([green, before]) }).enqueue).toBe(
      true
    );
  });
});

describe("merge-bot: a PR touching CI or test infrastructure waits 2 h after green, or a /hold", () => {
  it.each([
    [".github/workflows/ci.yml"],
    [".github/actions/monorepo-setup/action.yml"],
    ["scripts/ci/merge-bot.mjs"],
    ["scripts/ci-changes.mjs"],
    ["scripts/test-ratchet.mjs"],
    ["scripts/test-ratchet-baseline.txt"],
    ["scripts/layout/hold.mjs"],
    ["scripts/tripwires.mjs"],
    ["scripts/tripwire-discovery.mjs"],
    ["scripts/preflight.mjs"],
    ["scripts/check-publish-freshness.mjs"],
    // A PR that lowers a floor would otherwise certify its own lost tests.
    ["scripts/test-floors.json"],
    ["scripts/test-floor.mjs"],
    ["packages/api/vitest.config.ts"],
    ["packages/database/vitest.unit.config.ts"],
    ["turbo.json"],
    [".husky/pre-push"],
    ["ci/scripts/check.mjs"],
  ])("held until 2 h after green: %s", (path) => {
    expect(isInfraPath(path)).toBe(true);
    const d = decide(pr(), {
      files: [{ filename: path }],
      green: GREEN_AT,
      now: GREEN_AT + 60_000,
    });
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join("; ")).toContain(INFRA_REASON);
    expect(d.reasons.join("; ")).toContain("enqueued from 12:00Z");
  });
  const infra = [{ filename: ".github/workflows/ci.yml" }];
  const HOUR = 3600_000;
  it("enqueued once the hold is over, and not a minute before", () => {
    expect(INFRA_HOLD_HOURS).toBe(2);
    const at = (now: number) =>
      decide(pr(), { files: infra, green: GREEN_AT, now });
    expect(at(GREEN_AT + 2 * HOUR - 60_000).enqueue).toBe(false);
    expect(at(GREEN_AT + 2 * HOUR).enqueue).toBe(true);
  });
  it("an unknown green time holds it (never read as 'long ago')", () => {
    for (const green of [null, undefined])
      expect(
        decide(pr(), {
          files: infra,
          green,
          now: GREEN_AT + 9 * HOUR,
        }).reasons.join("; ")
      ).toContain("went green is unknown");
  });
  const comment = (body: string, at: string, assoc = "OWNER") => ({
    body,
    createdAt: at,
    authorAssociation: assoc,
    author: { login: "Antoinesrvt" },
  });
  const withComments = (...nodes: Pr[]) => pr({ comments: { nodes } });
  it("a maintainer's /hold keeps it out after the 2 h; a later /unhold lets it go", () => {
    const late = GREEN_AT + 5 * HOUR;
    const held = withComments(comment("/hold", "2026-10-29T10:30:00Z"));
    const d = decide(held, { files: infra, green: GREEN_AT, now: late });
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join("; ")).toContain("on hold: /hold by Antoinesrvt");
    const released = withComments(
      comment("/hold", "2026-10-29T10:30:00Z"),
      comment("looked at it\n/unhold", "2026-10-29T11:00:00Z")
    );
    expect(
      decide(released, { files: infra, green: GREEN_AT, now: late }).enqueue
    ).toBe(true);
  });
  it("a /hold counts only from someone with write access, and only on its own line", () => {
    expect(
      holdOf(withComments(comment("/hold", "2026-10-29T10:30:00Z", "NONE")))
    ).toBeNull();
    expect(
      holdOf(
        withComments(
          comment("please do not /hold this", "2026-10-29T10:30:00Z")
        )
      )
    ).toBeNull();
    for (const assoc of ["OWNER", "MEMBER", "COLLABORATOR"])
      expect(
        holdOf(withComments(comment(" /hold ", "2026-10-29T10:30:00Z", assoc)))
      ).toMatchObject({ by: "Antoinesrvt" });
  });
  it("a /hold holds any PR, not only an infrastructure one", () => {
    const held = withComments(comment("/hold", "2026-10-29T10:30:00Z"));
    expect(decide(held).reasons.join("; ")).toContain("on hold");
    expect(decide(withComments()).enqueue).toBe(true);
  });
  it.each([
    ["packages/api/src/routers/x.ts"],
    ["packages/api/src/x.test.ts"],
    // A product file that is not code (no docs-only path here: a docs-only
    // PR runs no tests, so ci-changes' guard forbids a test naming one).
    ["packages/database/migrations/0300_example.sql"],
    ["scripts/gen-types.mjs"],
    ["packages/vitest-helpers/src/a.ts"],
  ])("not infrastructure: %s", (path) => {
    expect(isInfraPath(path)).toBe(false);
    expect(decide(pr(), { files: [{ filename: path }] }).enqueue).toBe(true);
  });
  it("a rename OUT of the infrastructure counts (its old name is read)", () => {
    expect(
      infraFilesOf([
        {
          filename: "packages/api/src/old-ci.yml",
          previous_filename: ".github/workflows/ci.yml",
        },
      ])
    ).toEqual([".github/workflows/ci.yml"]);
  });
  it("files that could not be read: refused, never taken for clean", () => {
    const d = decide(pr(), { files: null });
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join("; ")).toMatch(/files could not be read/);
  });
  it("files not read: refused", () => {
    expect(decide(pr(), { files: undefined }).enqueue).toBe(false);
  });
  it("every script the workflows run is classified: infrastructure, or acknowledged product code", () => {
    // Derived, never hand-listed: every path under scripts/ or ci/ that a
    // workflow or composite action names. A new one fails here until it is
    // classified. PRODUCT = scripts CI runs whose verdict is not their own
    // output (they build or test the product; a PR changing them still faces
    // the same tests).
    const PRODUCT = new Set([
      "scripts/docs/gen-reference.ts",
      "scripts/gen-types.mjs",
      "scripts/migrate.js",
      "scripts/pod-observation.mjs",
      "scripts/release-min-from.mjs",
      "scripts/schema-hash.mjs",
      "scripts/skill-runner-sandbox-smoke.mjs",
      "scripts/verify-publishable.mjs",
    ]);
    const roots = [
      join(REPO, ".github/workflows"),
      join(REPO, ".github/actions/monorepo-setup"),
    ];
    const text = roots
      .flatMap((d) => readdirSync(d).map((f) => join(d, f)))
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
    const named = [
      ...new Set(
        [
          ...text.matchAll(
            /(?:\.\/)?((?:scripts|ci)\/[A-Za-z0-9_./-]+\.(?:mjs|js|sh|ts|json|txt))/g
          ),
        ].map((m) => m[1])
      ),
    ];
    expect(named.length).toBeGreaterThan(15); // the scan sees the workflows
    expect(named).toContain("scripts/ci-changes.mjs");
    const unclassified = named.filter(
      (p) => !isInfraPath(p) && !PRODUCT.has(p)
    );
    expect(unclassified).toEqual([]);
    for (const p of PRODUCT) expect(isInfraPath(p)).toBe(false);
    expect(INFRA_PATHS.length).toBeGreaterThan(5);
  });
});

// A Dependabot commit as REST pulls/<n>/commits returns it.
const depCommit = (over: Pr = {}) => ({
  author: { login: "dependabot[bot]" },
  commit: { verification: { verified: true } },
  ...over,
});
describe("merge-bot: Dependabot's PRs are enqueued once green (founder, 2026-10-30)", () => {
  const dep = pr({
    author: { login: "dependabot" },
    headRefName: "dependabot/github_actions/actions/checkout-7.0.1",
    body: "Bumps actions/checkout from 4.4.0 to 7.0.1.",
  });
  const files = [{ filename: ".github/workflows/ci.yml" }];
  it("no Pod session line and a workflow file: enqueued at once, no 2 h hold", () => {
    const d = decide(dep, {
      files,
      commits: true,
      green: GREEN_AT,
      now: GREEN_AT,
    });
    expect(d).toMatchObject({ enqueue: true, reasons: [] });
  });
  it("still needs its required checks green", () => {
    const d = decide(dep, {
      files,
      commits: true,
      checks: requiredChecksState([], HEAD),
    });
    expect(d.enqueue).toBe(false);
  });
  it("dependabotOnly: every commit by dependabot[bot] AND verified", () => {
    expect(dependabotOnly([depCommit(), depCommit()])).toBe(true);
    expect(
      dependabotOnly([
        depCommit(),
        depCommit({ author: { login: "Antoinesrvt" } }),
      ])
    ).toBe(false);
    expect(
      dependabotOnly([
        depCommit({ commit: { verification: { verified: false } } }),
      ])
    ).toBe(false);
    // An unlinked author (a spoofed email GitHub cannot tie to the bot).
    expect(dependabotOnly([depCommit({ author: null })])).toBe(false);
    expect(dependabotOnly([])).toBeNull();
    expect(dependabotOnly(null)).toBeNull();
  });
});

describe("merge-bot: greenSince, when the required checks all went green", () => {
  const done = (name: string, at: string, over: Pr = {}) =>
    checkRun(name, "success", { completed_at: at, ...over });
  it("the latest finish among the required checks", () => {
    const runs = REQUIRED_CHECKS.map((n: string, i: number) =>
      done(n, `2026-10-29T10:0${i}:00Z`)
    );
    expect(greenSince(runs, HEAD)).toBe(
      Date.parse(`2026-10-29T10:0${REQUIRED_CHECKS.length - 1}:00Z`)
    );
  });
  it("null when one is missing, not green, or has no finish time", () => {
    const runs = () =>
      REQUIRED_CHECKS.map((n: string) => done(n, "2026-10-29T10:00:00Z"));
    expect(greenSince(runs().slice(1), HEAD)).toBeNull();
    expect(
      greenSince(
        runs().map((c: Pr, i: number) =>
          i ? c : { ...c, conclusion: "failure" }
        ),
        HEAD
      )
    ).toBeNull();
    expect(
      greenSince(
        runs().map((c: Pr, i: number) =>
          i ? c : { ...c, completed_at: null }
        ),
        HEAD
      )
    ).toBeNull();
  });
  it("a re-run's newer finish counts, another head's does not", () => {
    const runs = REQUIRED_CHECKS.map((n: string) =>
      done(n, "2026-10-29T10:00:00Z")
    );
    runs.push(
      done(REQUIRED_CHECKS[0], "2026-10-29T11:30:00Z", {
        id: 2,
        started_at: "2026-10-29T11:00:00Z",
      }),
      done(REQUIRED_CHECKS[0], "2026-10-29T15:00:00Z", {
        id: 3,
        head_sha: "b".repeat(40),
        started_at: "2026-10-29T14:00:00Z",
      })
    );
    expect(greenSince(runs, HEAD)).toBe(Date.parse("2026-10-29T11:30:00Z"));
  });
});

describe("merge-bot: the required checks", () => {
  it("are the ruleset's five, posted by the app the ruleset names", () => {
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
    expect([...REQUIRED_CHECKS].sort()).toEqual([...required].sort());
    expect(Number(/^GITHUB_ACTIONS_APP_ID=(\d+)/m.exec(sh)?.[1])).toBe(
      GITHUB_ACTIONS_APP_ID
    );
  });
  it("all five success on the head: ok", () => {
    expect(greenChecks().ok).toBe(true);
  });
  it.each(REQUIRED_CHECKS.map((n: string) => [n]))(
    "%s red, running or absent: not ok",
    (name: string) => {
      for (const runs of [
        greenRuns().map((c: Pr) =>
          c.name === name ? checkRun(name, "failure") : c
        ),
        greenRuns().map((c: Pr) =>
          c.name === name ? checkRun(name, null) : c
        ),
        greenRuns().map((c: Pr) =>
          c.name === name ? checkRun(name, "cancelled") : c
        ),
        greenRuns().filter((c: Pr) => c.name !== name),
      ])
        expect(requiredChecksState(runs, HEAD).ok).toBe(false);
    }
  );
  it("a success posted by another app does not count", () => {
    const runs = [
      ...greenRuns().filter((c: Pr) => c.name !== "Full suite"),
      checkRun("Full suite", "success", { app: { id: 999 } }),
      checkRun("Full suite", "failure"),
    ];
    expect(requiredChecksState(runs, HEAD)).toMatchObject({
      ok: false,
      notGreen: ["Full suite: failure"],
    });
  });
  it("the latest run of a name wins", () => {
    const runs = [
      ...greenRuns().filter((c: Pr) => c.name !== "API e2e"),
      checkRun("API e2e", "success", {
        id: 5,
        started_at: "2026-10-29T09:00:00Z",
      }),
      checkRun("API e2e", "failure", {
        id: 6,
        started_at: "2026-10-29T10:30:00Z",
      }),
    ];
    expect(requiredChecksState(runs, HEAD).ok).toBe(false);
  });
  it("checks of another commit do not count", () => {
    expect(
      requiredChecksState(
        greenRuns().map((c: Pr) => ({ ...c, head_sha: "b".repeat(40) })),
        HEAD
      ).ok
    ).toBe(false);
  });
});

describe("merge-bot: enqueue eligibility, each condition both ways", () => {
  it("an eligible PR is enqueued", () => {
    expect(decide(pr())).toMatchObject({
      enqueue: true,
      jump: false,
      jumpReason: null,
      rides: [],
      reasons: [],
    });
  });
  it("mergeable UNKNOWN is not CONFLICTING: enqueued (the mutation refuses a real conflict)", () => {
    expect(decide(pr({ mergeable: "UNKNOWN" })).enqueue).toBe(true);
  });
  const red = (name: string) =>
    requiredChecksState(
      greenRuns().map((c: Pr) =>
        c.name === name ? checkRun(name, "failure") : c
      ),
      HEAD
    );
  it.each([
    ["base not main", { pr: pr({ baseRefName: "develop" }) }, "base"],
    ["closed", { pr: pr({ state: "CLOSED" }) }, "state"],
    ["a draft", { pr: pr({ isDraft: true }) }, "draft"],
    [
      "a negctl branch",
      { pr: pr({ headRefName: "negctl/feat/a-thing" }) },
      "negctl",
    ],
    [
      "a dependabot/ branch a person opened",
      { pr: pr({ headRefName: "dependabot/github_actions/x-1.2" }) },
      "not opened by Dependabot",
    ],
    [
      "Dependabot's PR with a commit a person pushed",
      { pr: pr({ author: { login: "dependabot" } }), commits: false },
      "not made and signed by Dependabot",
    ],
    [
      "Dependabot's PR whose commits could not be read",
      { pr: pr({ author: { login: "dependabot" } }), commits: null },
      "commits could not be read",
    ],
    [
      "Dependabot's PR, commits not read",
      { pr: pr({ author: { login: "dependabot" } }) },
      "commits: not read",
    ],
    ["from a fork", { pr: pr({ isCrossRepository: true }) }, "fork"],
    [
      "no Pod session line",
      { pr: pr({ body: "What and why." }) },
      "Pod session",
    ],
    [
      "a Depends-On still open",
      { pr: pr(), depends: { state: "waiting", behind: [] } },
      "Depends-On",
    ],
    [
      "a Depends-On that cannot land",
      { pr: pr(), depends: { state: "blocked", behind: [] } },
      "Depends-On",
    ],
    ["Depends-On not read", { pr: pr(), depends: undefined }, "Depends-On"],
    [
      "Release gate red",
      { pr: pr(), checks: red("Release gate") },
      "Release gate",
    ],
    ["Full suite red", { pr: pr(), checks: red("Full suite") }, "Full suite"],
    ["checks not read", { pr: pr(), checks: undefined }, "required checks"],
    ["conflicting", { pr: pr({ mergeable: "CONFLICTING" }) }, "conflicting"],
    ["already queued", { pr: pr({ isInMergeQueue: true }) }, "queued"],
  ])("not enqueued: %s", (_n, input: Pr, reason: string) => {
    const d = enqueueDecision({
      checks: greenChecks(),
      depends: LANDED,
      files: SOURCE_FILES,
      ...input,
    });
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join("; ")).toContain(reason);
  });
  it("the shared gates are one function (enqueue and victims)", () => {
    expect(prGates(pr())).toEqual([]);
    expect(prGates(pr({ isDraft: true, isCrossRepository: true }))).toEqual([
      "draft",
      "from a fork",
    ]);
  });
});

// Main's CI push runs (the function sorts).
const mainRun = (
  id: number,
  conclusion: string,
  created: string,
  over: Pr = {}
) => ({
  id,
  event: "push",
  head_branch: "main",
  status: "completed",
  conclusion,
  created_at: created,
  updated_at: created.replace(
    /T(\d\d)/,
    (_m, h) => `T${String(Number(h) + 1).padStart(2, "0")}`
  ),
  ...over,
});
const NOW = Date.parse("2026-10-29T12:00:00Z");

describe("merge-bot: main's red window", () => {
  it("green after one red: from the red push to the green run's end", () => {
    const w = mainRedWindow(
      [
        mainRun(3, "success", "2026-10-29T09:54:00Z"),
        mainRun(2, "failure", "2026-10-29T01:00:00Z"),
        mainRun(1, "success", "2026-10-28T20:00:00Z"),
      ],
      { now: NOW }
    );
    expect(w).toMatchObject({
      start: "2026-10-29T01:00:00Z",
      end: "2026-10-29T10:54:00Z",
      key: "main-green-3",
    });
  });
  it("a streak of reds: the window starts at the FIRST red; cancelled runs say nothing", () => {
    const w = mainRedWindow(
      [
        mainRun(5, "success", "2026-10-29T09:54:00Z"),
        mainRun(4, "failure", "2026-10-29T03:00:00Z"),
        mainRun(3, "cancelled", "2026-10-29T02:00:00Z"),
        mainRun(2, "failure", "2026-10-29T01:00:00Z"),
        mainRun(1, "success", "2026-10-28T20:00:00Z"),
      ],
      { now: NOW }
    );
    expect(w).toMatchObject({
      start: "2026-10-29T01:00:00Z",
      firstRed: { id: 2 },
      lastRed: { id: 4 },
    });
  });
  it("a LATER green does not erase it: the latest transition of the last 24 h still answers", () => {
    const w = mainRedWindow(
      [
        mainRun(4, "success", "2026-10-29T11:00:00Z"),
        mainRun(3, "success", "2026-10-29T09:54:00Z"),
        mainRun(2, "failure", "2026-10-29T01:00:00Z"),
      ],
      { now: NOW }
    );
    expect(w).toMatchObject({
      key: "main-green-3",
      start: "2026-10-29T01:00:00Z",
    });
  });
  it.each([
    [
      "main red again",
      [
        mainRun(3, "failure", "2026-10-29T10:00:00Z"),
        mainRun(2, "success", "2026-10-29T09:00:00Z"),
        mainRun(1, "failure", "2026-10-29T08:00:00Z"),
      ],
    ],
    [
      "green after green, no red in the list",
      [
        mainRun(2, "success", "2026-10-29T09:00:00Z"),
        mainRun(1, "success", "2026-10-29T08:00:00Z"),
      ],
    ],
    [
      "only a running run after the red",
      [
        mainRun(2, "success", "2026-10-29T09:00:00Z", {
          status: "in_progress",
          conclusion: null,
        }),
        mainRun(1, "failure", "2026-10-29T08:00:00Z"),
      ],
    ],
    [
      "a pull_request run is not main",
      [
        mainRun(2, "success", "2026-10-29T09:00:00Z"),
        mainRun(1, "failure", "2026-10-29T08:00:00Z", {
          event: "pull_request",
        }),
      ],
    ],
    [
      "the transition is over 24 h old",
      [
        mainRun(3, "success", "2026-10-29T09:00:00Z"),
        mainRun(2, "success", "2026-10-27T09:00:00Z"),
        mainRun(1, "failure", "2026-10-27T08:00:00Z"),
      ],
    ],
    ["no runs", []],
  ])("no window: %s", (_n, runs) => {
    expect(mainRedWindow(runs, { now: NOW })).toBeNull();
  });
});

const WINDOW = mainRedWindow(
  [
    mainRun(3, "success", "2026-10-29T09:54:00Z"),
    mainRun(2, "failure", "2026-10-29T01:00:00Z"),
  ],
  { now: NOW }
);
const prRun = (over: Pr = {}) => ({
  id: 77,
  event: "pull_request",
  head_sha: HEAD,
  status: "completed",
  conclusion: "failure",
  created_at: "2026-10-29T04:00:00Z",
  ...over,
});
const MAIN_TIP = "c".repeat(40);
const victim = (over: Pr = {}) =>
  victimDecision({
    pr: pr(),
    window: WINDOW,
    latestRun: prRun(),
    markers: [],
    merge: { mergeable: true, behindBy: 3 },
    ...over,
  });

describe("merge-bot: main's victims, run again once", () => {
  it("a PR whose latest run failed while main was red, its branch behind main: main is brought in", () => {
    expect(victim()).toEqual({
      rerun: true,
      reasons: [],
      how: "update-branch",
    });
  });
  it("a branch that already holds main's tip: toggled draft → ready (its test merge has the head's tree)", () => {
    expect(victim({ merge: { mergeable: true, behindBy: 0 } })).toEqual({
      rerun: true,
      reasons: [],
      how: "toggle",
    });
  });
  // 30 Oct: GitHub does not rebuild an idle PR's test merge when main moves.
  // The bot waited for it ("test merge not yet rebuilt on main's tip") on
  // every sweep, and #561 was never run again. Only how far the HEAD is
  // behind main matters now; where the stale test merge sits does not.
  it("a test merge built on an OLD main does not hold it (#561, 30 Oct)", () => {
    const d = victim({
      merge: {
        mergeable: true,
        behindBy: 4,
        baseSha: "d".repeat(40),
        mainSha: MAIN_TIP,
      },
    });
    expect(d.reasons).toEqual([]);
    expect(d).toMatchObject({ rerun: true, how: "update-branch" });
  });
  it("a marker for ANOTHER main red does not hold it", () => {
    expect(
      victim({
        markers: [{ name: RERUN_CHECK_NAME, external_id: "main-green-1" }],
      }).rerun
    ).toBe(true);
  });
  it("a PR touching CI infrastructure is still a victim (toggling certifies nothing)", () => {
    expect(victim({ pr: pr({ headRefName: "ci/x" }) }).rerun).toBe(true);
  });
  it.each([
    ["main not just green", { window: null }, "not just back to green"],
    [
      "IN the merge queue (a draft toggle would dequeue it)",
      { pr: pr({ isInMergeQueue: true }) },
      "in the merge queue",
    ],
    ["a draft", { pr: pr({ isDraft: true }) }, "draft"],
    [
      "a negctl branch (red on purpose)",
      { pr: pr({ headRefName: "negctl/x" }) },
      "negctl",
    ],
    ["base not main", { pr: pr({ baseRefName: "release/1" }) }, "base"],
    ["from a fork", { pr: pr({ isCrossRepository: true }) }, "fork"],
    ["no run", { latestRun: null }, "no CI run"],
    [
      "its run passed",
      { latestRun: prRun({ conclusion: "success" }) },
      "ended success",
    ],
    [
      "its run was cancelled",
      { latestRun: prRun({ conclusion: "cancelled" }) },
      "ended cancelled",
    ],
    [
      "its run is still going",
      { latestRun: prRun({ status: "in_progress", conclusion: null }) },
      "in_progress",
    ],
    [
      "its run predates the red push",
      { latestRun: prRun({ created_at: "2026-10-29T00:59:00Z" }) },
      "not created while main was red",
    ],
    [
      "its run came after main was green",
      { latestRun: prRun({ created_at: "2026-10-29T11:00:00Z" }) },
      "not created while main was red",
    ],
    [
      "its run is of an older commit",
      { latestRun: prRun({ head_sha: "b".repeat(40) }) },
      "another commit",
    ],
    [
      "ALREADY run again for this main red (once only)",
      { markers: [{ name: RERUN_CHECK_NAME, external_id: "main-green-3" }] },
      "already run again",
    ],
    [
      "GitHub is still computing its mergeability",
      { merge: { mergeable: null, behindBy: null } },
      "not ready",
    ],
    [
      "it conflicts with main (update-branch would fail)",
      { merge: { mergeable: false, behindBy: 2 } },
      "not ready",
    ],
    [
      "its head could not be compared with main",
      { merge: { mergeable: true, behindBy: null } },
      "could not compare",
    ],
    ["its merge state not read", { merge: undefined }, "merge: not read"],
    ["markers not read", { markers: undefined }, "not read"],
  ])("not run again: %s", (_n, over: Pr, reason: string) => {
    const d = victim(over);
    expect(d.rerun).toBe(false);
    expect(d.reasons.join("; ")).toContain(reason);
  });
});

// 1-2 Dec 2026: a security advisory turned Preflight's audit red on every PR
// while main's push CI stayed green, so main never had a red→green window.
// The fix #1503 merged at 13:42:11Z; the 13:42Z sweep logged "no red→green
// transition to answer" and #1500-#1502 stayed red until a person merged
// main into each by hand. A main-red fix now opens a window of its own.
const T1503 = "2026-12-02T13:42:11Z";
const NOW_1503 = Date.parse("2026-12-02T13:42:27Z"); // the sweep that missed them
const closedPr = (
  number: number,
  title: string,
  ref: string,
  merged_at: string | null,
  over: Pr = {}
) => ({
  number,
  title,
  head: { ref },
  base: { ref: "main" },
  merged_at,
  ...over,
});
const FIX_1503 = closedPr(
  1503,
  "fix: main red: patch ws (security-audit)",
  "fix/main-red-ws-audit",
  T1503
);
// Main's push CI as it was: green, the fix's own run still going, no red.
const MAIN_1503 = [
  mainRun(46894321577, "success", "2026-12-02T13:42:13Z", {
    status: "in_progress",
    conclusion: null,
  }),
  mainRun(46720010332, "success", "2026-12-01T18:53:34Z"),
  mainRun(46566725185, "success", "2026-12-01T03:11:50Z"),
];

describe("merge-bot: a main-red fix opens a victim window, whatever the cause", () => {
  it("main never red: mainRedWindow has none, the fix's window ends at its merge", () => {
    expect(mainRedWindow(MAIN_1503, { now: NOW_1503 })).toBeNull();
    expect(
      mainRedFixWindow(
        [closedPr(1499, "feat: x", "feat/x", "2026-12-02T12:00:00Z"), FIX_1503],
        MAIN_1503,
        { now: NOW_1503 }
      )
    ).toEqual({
      fix: {
        number: 1503,
        title: "fix: main red: patch ws (security-audit)",
        mergedAt: T1503,
      },
      start: null,
      end: T1503,
      key: "main-red-fix-1503",
    });
  });
  it("the newest fix of the last 24 h answers; each fix has its own key", () => {
    const w = mainRedFixWindow(
      [
        FIX_1503,
        closedPr(
          1510,
          "fix(ci): main red on the audit",
          "ci/audit",
          "2026-12-02T15:00:00Z"
        ),
      ],
      MAIN_1503,
      { now: Date.parse("2026-12-02T16:00:00Z") }
    );
    expect(w?.key).toBe("main-red-fix-1510");
  });
  it("the culprit finder's revert branch is a fix", () => {
    expect(
      mainRedFixWindow(
        [
          closedPr(
            1504,
            'Revert "feat: y"',
            "fix/main-red-revert-1490-c8069fc0",
            T1503
          ),
        ],
        MAIN_1503,
        { now: NOW_1503 }
      )?.key
    ).toBe("main-red-fix-1504");
  });
  it.each([
    ["no fix merged", [closedPr(1499, "feat: x", "feat/x", T1503)], MAIN_1503],
    ["a fix closed unmerged", [{ ...FIX_1503, merged_at: null }], MAIN_1503],
    [
      "a fix into another base",
      [{ ...FIX_1503, base: { ref: "release/1" } }],
      MAIN_1503,
    ],
    [
      "the fix merged over 24 h ago",
      [{ ...FIX_1503, merged_at: "2026-12-01T13:00:00Z" }],
      MAIN_1503,
    ],
    [
      "main red (a fresh run would test a red main)",
      [FIX_1503],
      [mainRun(9, "failure", "2026-12-02T13:00:00Z"), ...MAIN_1503.slice(1)],
    ],
    ["main's state unknown (no finished run)", [FIX_1503], []],
    ["the merged PRs unread", null, MAIN_1503],
  ])("no fix window: %s", (_n, pulls: any, runs: any) => {
    expect(mainRedFixWindow(pulls, runs, { now: NOW_1503 })).toBeNull();
  });

  const FIX_WINDOW = mainRedFixWindow([FIX_1503], MAIN_1503, {
    now: NOW_1503,
  });
  const fixVictim = (over: Pr = {}) =>
    victim({
      window: FIX_WINDOW,
      latestRun: prRun({ created_at: "2026-12-02T11:24:53Z" }),
      ...over,
    });
  it("a PR whose latest run failed BEFORE the merge is a victim, however old its red (no lower bound)", () => {
    expect(fixVictim()).toMatchObject({ rerun: true, how: "update-branch" });
    expect(
      fixVictim({ latestRun: prRun({ created_at: "2026-11-20T09:00:00Z" }) })
        .rerun
    ).toBe(true);
  });
  it.each([
    [
      "its run was created after the merge (its own red, on the fixed main)",
      { latestRun: prRun({ created_at: "2026-12-02T13:42:20Z" }) },
      "not created before main-red fix #1503 merged",
    ],
    [
      "its run passed",
      {
        latestRun: prRun({
          created_at: "2026-12-02T11:24:53Z",
          conclusion: "success",
        }),
      },
      "ended success",
    ],
    [
      "ALREADY run again for this fix (once only)",
      {
        markers: [{ name: RERUN_CHECK_NAME, external_id: "main-red-fix-1503" }],
      },
      "already run again for main-red-fix-1503",
    ],
  ])("not run again: %s", (_n, over: Pr, reason: string) => {
    const d = fixVictim(over);
    expect(d.rerun).toBe(false);
    expect(d.reasons.join("; ")).toContain(reason);
  });
});

// ── dependents ride with their dependency ───────────────────────────────────

const BACKEND = "Synap-core/backend";
const sha = (ch: string) => ch.repeat(40);
const waitingOn = (n: number, repo = BACKEND, kind = "pr") => ({
  dep: { kind, repo, number: n, label: `backend#${n}` },
  status: "waiting",
  testRef: null,
  detail: "open, into main",
});
const landedOn = (n: number) => ({ ...waitingOn(n), status: "landed" });

describe("merge-bot: a dependent rides with its queued dependency", () => {
  const queued = new Map([[20, sha("2")]]);
  it("an open backend dependency IN the queue: rides behind it", () => {
    expect(dependsState([waitingOn(20)], { repo: BACKEND, queued })).toEqual({
      state: "rides",
      behind: [20],
    });
    expect(
      dependsState([waitingOn(20), landedOn(9)], { repo: BACKEND, queued })
        .state
    ).toBe("rides");
  });
  it.each([
    ["the dependency is NOT queued", [waitingOn(21)]],
    [
      "a dependency in ANOTHER repo never rides",
      [waitingOn(20, "Synap-core/app-bases")],
    ],
    ["a commit dependency never rides", [waitingOn(20, BACKEND, "ref")]],
    ["one queued, one not", [waitingOn(20), waitingOn(21)]],
  ])("waits: %s", (_n, results) => {
    expect(dependsState(results, { repo: BACKEND, queued }).state).toBe(
      "waiting"
    );
  });
  it("a blocked line is still blocked", () => {
    expect(
      dependsState([waitingOn(20), { ...waitingOn(9), status: "blocked" }], {
        repo: BACKEND,
        queued,
      }).state
    ).toBe("blocked");
  });
  it("no dependency, or all landed: landed", () => {
    expect(dependsState([], { repo: BACKEND, queued })).toEqual({
      state: "landed",
      behind: [],
    });
    expect(dependsState([landedOn(9)], { repo: BACKEND, queued }).state).toBe(
      "landed"
    );
  });
  const rides = { state: "rides", behind: [20] };
  it("riding ON: enqueued, and never jumps ahead of its dependency", () => {
    expect(decide(pr(), { depends: rides, riding: true })).toMatchObject({
      enqueue: true,
      jump: false,
      rides: [20],
    });
    expect(
      decide(pr(labelled("security")), { depends: rides, riding: true })
    ).toMatchObject({ enqueue: true, jump: false, jumpReason: null });
  });
  it("riding OFF: not enqueued, and the log says why", () => {
    const d = decide(pr(), { depends: rides, riding: false });
    expect(d.enqueue).toBe(false);
    expect(d.reasons.join("; ")).toMatch(/riding is off/);
  });
  it("a dependency NOT queued is not enqueued, riding or not", () => {
    for (const riding of [true, false])
      expect(
        decide(pr(), { depends: { state: "waiting", behind: [] }, riding })
          .enqueue
      ).toBe(false);
  });
  it("reads main's required checks from its live rules; a failed read is null", () => {
    const gh = (rules: unknown, fail = false) => ({
      rest: () => {
        if (fail) throw new Error("HTTP 404");
        return rules;
      },
    });
    const rules = [
      { type: "pull_request", parameters: {} },
      {
        type: "required_status_checks",
        parameters: {
          required_status_checks: [
            { context: "Release gate" },
            { context: "Dependencies merged" },
          ],
        },
      },
    ];
    expect(liveRequiredChecks(gh(rules), BACKEND, "t")).toEqual([
      "Release gate",
      "Dependencies merged",
    ]);
    expect(liveRequiredChecks(gh(null, true), BACKEND, "t")).toBeNull();
    expect(
      liveRequiredChecks(gh({ message: "Not Found" }), BACKEND, "t")
    ).toBeNull();
  });
});

// ── the script end to end, through a fake `gh` ──────────────────────────────

const FAKE_GH = `#!/usr/bin/env node
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(process.env.FAKE_GH_DATA, "utf8"));
const args = process.argv.slice(2);
let input = "";
if (args.includes("--input")) input = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args, token: process.env.GH_TOKEN, input }) + "\\n");
const say = (x) => { process.stdout.write(JSON.stringify(x)); process.exit(0); };
const die = (m) => { process.stderr.write(m); process.exit(1); };
if (args[1] === "graphql") {
  const q = (args.find((a) => a.startsWith("query=")) || "").slice(6);
  const jump = args.includes("jump=true");
  if (q.includes("pullRequests(")) say({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: data.prs } } } });
  if (q.includes("enqueuePullRequest")) {
    if (data.alreadyQueued) die("GraphQL: Pull request is already in the merge queue (enqueuePullRequest)");
    const refusal = (data.refuseEnqueue || {})[(args.find((a) => a.startsWith("id=")) || "").slice(3)];
    if (refusal) die(refusal);
    if (jump && data.refuseJump) die("GraphQL: jump not allowed");
    say({ data: { enqueuePullRequest: { mergeQueueEntry: { position: 1, state: "QUEUED" } } } });
  }
  if (q.includes("dequeuePullRequest")) {
    if (data.refuseDequeue) die("GraphQL: Resource not accessible by integration (dequeuePullRequest)");
    say({ data: { dequeuePullRequest: { mergeQueueEntry: { state: "QUEUED" } } } });
  }
  if (q.includes("convertPullRequestToDraft") && data.refuseDraft) die("GraphQL: Resource not accessible by integration (convertPullRequestToDraft)");
  if (q.includes("convertPullRequestToDraft")) say({ data: { convertPullRequestToDraft: { pullRequest: { isDraft: true } } } });
  if (q.includes("markPullRequestReadyForReview")) say({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
  die("fake gh: unknown query");
}
const method = args[2], path = args[3];
let perm;
if ((perm = /collaborators\\/([^/]+)\\/permission$/.exec(path))) say({ permission: (data.permissions || {})[perm[1]] || "read" });
if (method === "POST" && path.endsWith("/check-runs")) say({ id: 1 });
if (method === "POST" && /issues\\/\\d+\\/comments$/.test(path)) { if (data.refuseComment) die("gh: HTTP 502"); say({ id: 1 }); }
let th;
if ((th = /^repos\\/[^/]+\\/[^/]+\\/issues\\/(\\d+)\\/comments\\?per_page=100&page=(\\d+)$/.exec(path))) {
  if ((data.unreadableThread || []).includes(Number(th[1]))) die("gh: HTTP 502");
  say(th[2] === "1" ? ((data.thread || {})[th[1]] || []) : []);
}
if (path.startsWith("search/issues")) say({ items: data.search || [] });
let m;
// The merge queue's runs, their jobs, and each failed job's annotations and log.
if (path.includes("event=merge_group")) { if (!data.queueRuns) die("gh: HTTP 502"); say({ workflow_runs: data.queueRuns }); }
if ((m = /actions\\/runs\\/(\\d+)\\/jobs/.exec(path))) say({ jobs: (data.jobs || {})[m[1]] || [] });
if ((m = /check-runs\\/(\\d+)\\/annotations/.exec(path))) say((data.annotations || {})[m[1]] || []);
if (method === "PUT" && (m = /pulls\\/(\\d+)\\/update-branch$/.exec(path))) {
  if ((data.refuseUpdate || []).includes(Number(m[1]))) die("gh: refusing to allow a GitHub App to create or update workflow \`.github/workflows/ci.yml\` without \`workflows\` permission (HTTP 403)");
  say({ message: "Updating pull request branch." });
}
if ((m = /compare\\/([0-9a-f]+)\\.\\.\\.([0-9a-f]+)\\?per_page=1$/.exec(path))) {
  if (m[1] !== data.mainSha) die("fake gh: compare against " + m[1] + ", not main's tip");
  const b = (data.behind || {})[m[2]];
  say({ behind_by: b === undefined ? 2 : b });
}
if ((m = /commits\\/([0-9a-f]+)\\/check-runs\\?check_name=/.exec(path))) say({ check_runs: (data.markers || {})[m[1]] || [] });
if ((m = /commits\\/([0-9a-f]+)\\/check-runs/.exec(path))) say({ check_runs: (data.checks || {})[m[1]] || [] });
// The bot's own runs: by default a sweep has just finished.
if (path.includes("workflows/merge-bot.yml/runs?status=success")) { if (data.botRuns === null) die("gh: HTTP 502"); say({ workflow_runs: data.botRuns || [{ event: "workflow_dispatch", conclusion: "success", updated_at: "2999-01-01T00:00:00Z" }] }); }
if (path.includes("runs?branch=main&event=push")) { if (data.mainRuns === null) die("gh: HTTP 502"); say({ workflow_runs: data.mainRuns || [] }); }
if ((m = /runs\\?event=pull_request&head_sha=([0-9a-f]+)/.exec(path))) say({ workflow_runs: (data.prRuns || {})[m[1]] || [] });
if (path.includes("pulls?state=closed&base=main")) { if (data.merged === null) die("gh: HTTP 502"); say(data.merged || []); }
if (path.includes("actions/artifacts?name=waits-for-merge-queue")) say({ artifacts: data.held || [] });
if (method === "POST" && /actions\\/runs\\/\\d+\\/rerun$/.test(path)) say({});
if ((m = /actions\\/runs\\/(\\d+)$/.exec(path))) say((data.runs || {})[m[1]] || {});
if (path.endsWith("git/ref/heads/main")) say({ object: { sha: data.mainSha } });
if (path.includes("rules/branches/main")) { if (data.rules === undefined) die("gh: Not Found (HTTP 404)"); say(data.rules); }
if ((m = /pulls\\/(\\d+)\\/files\\?per_page=100&page=(\\d+)/.exec(path))) {
  if ((data.unreadableFiles || []).includes(Number(m[1]))) die("gh: HTTP 502");
  say(m[2] === "1" ? ((data.files || {})[m[1]] || [{ filename: "packages/api/src/x.ts" }]) : []);
}
if ((m = /pulls\\/(\\d+)\\/commits\\?per_page=100$/.exec(path))) {
  if ((data.unreadableCommits || []).includes(Number(m[1]))) die("gh: HTTP 502");
  say((data.commits || {})[m[1]] || []);
}
if ((m = /pulls\\/(\\d+)$/.exec(path))) say((data.pulls || {})[m[1]] || {});
if ((m = /commits\\/([0-9a-f]+)$/.exec(path))) say({ parents: [{ sha: (data.mergeBase || {})[m[1]] }] });
die("fake gh: unknown path " + path);
`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const required = (...ctx: string[]) => [
  {
    type: "required_status_checks",
    parameters: { required_status_checks: ctx.map((context) => ({ context })) },
  },
];
const GREEN_MAIN = [mainRun(1, "success", "2026-10-29T08:00:00Z")];
const RED_MAIN = [
  mainRun(2, "failure", "2026-10-29T09:00:00Z"),
  mainRun(1, "success", "2026-10-29T08:00:00Z"),
];

type Call = { args: string[]; token: string; input: string };
async function bot(data: Pr, env: Pr = {}) {
  const dir = mkdtempSync(join(tmpdir(), "merge-bot-"));
  dirs.push(dir);
  const fake = join(dir, "gh");
  writeFileSync(fake, FAKE_GH);
  chmodSync(fake, 0o755);
  writeFileSync(
    join(dir, "data.json"),
    JSON.stringify({
      rules: required(...REQUIRED_CHECKS),
      mainRuns: GREEN_MAIN,
      ...data,
    })
  );
  const logFile = join(dir, "calls.jsonl");
  writeFileSync(logFile, "");
  let eventPath;
  if (env.payload) {
    eventPath = join(dir, "event.json");
    writeFileSync(eventPath, JSON.stringify(env.payload));
  }
  const fullEnv = {
    GITHUB_REPOSITORY: BACKEND,
    GITHUB_EVENT_NAME: "schedule",
    GH_TOKEN: "read-token",
    MERGE_BOT_TOKEN: "bot-token",
    ...(eventPath ? { GITHUB_EVENT_PATH: eventPath } : {}),
    ...env.vars,
  };
  const lines: string[] = [];
  const r = await runBot({
    env: fullEnv,
    argv: [],
    log: (l: string) => lines.push(l),
    gh: ghTransport({
      ghBin: fake,
      env: {
        ...process.env,
        FAKE_GH_DATA: join(dir, "data.json"),
        FAKE_GH_LOG: logFile,
      },
    }),
    // The resolver's results, as layout.mjs evaluateAll returns them.
    dependsOf: async (p: Pr) => (data.depends ?? {})[p.number] ?? [],
    companionsOf: async (p: Pr) => (data.companions ?? {})[p.number] ?? [],
    now: env.now ?? NOW,
  });
  const calls: Call[] = readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  return { r, calls, out: lines.join("\n") };
}
const isWrite = (c: Call) =>
  (c.args[1] === "graphql" &&
    /mutation/.test(c.args.find((a) => a.startsWith("query=")) ?? "")) ||
  (c.args[1] === "-X" && c.args[2] !== "GET");
const mutations = (calls: Call[], name: string) =>
  calls.filter(
    (c) =>
      c.args[1] === "graphql" &&
      (c.args.find((a) => a.startsWith("query=")) ?? "").includes(name)
  );
const varOf = (c: Call, k: string) =>
  c.args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1);
const greenOn = (h: string) =>
  greenRuns().map((c: Pr) => ({ ...c, head_sha: h }));

const queueData = () => ({
  prs: [
    pr({ number: 1, id: "PR_1", headRefOid: sha("1") }),
    pr({ number: 2, id: "PR_2", headRefOid: sha("2") }), // red
    pr({ number: 3, id: "PR_3", headRefOid: sha("3"), isDraft: true }),
    pr({
      number: 4,
      id: "PR_4",
      headRefOid: sha("4"),
      ...labelled("security"),
    }),
    pr({ number: 5, id: "PR_5", headRefOid: sha("5") }), // Depends-On open
    pr({ number: 6, id: "PR_6", headRefOid: sha("6") }), // edits ci.yml
  ],
  checks: {
    [sha("1")]: greenOn(sha("1")),
    [sha("2")]: greenOn(sha("2")).map((c: Pr) =>
      c.name === "Full suite" ? { ...c, conclusion: "failure" } : c
    ),
    [sha("3")]: greenOn(sha("3")),
    [sha("4")]: greenOn(sha("4")),
    [sha("5")]: greenOn(sha("5")),
    [sha("6")]: greenOn(sha("6")),
  },
  depends: { 5: [waitingOn(9)] },
  files: {
    6: [
      { filename: "packages/api/src/a.ts" },
      { filename: ".github/workflows/ci.yml" },
    ],
  },
});

describe(
  "merge-bot: the script, end to end, through `gh api`",
  { timeout: 30_000 },
  () => {
    it("holds a head the queue failed twice, enqueues one it failed once (the sweep reads the timeline)", async () => {
      const red = (at: string) => ({ createdAt: at, reason: "failed_checks" });
      const { r, out } = await bot({
        prs: [
          pr({
            number: 7,
            id: "PR_7",
            headRefOid: sha("7"),
            timelineItems: {
              nodes: [red("2026-10-29T10:30:00Z"), red("2026-10-29T10:50:00Z")],
            },
          }),
          pr({
            number: 8,
            id: "PR_8",
            headRefOid: sha("8"),
            timelineItems: { nodes: [red("2026-10-29T10:30:00Z")] },
          }),
        ],
        checks: {
          [sha("7")]: greenOn(sha("7")),
          [sha("8")]: greenOn(sha("8")),
        },
      });
      expect(r).toMatchObject({ code: 0, enqueued: [8] });
      expect(out).toMatch(/#7 not enqueued: .*failed it 2 times at this head/);
    });
    it("enqueues the green eligible PRs with the APP's token and expectedHeadOid, the security fix first and jumping", async () => {
      const { r, calls, out } = await bot(queueData());
      expect(r).toMatchObject({ code: 0, enqueued: [4, 1] });
      expect(
        mutations(calls, "enqueuePullRequest").map((c) => [
          varOf(c, "id"),
          varOf(c, "oid"),
          varOf(c, "jump"),
          c.token,
        ])
      ).toEqual([
        ["PR_4", sha("4"), "true", "bot-token"],
        ["PR_1", sha("1"), "false", "bot-token"],
      ]);
      for (const c of calls.filter((c) => !isWrite(c)))
        expect(c.token).toBe("read-token");
      expect(out).toMatch(
        /#2 not enqueued: required checks: Full suite: failure/
      );
      expect(out).toMatch(/#3 not enqueued: draft/);
      expect(out).toMatch(/#5 not enqueued: Depends-On: waiting/);
      expect(out).toContain(
        `#6 not enqueued: ${INFRA_REASON} (.github/workflows/ci.yml): the time its checks went green is unknown`
      );
    });

    it("a PR's files that cannot be read: not enqueued", async () => {
      const d = queueData();
      const { r, out } = await bot({
        ...d,
        prs: [d.prs[0]],
        unreadableFiles: [1],
      });
      expect(r.enqueued).toEqual([]);
      expect(out).toMatch(/#1 not enqueued: its files could not be read/);
    });

    it("a CI-path PR green since 09:00Z is enqueued at 12:00Z; one held by /hold, or green at 11:00Z, is not", async () => {
      const ci = [{ filename: ".github/workflows/ci.yml" }];
      const greenAt = (h: string, at: string) =>
        greenOn(h).map((c: Pr) => ({ ...c, completed_at: at }));
      const hold = {
        comments: {
          nodes: [
            {
              body: "/hold",
              createdAt: "2026-10-29T09:30:00Z",
              authorAssociation: "OWNER",
              author: { login: "Antoinesrvt" },
            },
          ],
        },
      };
      const { r, out } = await bot({
        prs: [
          pr({ number: 1, id: "PR_1", headRefOid: sha("1") }),
          pr({ number: 2, id: "PR_2", headRefOid: sha("2"), ...hold }),
          pr({ number: 3, id: "PR_3", headRefOid: sha("3") }),
        ],
        checks: {
          [sha("1")]: greenAt(sha("1"), "2026-10-29T09:00:00Z"),
          [sha("2")]: greenAt(sha("2"), "2026-10-29T09:00:00Z"),
          [sha("3")]: greenAt(sha("3"), "2026-10-29T11:00:00Z"),
        },
        files: { 1: ci, 2: ci, 3: ci },
      });
      expect(r.enqueued).toEqual([1]);
      expect(out).toMatch(/#2 not enqueued: on hold: \/hold by Antoinesrvt/);
      expect(out).toMatch(/#3 not enqueued: .*enqueued from 13:00Z/);
    });

    it("Dependabot's green PR is enqueued; one a person pushed to is not (the commits are read)", async () => {
      const dep = (n: number) =>
        pr({
          number: n,
          id: `PR_${n}`,
          headRefOid: sha(String(n)),
          author: { login: "dependabot" },
          headRefName: `dependabot/github_actions/x-${n}`,
          body: "Bumps x.",
        });
      const { r, calls, out } = await bot({
        prs: [dep(1), dep(2)],
        checks: {
          [sha("1")]: greenOn(sha("1")),
          [sha("2")]: greenOn(sha("2")),
        },
        files: {
          1: [{ filename: ".github/workflows/ci.yml" }],
          2: [{ filename: ".github/workflows/ci.yml" }],
        },
        commits: {
          1: [depCommit()],
          2: [depCommit(), depCommit({ author: { login: "someone" } })],
        },
      });
      expect(r.enqueued).toEqual([1]);
      expect(out).toMatch(
        /#2 not enqueued: a commit not made and signed by Dependabot/
      );
      expect(
        calls.filter((c) => (c.args[3] ?? "").includes("/commits?per_page=100"))
          .length
      ).toBe(2);
    });

    it("main RED: only the jumpers enter (a main-red fix and the security fix), an ordinary green PR waits", async () => {
      const d = queueData();
      const fix = pr({
        number: 7,
        id: "PR_7",
        headRefOid: sha("7"),
        headRefName: "fix/main-red-x",
      });
      const { r, calls, out } = await bot({
        ...d,
        prs: [d.prs[0], d.prs[3], fix],
        checks: { ...d.checks, [sha("7")]: greenOn(sha("7")) },
        mainRuns: RED_MAIN,
      });
      expect(r.enqueued.sort()).toEqual([4, 7]);
      expect(
        mutations(calls, "enqueuePullRequest").every(
          (c) => varOf(c, "jump") === "true"
        )
      ).toBe(true);
      expect(out).toMatch(/#1 not enqueued: main is red/);
    });

    it("main red, the founder's override: every eligible PR enters", async () => {
      const d = queueData();
      const { r } = await bot(
        { ...d, prs: [d.prs[0]], mainRuns: RED_MAIN },
        { vars: { MERGE_BOT_ENQUEUE_WHILE_RED: "true" } }
      );
      expect(r.enqueued).toEqual([1]);
    });

    it("main's runs unreadable: only a security fix enters", async () => {
      const d = queueData();
      const { r, out } = await bot({
        ...d,
        prs: [d.prs[0], d.prs[3]],
        mainRuns: null,
      });
      expect(r.enqueued).toEqual([4]);
      expect(out).toMatch(/main's state is unknown/);
    });

    it("FAIL-SAFE: without the app's token it judges, logs, writes NOTHING and stays green", async () => {
      const { r, calls, out } = await bot(queueData(), {
        vars: { MERGE_BOT_TOKEN: "" },
      });
      expect(r.code).toBe(0);
      expect(r.enqueued).toEqual([]);
      expect(calls.filter(isWrite)).toEqual([]);
      expect(calls.length).toBeGreaterThan(3);
      expect(out).toMatch(/app token is absent/);
      expect(out).toMatch(/#1 WOULD enqueue/);
    });

    it("a dry run with the token writes nothing either", async () => {
      const { calls, out } = await bot(queueData(), {
        vars: { MERGE_BOT_DRY_RUN: "true" },
      });
      expect(calls.filter(isWrite)).toEqual([]);
      expect(out).toMatch(/#4 WOULD enqueue with jump \(security fix\)/);
    });

    it("a refused jump is retried without it", async () => {
      const d = queueData();
      const { r, calls, out } = await bot({
        ...d,
        prs: [d.prs[3]],
        refuseJump: true,
      });
      expect(r.enqueued).toEqual([4]);
      expect(
        mutations(calls, "enqueuePullRequest").map((c) => varOf(c, "jump"))
      ).toEqual(["true", "false"]);
      expect(out).toMatch(/could not jump the queue/);
    });

    it("'already queued' (a concurrent pass got there first) is success, not a red run", async () => {
      expect(
        ALREADY_QUEUED.test("Pull request is already in the merge queue")
      ).toBe(true);
      const d = queueData();
      const { r, out } = await bot({
        ...d,
        prs: [d.prs[0]],
        alreadyQueued: true,
      });
      expect(r).toMatchObject({ code: 0, enqueued: [1], failures: 0 });
      expect(out).toMatch(/#1 was already queued/);
    });

    // GitHub's words, verbatim from the red push passes of 11-14 Dec (#1824,
    // #1848, #1882): the listing, read right after main moved, said UNKNOWN.
    const CONFLICT =
      "gh: Pull request has merge conflicts and Pull request not in mergeable state";
    it("an enqueue GitHub refuses as not mergeable is a skip: the pass stays green and the next PR is still enqueued", async () => {
      const d = queueData();
      const { r, calls, out } = await bot({
        ...d,
        prs: [d.prs[0], d.prs[3]],
        refuseEnqueue: { PR_4: CONFLICT },
      });
      expect(r).toMatchObject({
        code: 0,
        enqueued: [1],
        unmergeable: [4],
        failures: 0,
      });
      // The jumper is not tried again without the jump: it would be refused alike.
      expect(
        mutations(calls, "enqueuePullRequest").map((c) => [
          varOf(c, "id"),
          varOf(c, "jump"),
        ])
      ).toEqual([
        ["PR_4", "true"],
        ["PR_1", "false"],
      ]);
      expect(out).toMatch(
        /#4 not enqueued: GitHub refused it as not mergeable \(.*merge conflicts/
      );
      expect(out).not.toMatch(/could not be enqueued/);
      expect(out).toMatch(
        /1 refused as not mergeable \(#4\), 0 write\(s\) failed/
      );
    });
    it("any other refused enqueue is still a failed write and turns the pass red", async () => {
      const d = queueData();
      const { r, out } = await bot({
        ...d,
        prs: [d.prs[0]],
        refuseEnqueue: {
          PR_1: 'gh: Pull request Required status check "Release gate" is expected.',
        },
      });
      expect(r).toMatchObject({
        code: 1,
        enqueued: [],
        unmergeable: [],
        failures: 1,
      });
      expect(out).toMatch(/#1 could not be enqueued: .*is expected/);
    });
    it("NOT_MERGEABLE reads GitHub's conflict refusal, never another error", () => {
      expect(NOT_MERGEABLE.test(CONFLICT)).toBe(true);
      expect(NOT_MERGEABLE.test("Pull request not in mergeable state")).toBe(
        true
      );
      for (const other of [
        'Pull request Required status check "Full suite" is expected.',
        "Pull request is already in the merge queue",
        "Resource not accessible by integration",
        "gh: HTTP 502",
        "Bad credentials (HTTP 401)",
      ])
        expect(NOT_MERGEABLE.test(other), other).toBe(false);
    });

    it("a PR's CI run judges THAT PR only, and toggles no victim", async () => {
      const { r, calls } = await bot(queueData(), {
        vars: { GITHUB_EVENT_NAME: "workflow_run" },
        payload: {
          workflow_run: { id: 9, event: "pull_request", head_sha: sha("1") },
        },
      });
      expect(r.enqueued).toEqual([1]);
      expect(mutations(calls, "convertPullRequestToDraft")).toEqual([]);
    });

    const ownRun = {
      vars: { GITHUB_EVENT_NAME: "workflow_run" },
      payload: {
        workflow_run: { id: 9, event: "pull_request", head_sha: sha("1") },
      },
    };
    const minAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();
    it("a PR's CI run judges EVERY PR when no sweep finished in the last 15 min, and closes or updates no stale one", async () => {
      const alone = await bot(queueData(), ownRun);
      const sweep = await bot(queueData());
      for (const botRuns of [
        [],
        // The 30 Dec day: the sweeps cancelled, the PRs' own passes fine.
        [
          {
            event: "workflow_dispatch",
            conclusion: "cancelled",
            updated_at: minAgo(2),
          },
          { event: "push", conclusion: "cancelled", updated_at: minAgo(4) },
          {
            event: "workflow_run",
            conclusion: "success",
            updated_at: minAgo(1),
          },
          {
            event: "workflow_dispatch",
            conclusion: "success",
            updated_at: minAgo(16),
          },
        ],
        // Its own runs unreadable: every PR, never none.
        null,
      ]) {
        const due = await bot({ ...queueData(), botRuns }, ownRun);
        expect(due.out).toMatch(/sweep \(none finished in the last 15 min\)/);
        expect([...due.r.enqueued].sort()).toEqual(
          [...sweep.r.enqueued].sort()
        );
        expect(due.r.swept).toBeUndefined();
      }
      expect(sweep.r.enqueued.length).toBeGreaterThan(alone.r.enqueued.length);
      expect(alone.r.enqueued).toEqual([1]);
    });

    it.each(["schedule", "workflow_dispatch", "push"])(
      "a %s pass that finished 14 min ago is recent enough: the PR's run judges that PR only",
      async (event) => {
        const botRuns = [
          { event, conclusion: "success", updated_at: minAgo(14) },
        ];
        const { r, out } = await bot({ ...queueData(), botRuns }, ownRun);
        expect(out).toMatch(/CI run 9 of/);
        expect(r.enqueued).toEqual([1]);
      }
    );

    const victimData = (over: Pr = {}) => ({
      prs: [
        pr({ number: 10, id: "PR_10", headRefOid: sha("a") }), // victim
        pr({ number: 11, id: "PR_11", headRefOid: sha("b") }), // already run again
        pr({ number: 12, id: "PR_12", headRefOid: sha("e") }), // its run passed
        pr({
          number: 13,
          id: "PR_13",
          headRefOid: sha("d"),
          isInMergeQueue: true,
        }), // queued
      ],
      mainRuns: [
        mainRun(3, "success", "2026-10-29T09:54:00Z"),
        mainRun(2, "failure", "2026-10-29T01:00:00Z"),
      ],
      prRuns: {
        [sha("a")]: [
          prRun({ id: 101, head_sha: sha("a") }),
          prRun({
            id: 100,
            head_sha: sha("a"),
            created_at: "2026-10-29T00:30:00Z",
          }),
        ],
        [sha("b")]: [prRun({ id: 102, head_sha: sha("b") })],
        [sha("e")]: [
          prRun({ id: 103, head_sha: sha("e"), conclusion: "success" }),
        ],
        [sha("d")]: [prRun({ id: 104, head_sha: sha("d") })],
      },
      markers: {
        [sha("b")]: [{ name: RERUN_CHECK_NAME, external_id: "main-green-3" }],
      },
      mainSha: MAIN_TIP,
      pulls: {
        10: { mergeable: true, merge_commit_sha: sha("f") },
        13: { mergeable: true, merge_commit_sha: sha("f") },
      },
      // GitHub's test merge of an idle PR, still on an OLD main (as #561's and
      // #564's were on 30 Oct): the bot must not wait for it to be rebuilt.
      mergeBase: { [sha("f")]: sha("9") },
      behind: { [sha("a")]: 3 },
      checks: {},
      ...over,
    });
    const updates = (calls: Call[]) =>
      calls.filter(
        (c) => c.args[2] === "PUT" && c.args[3].endsWith("/update-branch")
      );
    const toggles = (calls: Call[]) => [
      ...mutations(calls, "convertPullRequestToDraft"),
      ...mutations(calls, "markPullRequestReadyForReview"),
    ];

    it("main back to green: a victim BEHIND main gets main merged in (update-branch at its judged head, app token) and the marker; no toggle; a queued PR is never touched", async () => {
      const { r, calls, out } = await bot(victimData());
      expect(r).toMatchObject({ code: 0, rerun: [10], failures: 0 });
      const u = updates(calls);
      expect(u.map((c) => [c.args[3], c.token, JSON.parse(c.input)])).toEqual([
        [
          `repos/${BACKEND}/pulls/10/update-branch`,
          "bot-token",
          { expected_head_sha: sha("a") },
        ],
      ]);
      expect(toggles(calls)).toEqual([]);
      expect(out).toMatch(/#10 CI started again \(main brought in/);
      const marker = calls.filter((c) => c.args[2] === "POST");
      expect(marker).toHaveLength(1);
      expect(JSON.parse(marker[0].input)).toMatchObject({
        name: RERUN_CHECK_NAME,
        head_sha: sha("a"),
        external_id: "main-green-3",
        conclusion: "neutral",
      });
      expect(out).toMatch(
        /#11 not run again: already run again for main-green-3/
      );
      expect(calls.some((c) => (c.args[3] ?? "").includes("rerun"))).toBe(
        false
      );
    });

    it("a victim whose branch already holds main's tip is toggled draft → ready (app token), never updated", async () => {
      const { r, calls } = await bot(victimData({ behind: { [sha("a")]: 0 } }));
      expect(r).toMatchObject({ code: 0, rerun: [10] });
      expect(updates(calls)).toEqual([]);
      expect(toggles(calls).map((c) => [varOf(c, "id"), c.token])).toEqual([
        ["PR_10", "bot-token"],
        ["PR_10", "bot-token"],
      ]);
    });

    it("an update GitHub refuses: no toggle, said ONCE on the marker with the command to run, and the run goes red", async () => {
      const { r, calls, out } = await bot(victimData({ refuseUpdate: [10] }));
      expect(r).toMatchObject({ code: 1, rerun: [], failures: 1 });
      expect(updates(calls)).toHaveLength(1);
      expect(toggles(calls)).toEqual([]);
      expect(out).toMatch(/#10 main could not be brought in .*workflows/);
      const marker = calls.filter((c) => c.args[2] === "POST");
      expect(marker).toHaveLength(1);
      const body = JSON.parse(marker[0].input);
      expect(body).toMatchObject({
        head_sha: sha("a"),
        external_id: "main-green-3",
      });
      expect(body.output.summary).toContain("gh pr update-branch 10");
    });

    it("a dry run brings nothing in and toggles nothing", async () => {
      const { r, calls, out } = await bot(victimData(), {
        vars: { MERGE_BOT_DRY_RUN: "true" },
      });
      expect(r.rerun).toEqual([]);
      expect(calls.filter(isWrite)).toEqual([]);
      expect(out).toMatch(/#10 WOULD run CI again, main brought in/);
    });

    it("the second sweep after it (marker posted) runs nothing again", async () => {
      const d = victimData();
      const { r } = await bot({
        ...d,
        markers: {
          ...d.markers,
          [sha("a")]: [{ name: RERUN_CHECK_NAME, external_id: "main-green-3" }],
        },
      });
      expect(r.rerun).toEqual([]);
    });

    it(`at most ${MAX_TOGGLES_PER_SWEEP} victims per sweep; the rest wait for the next`, async () => {
      const many = Array.from(
        { length: MAX_TOGGLES_PER_SWEEP + 2 },
        (_x, i) => {
          const h = (i + 1).toString(16).padStart(2, "0").repeat(20);
          return {
            pr: pr({ number: 30 + i, id: `PR_${30 + i}`, headRefOid: h }),
            h,
          };
        }
      );
      const { r, out } = await bot(
        victimData({
          prs: many.map((m) => m.pr),
          prRuns: Object.fromEntries(
            many.map((m) => [m.h, [prRun({ id: 200, head_sha: m.h })]])
          ),
          markers: {},
          pulls: Object.fromEntries(
            many.map((m) => [
              m.pr.number,
              { mergeable: true, merge_commit_sha: sha("f") },
            ])
          ),
        })
      );
      expect(r.rerun).toHaveLength(MAX_TOGGLES_PER_SWEEP);
      expect(out).toMatch(/wait for the next sweep/);
    });

    // The 2 Dec sweep replayed (run 46894321693, 13:42:27Z): main's push CI
    // never red, #1503 merged at 13:42:11Z, three PRs red BEFORE it.
    const dep = { author: { login: "dependabot" } };
    const replay1503 = (over: Pr = {}) => ({
      prs: [
        pr({
          number: 1495,
          id: "PR_1495",
          headRefOid: sha("5"),
          isDraft: true,
        }),
        pr({ number: 1497, id: "PR_1497", headRefOid: sha("7") }), // green
        pr({ number: 1500, id: "PR_1500", headRefOid: sha("1") }),
        pr({ number: 1501, id: "PR_1501", headRefOid: sha("2"), ...dep }),
        pr({ number: 1502, id: "PR_1502", headRefOid: sha("3"), ...dep }),
        pr({ number: 1505, id: "PR_1505", headRefOid: sha("8") }), // red AFTER the fix
      ],
      mainRuns: MAIN_1503,
      merged: [
        closedPr(1499, "feat: x", "feat/x", "2026-12-02T12:00:00Z"),
        FIX_1503,
      ],
      prRuns: {
        [sha("5")]: [prRun({ id: 46800000001, head_sha: sha("5") })],
        [sha("7")]: [
          prRun({
            id: 46800000002,
            head_sha: sha("7"),
            conclusion: "success",
            created_at: "2026-12-02T12:30:00Z",
          }),
        ],
        [sha("1")]: [
          prRun({
            id: 46890787174,
            head_sha: sha("1"),
            created_at: "2026-12-02T13:22:31Z",
          }),
        ],
        [sha("2")]: [
          prRun({
            id: 46870957603,
            head_sha: sha("2"),
            created_at: "2026-12-02T11:24:53Z",
          }),
        ],
        [sha("3")]: [
          prRun({
            id: 46870980683,
            head_sha: sha("3"),
            created_at: "2026-12-02T11:25:01Z",
          }),
        ],
        [sha("8")]: [
          prRun({
            id: 46894400000,
            head_sha: sha("8"),
            created_at: "2026-12-02T13:42:20Z",
          }),
        ],
      },
      markers: {},
      mainSha: MAIN_TIP,
      pulls: Object.fromEntries(
        [1495, 1497, 1500, 1501, 1502, 1505].map((n) => [
          n,
          { mergeable: true },
        ])
      ),
      checks: {},
      ...over,
    });
    const markersOf = (calls: Call[]) =>
      calls
        .filter(
          (c) => c.args[2] === "POST" && c.args[3].endsWith("/check-runs")
        )
        .map((c) => JSON.parse(c.input));

    it("2 Dec replayed: after main-red fix #1503 merges (main never red), exactly the PRs red BEFORE it are run again, once, keyed to the fix", async () => {
      const { r, calls, out } = await bot(replay1503(), { now: NOW_1503 });
      expect(r).toMatchObject({ code: 0, failures: 0 });
      expect([...r.rerun].sort()).toEqual([1500, 1501, 1502]);
      expect(
        updates(calls).map((c) => [c.args[3], JSON.parse(c.input)])
      ).toEqual([
        [
          `repos/${BACKEND}/pulls/1500/update-branch`,
          { expected_head_sha: sha("1") },
        ],
        [
          `repos/${BACKEND}/pulls/1501/update-branch`,
          { expected_head_sha: sha("2") },
        ],
        [
          `repos/${BACKEND}/pulls/1502/update-branch`,
          { expected_head_sha: sha("3") },
        ],
      ]);
      expect(
        markersOf(calls).map((m) => [m.head_sha, m.external_id, m.name])
      ).toEqual([
        [sha("1"), "main-red-fix-1503", RERUN_CHECK_NAME],
        [sha("2"), "main-red-fix-1503", RERUN_CHECK_NAME],
        [sha("3"), "main-red-fix-1503", RERUN_CHECK_NAME],
      ]);
      expect(markersOf(calls)[0].output.title).toBe(
        "CI run again after main-red fix #1503 merged"
      );
      expect(out).toContain(`main-red fix #1503 merged at ${T1503}`);
      expect(out).toMatch(
        /#1505 not run again: its run was not created before main-red fix #1503 merged/
      );
      expect(out).not.toMatch(/no red→green transition/);
    });

    it("2 Dec replayed, the next sweeps: a marker for the fix, or a new run after it, selects NONE again", async () => {
      const marked = await bot(
        replay1503({
          markers: Object.fromEntries(
            ["1", "2", "3"].map((h) => [
              sha(h),
              [{ name: RERUN_CHECK_NAME, external_id: "main-red-fix-1503" }],
            ])
          ),
        }),
        { now: NOW_1503 + 15 * 60_000 }
      );
      expect(marked.r.rerun).toEqual([]);
      expect(marked.calls.filter(isWrite)).toEqual([]);
      expect(marked.out).toMatch(
        /#1500 not run again: already run again for main-red-fix-1503/
      );
      // update-branch pushed new heads; their runs (13:54Z) failed on their own.
      const NEW_HEAD: Record<number, string> = {
        1500: "a",
        1501: "b",
        1502: "d",
      };
      const d = replay1503();
      const after = await bot(
        {
          ...d,
          prs: d.prs.map((p: Pr) =>
            [1500, 1501, 1502].includes(p.number)
              ? { ...p, headRefOid: sha(NEW_HEAD[p.number]) }
              : p
          ),
          prRuns: {
            ...d.prRuns,
            ...Object.fromEntries(
              Object.values(NEW_HEAD).map((h, i) => [
                sha(h),
                [
                  prRun({
                    id: 46896480000 + i,
                    head_sha: sha(h),
                    created_at: "2026-12-02T13:54:00Z",
                  }),
                ],
              ])
            ),
          },
        },
        { now: Date.parse("2026-12-02T14:10:00Z") }
      );
      expect(after.r.rerun).toEqual([]);
      expect(after.calls.filter(isWrite)).toEqual([]);
    });

    it("main red→green AND a fix merged: a victim of both windows is run again ONCE, and the other window's key does not run it again", async () => {
      const both = victimData({
        prs: [pr({ number: 10, id: "PR_10", headRefOid: sha("a") })],
        merged: [
          closedPr(
            20,
            "fix: main red: x",
            "fix/main-red-x",
            "2026-10-29T10:30:00Z"
          ),
        ],
      });
      const first = await bot(both);
      expect(first.r.rerun).toEqual([10]);
      expect(updates(first.calls)).toHaveLength(1);
      expect(markersOf(first.calls).map((m) => m.external_id)).toEqual([
        "main-green-3",
      ]);
      const second = await bot({
        ...both,
        markers: {
          [sha("a")]: [{ name: RERUN_CHECK_NAME, external_id: "main-green-3" }],
        },
      });
      expect(second.r.rerun).toEqual([]);
      expect(second.out).toMatch(
        /#10 not run again: .*already run again for main-green-3/
      );
    });

    it("2 Dec replayed, an update GitHub refuses: said once on the fix's marker with the command to run; a dry run writes nothing", async () => {
      const { r, calls } = await bot(replay1503({ refuseUpdate: [1501] }), {
        now: NOW_1503,
      });
      expect(r).toMatchObject({ code: 1, failures: 1 });
      expect([...r.rerun].sort()).toEqual([1500, 1502]);
      const refused = markersOf(calls).find((m) => m.head_sha === sha("2"));
      expect(refused).toMatchObject({ external_id: "main-red-fix-1503" });
      expect(refused.output.title).toBe(
        "Main-red fix #1503 merged: bring main in by hand"
      );
      expect(refused.output.summary).toContain(
        "Run 46870957603 failed before main-red fix #1503 merged"
      );
      expect(refused.output.summary).toContain("gh pr update-branch 1501");
      const dry = await bot(replay1503(), {
        now: NOW_1503,
        vars: { MERGE_BOT_DRY_RUN: "true" },
      });
      expect(dry.calls.filter(isWrite)).toEqual([]);
      expect(dry.out).toMatch(
        /#1500 WOULD run CI again, main brought in .*failed before main-red fix #1503 merged/
      );
    });

    it(`both windows share ONE cap of ${MAX_TOGGLES_PER_SWEEP}: main's victims first, then the fix's`, async () => {
      // 4 victims of main's red (runs at 04:00, in 01:00 → 10:54) and 3 red
      // only before main's red (20:00 the day before): the fix (merged 10:30)
      // takes them, within what is left of the cap.
      const many = Array.from({ length: 7 }, (_x, i) => {
        const h = (i + 1).toString(16).padStart(2, "0").repeat(20);
        return {
          pr: pr({ number: 30 + i, id: `PR_${30 + i}`, headRefOid: h }),
          h,
          created: i < 4 ? "2026-10-29T04:00:00Z" : "2026-10-28T20:00:00Z",
        };
      });
      const { r, calls, out } = await bot(
        victimData({
          prs: many.map((m) => m.pr),
          prRuns: Object.fromEntries(
            many.map((m) => [
              m.h,
              [prRun({ id: 200, head_sha: m.h, created_at: m.created })],
            ])
          ),
          markers: {},
          pulls: Object.fromEntries(
            many.map((m) => [m.pr.number, { mergeable: true }])
          ),
          merged: [
            closedPr(
              20,
              "fix: main red: x",
              "fix/main-red-x",
              "2026-10-29T10:30:00Z"
            ),
          ],
        })
      );
      expect(r.rerun).toEqual([30, 31, 32, 33, 34]);
      expect(markersOf(calls).map((m) => m.external_id)).toEqual([
        "main-green-3",
        "main-green-3",
        "main-green-3",
        "main-green-3",
        "main-red-fix-20",
      ]);
      expect(out).toMatch(/#35 and later victims wait for the next sweep/);
    });

    it("the merged PRs unreadable: the main-red window still works, and the sweep says why there is no fix window", async () => {
      const { r, out } = await bot(victimData({ merged: null }));
      expect(r.rerun).toEqual([10]);
      expect(out).toMatch(/could not read the merged PRs/);
    });
  }
);

// 29 Oct 2026: all 5 `invalid_merge_commit` queue removals were PRs carrying
// the commits of another PR still unmerged in the queue: #515 and #516 both
// carried 2be3cd7fd, #503's commit (#335 carried #332's). PRs sharing commits
// only with an already-merged PR were never removed.
const C503 = "2be3cd7fd" + "0".repeat(31);
const commitsOf = (...oids: string[]) => ({
  commits: { nodes: oids.map((oid) => ({ commit: { oid } })) },
});
const sharedData = () => ({
  prs: [
    pr({ number: 499, id: "PR_499", state: "MERGED", ...commitsOf("m499") }),
    pr({
      number: 503,
      id: "PR_503",
      headRefOid: sha("3"),
      ...commitsOf(C503, "o503"),
    }),
    pr({
      number: 515,
      id: "PR_515",
      headRefOid: sha("5"),
      ...commitsOf(C503, "o515"),
    }),
    pr({
      number: 516,
      id: "PR_516",
      headRefOid: sha("6"),
      ...commitsOf(C503, "o516"),
    }),
    pr({
      number: 520,
      id: "PR_520",
      headRefOid: sha("7"),
      ...commitsOf("m499", "o520"),
    }),
  ],
  checks: {
    [sha("3")]: greenOn(sha("3")),
    [sha("5")]: greenOn(sha("5")),
    [sha("6")]: greenOn(sha("6")),
    [sha("7")]: greenOn(sha("7")),
  },
});

describe(
  "merge-bot: a PR carrying another open PR's commits waits for it to land",
  { timeout: 30_000 },
  () => {
    it("pure: #515 and #516 carry #503's commit and wait for #503; #503 itself does not wait", () => {
      const prs = sharedData().prs;
      const carriers = commitCarriers(prs);
      const by = (n: number) => prs.find((p) => p.number === n);
      expect(sharedCommitOf(by(515), carriers)).toEqual({
        owner: 503,
        oid: C503,
      });
      expect(sharedCommitOf(by(516), carriers)).toEqual({
        owner: 503,
        oid: C503,
      });
      expect(sharedCommitOf(by(503), carriers)).toBeNull();
    });
    it("pure: a commit shared only with a MERGED PR holds nothing", () => {
      const prs = sharedData().prs;
      expect(
        sharedCommitOf(
          prs.find((p) => p.number === 520),
          commitCarriers(prs)
        )
      ).toBeNull();
    });
    it("pure: a PR whose commits were not read is not enqueued, and the decision needs the read", () => {
      expect(
        sharedCommitOf(pr({ commits: undefined }), commitCarriers([]))
      ).toBe("unread");
      expect(decide(pr(), { shared: "unread" }).reasons).toContain(
        "its commits could not be read"
      );
      expect(decide(pr(), { shared: undefined }).reasons).toContain(
        "commits of the open PRs: not read"
      );
    });
    it("a sweep enqueues #503 and #520 (shares only with merged #499), holds #515 and #516 naming #503", async () => {
      const { r, calls, out } = await bot(sharedData());
      expect(r).toMatchObject({ code: 0, enqueued: [503, 520] });
      expect(out).toMatch(
        /#515 not enqueued: carries #503's commit 2be3cd7f; waits for #503 to land/
      );
      expect(out).toMatch(
        /#516 not enqueued: carries #503's commit 2be3cd7f; waits for #503 to land/
      );
      // The commits come with the open-PR listing: no extra call per PR.
      const query = (c: Call) =>
        c.args.find((a) => a.startsWith("query=")) ?? "";
      const listing = calls.find((c) => query(c).includes("pullRequests("));
      expect(listing && query(listing)).toMatch(
        /commits\(first: 100\) \{ nodes \{ commit \{ oid \} \} \}/
      );
      expect(
        calls.filter((c) => /pulls\/\d+\/commits/.test(c.args[3] ?? ""))
      ).toEqual([]);
    });
    it("a Depends-On onto the PR that carries these commits does not wedge the ancestor", () => {
      // #722 was branched from #719, and #719's body says Depends-On #722.
      // The queue will not take #722 while #719 is open, so holding #719
      // for #722 never ends. #719 is enqueued; #722 still waits.
      const C719 = "c719" + "a".repeat(36);
      const ancestor = pr({ number: 719, ...commitsOf(C719) });
      const child = pr({ number: 722, ...commitsOf(C719, "c722") });
      const carriers = commitCarriers([ancestor, child]);
      expect(descendantNumbers(ancestor, carriers)).toEqual([722]);
      expect(sharedCommitOf(child, carriers)).toEqual({
        owner: 719,
        oid: C719,
      });
      const waiting = [waitingOn(722)];
      expect(
        dependsState(waiting, {
          repo: BACKEND,
          queued: new Map(),
          waive: descendantNumbers(ancestor, carriers),
        })
      ).toEqual({ state: "landed", behind: [], waived: [722] });
      // A real other dependency is not waived with it.
      expect(
        dependsState([waitingOn(722), waitingOn(9)], {
          repo: BACKEND,
          queued: new Map(),
          waive: [722],
        }).state
      ).toBe("waiting");
      // A blocked line is never treated as landed.
      expect(
        dependsState([{ ...waitingOn(722), status: "blocked" }], {
          repo: BACKEND,
          queued: new Map(),
          waive: [722],
        }).state
      ).toBe("blocked");
    });
    it("a sweep enqueues the ancestor and holds the descendant that carries its commit", async () => {
      const C719 = "c719" + "b".repeat(36);
      const { r, out } = await bot({
        prs: [
          pr({
            number: 719,
            id: "PR_719",
            headRefOid: sha("a"),
            ...commitsOf(C719),
          }),
          pr({
            number: 722,
            id: "PR_722",
            headRefOid: sha("b"),
            ...commitsOf(C719, "c722"),
          }),
        ],
        checks: {
          [sha("a")]: greenOn(sha("a")),
          [sha("b")]: greenOn(sha("b")),
        },
        depends: { 719: [waitingOn(722)] },
      });
      expect(r).toMatchObject({ code: 0, enqueued: [719] });
      expect(out).toMatch(
        /#719 Depends-On #722 carries this PR's commits, so that wait is skipped/
      );
      expect(out).toMatch(/#722 not enqueued: carries #719's commit c719bbbb/);
    });
    it("a PR's own CI run (judged alone) still sees the other open PRs' commits", async () => {
      const { r, out } = await bot(sharedData(), {
        vars: { GITHUB_EVENT_NAME: "workflow_run" },
        payload: {
          workflow_run: { id: 9, event: "pull_request", head_sha: sha("5") },
        },
      });
      expect(r.enqueued).toEqual([]);
      expect(out).toMatch(/#515 not enqueued: carries #503's commit 2be3cd7f/);
    });
  }
);

describe("merge-bot: riding, end to end", { timeout: 30_000 }, () => {
  const hold = (head: string) =>
    checkRun("Dependencies merged", "success", { head_sha: head });
  const rideData = (over: Pr = {}) => ({
    prs: [
      pr({
        number: 20,
        id: "PR_20",
        headRefOid: sha("2"),
        isInMergeQueue: true,
      }),
      pr({
        number: 21,
        id: "PR_21",
        headRefOid: sha("3"),
        ...labelled("security"),
      }), // rides #20
      pr({ number: 22, id: "PR_22", headRefOid: sha("4") }), // its dependency #23 is not queued
    ],
    checks: {
      [sha("3")]: [...greenOn(sha("3")), hold(sha("3"))],
      [sha("4")]: [...greenOn(sha("4")), hold(sha("4"))],
    },
    depends: { 21: [waitingOn(20)], 22: [waitingOn(23)] },
    rules: required(...REQUIRED_CHECKS, "Dependencies merged"),
    ...over,
  });

  it("the hold required: #21 is enqueued behind its queued #20, with no jump; #22 (dependency not queued) is not", async () => {
    const { r, calls, out } = await bot(rideData());
    expect(r.enqueued).toEqual([21]);
    expect(
      mutations(calls, "enqueuePullRequest").map((c) => [
        varOf(c, "id"),
        varOf(c, "jump"),
      ])
    ).toEqual([["PR_21", "false"]]);
    expect(out).toMatch(/#21 enqueued behind #20/);
    expect(out).toMatch(/#22 not enqueued: Depends-On: waiting/);
    expect(out).toMatch(/#20 not enqueued: already queued/);
  });

  it("the hold NOT required: nothing rides", async () => {
    const { r, out } = await bot(
      rideData({ rules: required(...REQUIRED_CHECKS) })
    );
    expect(r.enqueued).toEqual([]);
    expect(out).toMatch(
      /#21 not enqueued: Depends-On: #20 is in the merge queue, but riding is off/
    );
  });

  it("main's rules unreadable: nothing rides (fail-safe)", async () => {
    const { r, out } = await bot(rideData({ rules: undefined }));
    expect(r.enqueued).toEqual([]);
    expect(out).toMatch(/could not read main's required checks/);
  });

  it("every LIVE required check is required: the hold required and absent on a PR = not enqueued", async () => {
    const { r, out } = await bot({
      ...rideData(),
      prs: [pr({ number: 1, id: "PR_1", headRefOid: sha("1") })],
      checks: { [sha("1")]: greenOn(sha("1")) },
    });
    expect(r.enqueued).toEqual([]);
    expect(out).toMatch(
      /#1 not enqueued: required checks: Dependencies merged: none/
    );
  });
});

// 16 Nov 2026: #1080 was enqueued by the bot at 22:56:05Z, held with a
// `/hold` at 22:58:23Z, and merged at 23:08:17Z: the hold only kept a PR
// from ENTERING the queue (finding acefce6d).
const holdComment = (
  body: string,
  at: string,
  assoc = "OWNER",
  login = "Antoinesrvt"
) => ({ body, createdAt: at, authorAssociation: assoc, author: { login } });
const enqueuedBy = (login: string, at: string) => ({
  createdAt: at,
  enqueuer: { login },
});
const queuedHeld = (over: Pr = {}) =>
  pr({
    isInMergeQueue: true,
    enqueues: {
      nodes: [enqueuedBy(`${MERGE_BOT_LOGIN}[bot]`, "2026-11-16T22:56:05Z")],
    },
    comments: { nodes: [holdComment("/hold", "2026-11-16T22:58:23Z")] },
    ...over,
  });

describe("merge-bot: a /hold takes a queued PR out of the merge queue (E)", () => {
  it("#1080: a /hold after the bot enqueued it takes it out", () => {
    expect(dequeueReason(queuedHeld())).toBe(
      "/hold by Antoinesrvt at 22:58Z, after the merge bot enqueued it at 22:56Z"
    );
  });
  it("the bot's enqueue never outranks a hold, even one it raced (enqueued after the /hold)", () => {
    const raced = queuedHeld({
      enqueues: {
        nodes: [enqueuedBy(`${MERGE_BOT_LOGIN}[bot]`, "2026-11-16T22:59:00Z")],
      },
    });
    expect(dequeueReason(raced)).toContain("/hold by Antoinesrvt");
  });
  it("a person's enqueue AFTER the hold (the founder's prcheck) keeps it in; one before does not", () => {
    const at = (t: string) =>
      dequeueReason(
        queuedHeld({ enqueues: { nodes: [enqueuedBy("Antoinesrvt", t)] } })
      );
    expect(at("2026-11-16T23:00:00Z")).toBeNull();
    expect(at("2026-11-16T22:57:00Z")).toContain(
      "after Antoinesrvt enqueued it"
    );
  });
  it("the LATEST enqueue counts", () => {
    expect(
      latestEnqueueOf({
        enqueues: {
          nodes: [
            enqueuedBy("Antoinesrvt", "2026-11-16T23:00:00Z"),
            enqueuedBy(`${MERGE_BOT_LOGIN}[bot]`, "2026-11-16T23:05:00Z"),
          ],
        },
      })
    ).toEqual({
      by: `${MERGE_BOT_LOGIN}[bot]`,
      at: Date.parse("2026-11-16T23:05:00Z"),
    });
  });
  it("an unknown enqueue does not save a held PR", () => {
    expect(dequeueReason(queuedHeld({ enqueues: undefined }))).toBe(
      "/hold by Antoinesrvt at 22:58Z"
    );
  });
  it("leaves it in when it is not queued, released by /unhold, or held by someone without write access", () => {
    expect(dequeueReason(queuedHeld({ isInMergeQueue: false }))).toBeNull();
    expect(
      dequeueReason(
        queuedHeld({
          comments: {
            nodes: [
              holdComment("/hold", "2026-11-16T22:58:23Z"),
              holdComment("/unhold", "2026-11-16T23:01:00Z"),
            ],
          },
        })
      )
    ).toBeNull();
    expect(
      dequeueReason(
        queuedHeld({
          comments: {
            nodes: [holdComment("/hold", "2026-11-16T22:58:23Z", "NONE")],
          },
        })
      )
    ).toBeNull();
  });
});

describe(
  "merge-bot: the /hold dequeue, end to end, through `gh api`",
  { timeout: 30_000 },
  () => {
    const held = () =>
      queuedHeld({ number: 1080, id: "PR_1080", headRefOid: sha("8") });
    it("a sweep dequeues it with the APP's token, says so on the PR, and does not enqueue it again", async () => {
      const { r, calls, out } = await bot({
        prs: [held()],
        checks: { [sha("8")]: greenOn(sha("8")) },
      });
      expect(r).toMatchObject({ code: 0, dequeued: [1080], enqueued: [] });
      expect(
        mutations(calls, "dequeuePullRequest").map((c) => [
          varOf(c, "id"),
          c.token,
        ])
      ).toEqual([["PR_1080", "bot-token"]]);
      const posts = calls.filter(
        (c) => c.args[2] === "POST" && /issues\/1080\/comments$/.test(c.args[3])
      );
      expect(posts).toHaveLength(1);
      expect(posts[0].token).toBe("bot-token");
      const body = JSON.parse(posts[0].input).body as string;
      expect(body).toContain("took this PR out of the merge queue");
      // The bot's own comment never reads as a /hold or /unhold line.
      expect(body.split("\n").map((l: string) => l.trim())).not.toContain(
        "/unhold"
      );
      expect(mutations(calls, "enqueuePullRequest")).toEqual([]);
      expect(out).toMatch(/#1080 not enqueued: on hold/);
    });
    it("a /hold comment's pass only dequeues: it enqueues nothing and runs no victim", async () => {
      const { r, calls, out } = await bot(
        {
          ...queueData(),
          prs: [...queueData().prs, held()],
          checks: { ...queueData().checks, [sha("8")]: greenOn(sha("8")) },
        },
        {
          vars: { GITHUB_EVENT_NAME: "issue_comment" },
          payload: { issue: { number: 1080, pull_request: {} } },
        }
      );
      expect(r).toMatchObject({ code: 0, dequeued: [1080], enqueued: [] });
      expect(mutations(calls, "enqueuePullRequest")).toEqual([]);
      expect(
        calls.filter(isWrite).map((c) => c.args.slice(1, 4).join(" "))
      ).toHaveLength(2); // the dequeue and its comment
      expect(out).toContain(
        "/hold pass: 1 taken out of the merge queue (#1080)"
      );
    });
    it("without the app's token: logs what it would do and writes nothing", async () => {
      const { r, calls, out } = await bot(
        { prs: [held()], checks: { [sha("8")]: greenOn(sha("8")) } },
        { vars: { MERGE_BOT_TOKEN: "" } }
      );
      expect(calls.filter(isWrite)).toEqual([]);
      expect(r.dequeued).toEqual([]);
      expect(out).toContain("#1080 WOULD leave the merge queue: /hold by");
    });
    it("a refused dequeue fails the run and posts no comment", async () => {
      const { r, calls } = await bot({
        prs: [held()],
        checks: { [sha("8")]: greenOn(sha("8")) },
        refuseDequeue: true,
      });
      expect(r).toMatchObject({ code: 1, dequeued: [] });
      expect(
        calls.filter((c) => c.args[2] === "POST" && /comments$/.test(c.args[3]))
      ).toEqual([]);
    });
  }
);

describe("merge-bot: a /hold from a member whose org membership is private (finding 7bab9b9c)", () => {
  // The API reads such a member as CONTRIBUTOR to a token outside the org.
  const hidden = (body: string, at: string, login = "Antoinesrvt") =>
    holdComment(body, at, "CONTRIBUTOR", login);
  const lookups = (perms: Record<string, string | Error>) => {
    const asked: string[] = [];
    return {
      asked,
      gh: {
        rest: (path: string) => {
          const login = /collaborators\/([^/]+)\/permission$/.exec(path)![1];
          asked.push(login);
          const p = perms[login];
          if (p instanceof Error) throw p;
          return { permission: p ?? "none" };
        },
      },
    };
  };
  const withNodes = (...nodes: Pr[]) => ({ comments: { nodes } });
  it("counts once the author's write permission is read, and not before", () => {
    const c = hidden("/hold", "2026-11-20T15:54:41Z");
    expect(holdOf(withNodes(c))).toBeNull();
    const prs = [withNodes(c)];
    const { gh, asked } = lookups({ Antoinesrvt: "admin" });
    markHolders(gh, BACKEND, prs, "t");
    expect(asked).toEqual(["Antoinesrvt"]);
    expect(holdOf(prs[0])).toMatchObject({ by: "Antoinesrvt" });
  });
  it("write and admin count; read and none do not; one lookup per login", () => {
    const prs = [
      withNodes(
        hidden("/hold", "2026-11-20T15:00:00Z", "w"),
        hidden("/hold", "2026-11-20T15:01:00Z", "w"),
        hidden("/hold", "2026-11-20T15:02:00Z", "r"),
        hidden("/hold", "2026-11-20T15:03:00Z", "n")
      ),
    ];
    const { gh, asked } = lookups({ w: "write", r: "read", n: "none" });
    markHolders(gh, BACKEND, prs, "t");
    expect(asked).toEqual(["w", "r", "n"]);
    expect(prs[0].comments.nodes.map((c: Pr) => c.canHold)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(holdOf(withNodes(prs[0].comments.nodes[2]))).toBeNull();
  });
  it("looks up only hold commands the association does not already vouch for", () => {
    const { gh, asked } = lookups({});
    markHolders(
      gh,
      BACKEND,
      [
        withNodes(
          hidden("nice work", "2026-11-20T15:00:00Z", "chatty"),
          holdComment("/hold", "2026-11-20T15:01:00Z", "MEMBER", "vouched")
        ),
      ],
      "t"
    );
    expect(asked).toEqual([]);
  });
  it("a failed lookup honours the hold", () => {
    const prs = [withNodes(hidden("/hold", "2026-11-20T15:54:41Z"))];
    const lines: string[] = [];
    markHolders(
      lookups({ Antoinesrvt: new Error("HTTP 502") }).gh,
      BACKEND,
      prs,
      "t",
      (l: string) => lines.push(l)
    );
    expect(holdOf(prs[0])).toMatchObject({ by: "Antoinesrvt" });
    expect(lines.join("\n")).toContain(
      "could not read Antoinesrvt's permission"
    );
  });
  it("an /unhold from such a member releases it", () => {
    const prs = [
      withNodes(
        hidden("/hold", "2026-11-20T15:54:41Z"),
        hidden("/unhold", "2026-11-20T16:21:29Z")
      ),
    ];
    markHolders(lookups({ Antoinesrvt: "write" }).gh, BACKEND, prs, "t");
    expect(holdOf(prs[0])).toBeNull();
  });
  it("end to end: #1205's hold takes it out of the queue; a non-writer's does not", async () => {
    const pr1205 = (login: string) =>
      queuedHeld({
        number: 1205,
        id: "PR_1205",
        headRefOid: sha("9"),
        comments: {
          nodes: [
            hidden(
              "/hold\nHolding before landing",
              "2026-11-20T15:54:41Z",
              login
            ),
          ],
        },
      });
    const run = (login: string) =>
      bot({
        prs: [pr1205(login)],
        checks: { [sha("9")]: greenOn(sha("9")) },
        permissions: { Antoinesrvt: "admin", stranger: "read" },
      });
    const held = await run("Antoinesrvt");
    expect(held.r).toMatchObject({ dequeued: [1205], enqueued: [] });
    expect(mutations(held.calls, "dequeuePullRequest")).toHaveLength(1);
    const perm = held.calls.find((c) => /permission$/.test(c.args[3]));
    expect(perm?.token).toBe("bot-token");
    const other = await run("stranger");
    expect(other.r.dequeued).toEqual([]);
    expect(mutations(other.calls, "dequeuePullRequest")).toEqual([]);
  });
});

describe("merge-bot: drafts wait for the merge queue (H)", () => {
  const D = sha("d");
  const draft = () =>
    pr({ number: 3, id: "PR_3", headRefOid: D, isDraft: true });
  const data = (over: Pr = {}) => ({
    prs: [draft()],
    held: [
      {
        name: "waits-for-merge-queue",
        expired: false,
        created_at: "2026-10-29T11:01:00Z",
        workflow_run: { id: 77, head_sha: D },
      },
    ],
    runs: {
      77: {
        id: 77,
        name: "CI",
        path: ".github/workflows/ci.yml",
        event: "pull_request",
        status: "completed",
        head_sha: D,
        head_branch: "feat/a-thing",
        head_repository: { full_name: BACKEND },
        run_started_at: "2026-10-29T11:00:00Z",
      },
    },
    prRuns: { [D]: [{ id: 77 }] },
    pulls: { 3: { state: "open", draft: true, head: { sha: D } } },
    ...over,
  });
  const reruns = (calls: Call[]) =>
    calls.filter((c) => /\/rerun$/.test(c.args[3] ?? ""));

  it("an empty queue: the held run starts again, with the job's token", async () => {
    const { r, calls, out } = await bot(data());
    expect(r).toMatchObject({ code: 0, released: [77] });
    expect(reruns(calls)).toHaveLength(1);
    expect(reruns(calls)[0]).toMatchObject({ token: "read-token" });
    expect(reruns(calls)[0].args.slice(1, 4)).toEqual([
      "-X",
      "POST",
      `repos/${BACKEND}/actions/runs/77/rerun`,
    ]);
    expect(out).toContain("#3 CI started again (run 77)");
  });
  it("a PR's own pass starts every draft's run, not only its own", async () => {
    const { r } = await bot(data(), {
      vars: { GITHUB_EVENT_NAME: "workflow_run" },
      payload: {
        workflow_run: { id: 9, event: "pull_request", head_sha: sha("9") },
      },
    });
    expect(r.released).toEqual([77]);
  });
  it("a queue with an entry: nothing starts, nothing is even listed", async () => {
    const queued = pr({
      number: 1,
      id: "PR_1",
      headRefOid: sha("1"),
      isInMergeQueue: true,
    });
    const { r, calls, out } = await bot(data({ prs: [queued, draft()] }));
    expect(r.released).toEqual([]);
    expect(out).toContain("drafts wait: 1 PR(s) in the merge queue");
    expect(calls.some((c) => /artifacts/.test(c.args[3] ?? ""))).toBe(false);
  });
  it("a PR enqueued in this pass counts as in the queue", async () => {
    const green = pr({ number: 1, id: "PR_1", headRefOid: sha("1") });
    const { r, calls } = await bot(
      data({
        prs: [green, draft()],
        checks: { [sha("1")]: greenOn(sha("1")) },
      })
    );
    expect(r.enqueued).toEqual([1]);
    expect(r.released).toEqual([]);
    expect(reruns(calls)).toEqual([]);
  });
  it("a dry run says it and writes nothing", async () => {
    const { calls, out } = await bot(data(), {
      vars: { MERGE_BOT_DRY_RUN: "true" },
    });
    expect(out).toContain("#3 WOULD run CI again (run 77)");
    expect(calls.filter(isWrite)).toEqual([]);
  });
});

describe("merge-bot: what it must never do", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const script = readFileSync(join(HERE, "merge-bot.mjs"), "utf8");
  const wf = readFileSync(
    join(REPO, ".github/workflows/merge-bot.yml"),
    "utf8"
  );
  const code = script.replace(/^\s*(\*|\/\/).*$/gm, ""); // its code, not its prose
  it("sees what it scans (non-vacuous)", () => {
    expect(code).toContain("enqueuePullRequest");
    expect(wf).toContain("SYNAP_MERGE_BOT_KEY");
  });
  it.each([
    ["merge a PR", /mergePullRequest|pr["', ]+merge|\/merge["'`]/],
    ["bypass as an admin", /--admin|bypass/i],
    ["re-run the stale merge", /rerun-failed-jobs|\/rerun\b|run rerun/],
    [
      "push, rebase, or update a branch through another door",
      /git push|rebase|updatePullRequestBranch/i,
    ],
  ])("its code never does: %s", (_n, re) => {
    expect(code).not.toMatch(re);
  });
  // The one branch write: main merged into a victim's branch (section D).
  // Sees a second REST update-branch path; the e2e victim tests pin its body.
  it("its one branch update is the REST update-branch, at the head it judged", () => {
    expect(code.match(/\/update-branch`/g)).toHaveLength(1);
    expect(code).toMatch(
      /\/update-branch`, \{\s+token,\s+method: "PUT",\s+body: \{ expected_head_sha: pr\.headRefOid \},\s+\}\);/
    );
  });
  it("the bot job reads its secrets from environment ci-bots (branch policy: main), never repo-wide", () => {
    const job = wf.slice(wf.indexOf("\n  bot:"));
    expect(job.length).toBeGreaterThan(100);
    expect(/^ {4}environment: ([\w-]+)\s*$/m.exec(job)?.[1]).toBe("ci-bots");
    expect(job.indexOf("environment: ci-bots")).toBeLessThan(
      job.indexOf("steps:")
    );
  });
  it("the workflow never touches the Release App key and mints the bot on backend only", () => {
    expect(wf).not.toMatch(/SYNAP_RELEASE_APP/);
    expect(wf).toMatch(/app-id: \$\{\{ secrets\.SYNAP_MERGE_BOT_APP_ID \}\}/);
    const mint = wf.slice(wf.indexOf("Mint the merge bot token"));
    expect(/repositories: (\S+)/.exec(mint)?.[1]).toBe("backend");
    expect(mint).toMatch(/continue-on-error: true/);
  });
  it("a merge-queue CI run starts no bot run (it would replace the pending pass)", () => {
    const on = wf.slice(
      wf.indexOf("  workflow_run:"),
      wf.indexOf("  schedule:")
    );
    expect(on).toMatch(/branches-ignore:\n\s+- "gh-readonly-queue\/\*\*"/);
  });
  it("every landing on main re-judges every PR (the schedule is best effort)", () => {
    const on = wf.slice(wf.indexOf("\non:\n"), wf.indexOf("\npermissions:"));
    expect(on).toMatch(/\n {2}push:\n\s+branches: \[main\]\n/);
  });
  it("one concurrency group for every enqueue pass (never two enqueues of one PR at once); a /hold comment's pass, which never enqueues, gets its own per PR", () => {
    expect(/^concurrency:\n(?:\s+#.*\n)*\s+group: (.+)$/m.exec(wf)?.[1]).toBe(
      "${{ github.event_name == 'issue_comment' && format('merge-bot-hold-{0}', github.event.issue.number) || 'merge-bot' }}"
    );
  });
  it("a maintainer's /hold comment on a PR starts a pass at once", () => {
    const on = wf.slice(wf.indexOf("\non:\n"), wf.indexOf("\npermissions:"));
    expect(on).toMatch(/\n {2}issue_comment:\n\s+types: \[created\]\n/);
    const cond = wf.slice(wf.indexOf("    if: >-"), wf.indexOf("    runs-on:"));
    for (const part of [
      "github.event.issue.pull_request",
      "github.event.comment.user.type != 'Bot'",
      "contains(github.event.comment.body, '/hold')",
      `contains(fromJSON('${JSON.stringify(HOLD_ASSOCIATIONS)}'), github.event.comment.author_association)`,
    ])
      expect(cond).toContain(part);
  });
  it("listens to the workflow ci.yml is named, and sparse-checks-out every file the script imports", () => {
    const ciName = /^name: (.+)$/m.exec(
      readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8")
    )?.[1];
    expect(wf).toContain(`workflows: [${ciName}]`);
    const sparse = (/sparse-checkout: \|\n((?:\s+\S+\n)+)/.exec(wf)?.[1] ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const need = new Set<string>();
    const walk = (rel: string) => {
      if (need.has(rel)) return;
      need.add(rel);
      const src = readFileSync(join(REPO, rel), "utf8");
      for (const m of src.matchAll(/from "(\.\.?\/[^"]+)"/g))
        walk(resolve("/", dirname(rel), m[1]).slice(1));
      // A file read beside the module (layout.mjs's LAYOUT_FILE). Sees only
      // this `join(dirname(fileURLToPath(import.meta.url)), "<f>.json")` form.
      for (const m of src.matchAll(
        /join\(\s*dirname\(fileURLToPath\(import\.meta\.url\)\),\s*"([\w.-]+\.json)"\s*\)/g
      ))
        need.add(resolve("/", dirname(rel), m[1]).slice(1));
    };
    walk("scripts/ci/merge-bot.mjs");
    expect(need.size).toBeGreaterThanOrEqual(6);
    expect(need).toContain("scripts/pod-observation.mjs");
    for (const f of need) expect(sparse).toContain(f);
  });
});

describe("merge-bot: a green PR is told why it is not queued (I)", () => {
  const S = "no `Pod session: <uuid>` line";
  const noSession = (n: number, over: Pr = {}) =>
    pr({
      number: n,
      id: `PR_${n}`,
      headRefOid: sha(String(n)),
      body: "What.",
      ...over,
    });
  const told = (calls: Call[]) =>
    calls.filter(
      (c) => c.args[2] === "POST" && /\/comments$/.test(c.args[3] ?? "")
    );
  const bodyOf = (c: Call) => JSON.parse(c.input).body as string;

  // Each kind, from the text enqueueReasons itself writes.
  it.each([
    ["session", { pr: noSession(1) }],
    ["shared-commit", { pr: pr(), shared: { owner: 9, oid: "a".repeat(40) } }],
    ["depends-on", { pr: pr(), depends: { state: "waiting", behind: [] } }],
    ["depends-on", { pr: pr(), depends: { state: "rides", behind: [20] } }],
    [
      "infra",
      { pr: pr(), files: [{ filename: "scripts/ci/x.mjs" }], now: NOW },
    ],
    ["dependabot", { pr: pr({ headRefName: "dependabot/x" }) }],
    [
      "dependabot",
      { pr: pr({ author: { login: "dependabot" } }), commits: false },
    ],
  ])("%s: told, with what gets it queued", (kind, input) => {
    const reasons = enqueueReasons(input);
    const why = notQueuedWhy(reasons);
    expect(why?.kinds, reasons.join("; ")).toEqual([kind]);
    expect(why?.body.startsWith(`<!-- not-queued: ${kind} -->\n`)).toBe(true);
    for (const r of reasons) expect(why?.body).toContain(`- ${r}. `);
  });
  it("silent when the PR says it already: a draft, a conflict, queued, a red check, a red main", () => {
    for (const input of [
      { pr: noSession(1, { isDraft: true }) },
      { pr: noSession(1, { mergeable: "CONFLICTING" }) },
      { pr: noSession(1, { isInMergeQueue: true }) },
      { pr: noSession(1), mainRed: "red" },
      {
        pr: noSession(1),
        checks: { ok: false, missing: [], notGreen: ["Full suite: failure"] },
      },
    ]) {
      const reasons = enqueueReasons(input);
      expect(reasons).toContain(S);
      expect(notQueuedWhy(reasons), reasons.join("; ")).toBeNull();
    }
    expect(notQueuedWhy([])).toBeNull();
  });

  it("a green PR without a session line gets one comment, with the bot's token", async () => {
    const { r, calls, out } = await bot({
      prs: [noSession(1)],
      checks: { [sha("1")]: greenOn(sha("1")) },
    });
    expect(r).toMatchObject({ code: 0, told: [1], enqueued: [] });
    expect(told(calls)).toHaveLength(1);
    expect(told(calls)[0].token).toBe("bot-token");
    expect(bodyOf(told(calls)[0])).toContain(S);
    expect(out).toContain("#1 told why it is not queued (session)");
  });
  it("a PR whose checks are not green is not told", async () => {
    const { calls } = await bot({
      prs: [noSession(1)],
      checks: { [sha("1")]: greenOn(sha("1")).slice(1) },
    });
    expect(told(calls)).toEqual([]);
  });
  it("said once: the marker in the thread silences the next pass; other reasons speak again", async () => {
    const thread = (kind: string) => ({
      comments: { nodes: [{ body: `<!-- not-queued: ${kind} -->\nx` }] },
    });
    const checks = { [sha("1")]: greenOn(sha("1")) };
    const again = await bot({ prs: [noSession(1, thread("session"))], checks });
    expect(told(again.calls)).toEqual([]);
    const other = await bot({ prs: [noSession(1, thread("infra"))], checks });
    expect(told(other.calls)).toHaveLength(1);
  });
  it("a CI change is told when it will be queued", async () => {
    const { calls } = await bot({
      prs: [pr({ number: 6, id: "PR_6", headRefOid: sha("6") })],
      checks: { [sha("6")]: greenOn(sha("6")) },
      files: { 6: [{ filename: ".github/workflows/ci.yml" }] },
    });
    expect(told(calls).map(bodyOf).join()).toContain(INFRA_REASON);
  });
  it("at most MAX_WHY_COMMENTS a pass; a dry run writes none", async () => {
    const nums = [1, 2, 3, 4, 5, 6, 7];
    const data = {
      prs: nums.map((n) => noSession(n)),
      checks: Object.fromEntries(
        nums.map((n) => [sha(String(n)), greenOn(sha(String(n)))])
      ),
    };
    const live = await bot(data);
    expect(told(live.calls)).toHaveLength(MAX_WHY_COMMENTS);
    const dry = await bot(data, { vars: { MERGE_BOT_DRY_RUN: "true" } });
    expect(dry.calls.filter(isWrite)).toEqual([]);
    expect(dry.out).toContain("#1 WOULD be told why it is not queued");
  });

  it("the marker is found past the listing's last 50 comments; an unreadable thread counts as told", () => {
    const M = "<!-- not-queued: session -->";
    const long = pr({ comments: { totalCount: 130, nodes: [{ body: "x" }] } });
    const page = (n: number, last = "x") =>
      Array.from({ length: n }, (_, i) => ({ body: i === n - 1 ? last : "x" }));
    const read = (pages: unknown[]) => ({
      rest: (path: string) => {
        const p = pages[Number(/&page=(\d+)$/.exec(path)?.[1]) - 1];
        if (p instanceof Error) throw p;
        return p;
      },
    });
    const has = (pages: unknown[], on = long) =>
      hasMarker(read(pages), BACKEND, on, M, "t");
    expect(has([page(100), page(30, `${M}\n`)])).toBe(true);
    expect(has([page(100), page(30)])).toBe(false);
    expect(has([new Error("HTTP 502")])).toBe(true);
    // A short thread is whole in the listing: nothing is read.
    const short = pr({ comments: { totalCount: 1, nodes: [{ body: "x" }] } });
    expect(has([new Error("read")], short)).toBe(false);
  });
});

describe("merge-bot: the app lands first (a Companion in app-bases holds)", () => {
  // Through the real resolver, app-bases answered by a fake client.
  const holds = async (
    body: string,
    app: { status?: string; fails?: number } = {}
  ) => {
    const read = async () => {
      if (app.fails)
        throw Object.assign(new Error(`HTTP ${app.fails}`), {
          status: app.fails,
        });
    };
    const gh = {
      commitSha: async () => (await read(), sha("c")),
      compare: async () => ({ status: app.status, ahead_by: 1 }),
      pull: async () => (
        await read(),
        { state: "open", base: { ref: "main" } }
      ),
    };
    return companionHolds(await evaluateAll(parseCompanions(body), gh));
  };
  const LINE = "Companion: app-bases@lane/x";

  it("present and on app-bases main: does not hold", async () => {
    for (const status of ["behind", "identical"])
      expect(await holds(LINE, { status })).toEqual([]);
  });

  it("present and not landed: holds, with the reason", async () => {
    for (const status of ["ahead", "diverged"]) {
      const held = await holds(LINE, { status });
      expect(held).toHaveLength(1);
      expect(decide(pr(), { companions: held }).reasons.join()).toMatch(
        /Companion: app-bases@lane\/x: .*not on main yet/
      );
    }
    expect(await holds("Companion: app-bases#412")).toHaveLength(1);
  });

  it("app-bases unreadable, or the branch gone: holds, never read as landed", async () => {
    for (const fails of [403, 404, 500])
      expect(await holds(LINE, { fails })).toHaveLength(1);
    expect(await holds("Companion: app-bases@x y")).toHaveLength(1);
  });

  it("no Companion line, or one for another repo: unaffected", async () => {
    expect(await holds("no line here")).toEqual([]);
    expect(await holds("Companion: relay@lane/x", { status: "ahead" })).toEqual(
      []
    );
  });

  const held = {
    dep: { line: LINE, label: "app-bases@lane/x", dir: "synap-app" },
    status: "waiting",
    detail: "not on main yet",
  };
  const data = (over: Pr = {}) => ({
    prs: [pr({ number: 1, id: "PR_1", headRefOid: sha("1"), ...over })],
    checks: { [sha("1")]: greenOn(sha("1")) },
    companions: { 1: [held] },
  });
  const comments = (calls: Call[]) =>
    calls.filter((c) => isWrite(c) && c.args.join(" ").includes("/comments"));

  it("end to end: not enqueued, told why once", async () => {
    const first = await bot(data());
    expect(first.r.enqueued).toEqual([]);
    expect(comments(first.calls)).toHaveLength(1);
    const body = JSON.parse(comments(first.calls)[0].input).body;
    expect(body.startsWith(COMPANION_MARKER)).toBe(true);
    expect(body).toContain(LINE);
    const again = await bot(
      data({
        comments: { nodes: [{ body, createdAt: "2026-10-29T10:00:00Z" }] },
      })
    );
    expect(again.r.enqueued).toEqual([]);
    expect(comments(again.calls)).toHaveLength(0);
  });

  it("end to end: landed, it is enqueued and nothing is said", async () => {
    const r = await bot({ ...data(), companions: { 1: [] } });
    expect(r.r.enqueued).toEqual([1]);
    expect(comments(r.calls)).toHaveLength(0);
  });
});

describe("merge-bot: a fix names its problem (scripts/ci/fix-names.mjs)", () => {
  const A = "packages/api/src/import/a.ts";
  const closed = (n: number, title: string, daysAgo: number) => ({
    number: n,
    title,
    merged_at: new Date(NOW - daysAgo * 86_400_000).toISOString(),
    updated_at: new Date(NOW - daysAgo * 86_400_000).toISOString(),
  });
  const data = (over: Pr = {}, files: Pr = {}) => ({
    search: [
      closed(10, "fix(import): one", 3),
      closed(11, "fix(import): two", 9),
    ].map((r) => ({
      number: r.number,
      title: r.title,
      closed_at: r.merged_at,
      pull_request: { merged_at: r.merged_at },
    })),
    prs: [
      pr({
        number: 1,
        id: "PR_1",
        headRefOid: sha("1"),
        title: "fix(import): a third one",
        createdAt: new Date(NOW - 60_000).toISOString(),
        ...over,
      }),
    ],
    checks: { [sha("1")]: greenOn(sha("1")) },
    merged: [
      closed(10, "fix(import): one", 3),
      closed(11, "fix(import): two", 9),
      closed(12, "feat(import): not a fix", 2),
    ],
    files: {
      1: [{ filename: A }],
      10: [{ filename: A }],
      11: [{ filename: A }],
      ...files,
    },
  });
  const comments = (calls: Call[]) =>
    calls.filter(
      (c) =>
        isWrite(c) &&
        c.args.join(" ").includes("/comments") &&
        c.args.join(" ").includes("issues/1/")
    );

  it("says once the line to add and the two earlier fixes, and does not queue it", async () => {
    const first = await bot(data());
    expect(first.r.enqueued).toEqual([]);
    const said = comments(first.calls);
    expect(said).toHaveLength(1);
    expect(said[0].token).toBe("bot-token");
    const body = JSON.parse(said[0].input).body;
    expect(body.startsWith(FIX_NAMES_MARKER)).toBe(true);
    expect(body).toContain("Fixes-finding: <id>");
    expect(body).toContain("#10");
    expect(body).toContain("#11");
    expect(body).not.toContain("#12");
    const again = await bot(
      data({
        comments: { nodes: [{ body, createdAt: "2026-10-29T10:00:00Z" }] },
      })
    );
    expect(comments(again.calls)).toHaveLength(0);
  });

  it.each([
    "Fixes-finding: 630ff4f7",
    "Fixes-report: 630ff4f7",
    "Fixes-finding: none (private)",
  ])("queued once the body has `%s`", async (line) => {
    const r = await bot(data({ body: `${line}\nPod session: ${SID}\n` }));
    expect(r.r.enqueued).toEqual([1]);
  });

  it.each([
    ["a bare title", { title: "fix: a thing" }, true],
    ["an empty reason", { body: "Fixes-finding: none ()" }, true],
    ["a bare none", { body: "Fixes-finding: none" }, true],
    ["a main-red fix", { title: "fix: main red, x" }, false],
    ["a main-red branch", { headRefName: "fix/main-red-abc" }, false],
    ["a fix: revert", { title: "fix(ci): revert #9" }, false],
    ["a revert branch", { headRefName: "revert-9-feat/x" }, false],
    ["a bot", { author: { login: "renovate", __typename: "Bot" } }, false],
    ["a [bot] login", { author: { login: "x[bot]" } }, false],
    ["one already queued", { isInMergeQueue: true }, false],
    ["a feat", { title: "feat: a" }, false],
  ] as [string, Pr, boolean][])(
    "%s: held for the line = %s",
    (_, over, held) => {
      const reasons = enqueueReasons({ pr: pr({ title: "fix: a", ...over }) });
      expect(reasons.some((r: string) => r.includes("Fixes-finding"))).toBe(
        held
      );
    }
  );

  it("a green fix warned before the rule is told why it is not queued; one told by this comment is not told twice", async () => {
    const old = { body: `${FIX_NAMES_MARKER}\n\nThis PR is titled \`fix\`` };
    const posted = (calls: Call[]) =>
      comments(calls).map((c) => JSON.parse(c.input).body as string);
    const warned = await bot(data({ comments: { nodes: [old] } }));
    expect(posted(warned.calls)).toHaveLength(1);
    expect(posted(warned.calls)[0]).toContain("<!-- not-queued: fix-name -->");
    expect(posted(warned.calls)[0]).toContain("Fixes-finding: none (private)");
    const fresh = await bot(data());
    expect(posted(fresh.calls)).toHaveLength(1);
    const later = await bot(
      data({ comments: { nodes: [{ body: posted(fresh.calls)[0] }] } })
    );
    expect(posted(later.calls)).toHaveLength(0);
  });

  it("the listing asks who the author is, so a bot is seen", () => {
    const src = readFileSync(join(REPO, "scripts/ci/merge-bot.mjs"), "utf8");
    expect(src).toContain("author { login __typename }");
  });

  it("says nothing to a fix that names its problem (and has no repeat), a feat, or Dependabot", async () => {
    const named = await bot({
      ...data({ body: `Fixes-finding: 630ff4f7\nPod session: ${SID}\n` }),
      merged: [],
      search: [],
    });
    expect(comments(named.calls)).toHaveLength(0);
    const feat = await bot(data({ title: "feat(import): a" }));
    expect(comments(feat.calls)).toHaveLength(0);
    const bumped = await bot(
      data({
        author: { login: "dependabot" },
        title: "fix(deps): bump x",
        headRefName: "dependabot/npm/x",
      })
    );
    expect(comments(bumped.calls)).toHaveLength(0);
  });

  it("a PR long open that names its problem costs no history read, pass after pass", async () => {
    const old = data({
      body: `Fixes-finding: 630ff4f7\nPod session: ${SID}\n`,
      createdAt: new Date(NOW - 5 * 3_600_000).toISOString(),
    });
    for (let pass = 0; pass < 2; pass++) {
      const r = await bot(old);
      expect(comments(r.calls)).toHaveLength(0);
      expect(
        r.calls.filter((c) => c.args.join(" ").includes("search/issues"))
      ).toHaveLength(0);
    }
  });

  it("a marker far back in a long thread is found: said once, never twice", async () => {
    const marker = {
      body: `${FIX_NAMES_MARKER}\nearlier`,
      createdAt: "2026-10-01T00:00:00Z",
    };
    const long = {
      comments: {
        totalCount: 120,
        nodes: Array.from({ length: 50 }, (_, i) => ({
          body: `c${i}`,
          createdAt: "2026-10-29T10:00:00Z",
        })),
      },
    };
    // Warned before the line became required: not warned again, only told why
    // the green PR is not queued.
    const told = await bot({ ...data(long), thread: { 1: [marker] } });
    expect(
      comments(told.calls).map((c) => JSON.parse(c.input).body.split("\n")[0])
    ).toEqual(["<!-- not-queued: fix-name -->"]);
    const unread = await bot({ ...data(long), unreadableThread: [1] });
    expect(comments(unread.calls)).toHaveLength(0);
    const untold = await bot({ ...data(long), thread: { 1: [{ body: "x" }] } });
    expect(comments(untold.calls)).toHaveLength(1);
  });

  it("the Companion comment reads the same way (one reader, hasMarker)", () => {
    const gh = (thread: Pr[] | null) => ({
      rest: () => {
        if (!thread) throw new Error("502");
        return thread;
      },
    });
    const nodes = Array.from({ length: 50 }, () => ({ body: "x" }));
    const long = { number: 1, comments: { totalCount: 80, nodes } };
    const m = COMPANION_MARKER;
    expect(hasMarker(gh([{ body: `${m} hi` }]), "o/r", long, m, "t")).toBe(
      true
    );
    expect(hasMarker(gh([{ body: "no" }]), "o/r", long, m, "t")).toBe(false);
    expect(hasMarker(gh(null), "o/r", long, m, "t")).toBe(true);
    // a short thread is the listing: no read at all
    const short = { number: 1, comments: { totalCount: 50, nodes } };
    expect(hasMarker(gh(null), "o/r", short, m, "t")).toBe(false);
    expect(
      hasMarker(
        gh(null),
        "o/r",
        { number: 1, comments: { totalCount: 1, nodes: [{ body: m }] } },
        m,
        "t"
      )
    ).toBe(true);
  });

  it("a dry run writes no comment", async () => {
    const r = await bot(data(), { vars: { MERGE_BOT_DRY_RUN: "true" } });
    expect(comments(r.calls)).toHaveLength(0);
    expect(r.out).toContain("#1 WOULD be told");
  });

  it("the workflow gives it no new permission or secret, and the bot checks out the script", () => {
    const wf = readFileSync(
      join(REPO, ".github/workflows/merge-bot.yml"),
      "utf8"
    );
    expect(wf).toContain("scripts/ci/fix-names.mjs");
    expect(wf).not.toMatch(/issues: write/);
  });
});

// ── J. a queue failure is sorted first ──────────────────────────────────────
// Shapes read from real queue runs on 31 Dec 2026 (run ids beside each).
const step = (name: string, conclusion = "failure") => ({ name, conclusion });
const job = (id: number, name: string, steps: Pr[], over: Pr = {}) => ({
  id,
  name,
  conclusion: "failure",
  steps,
  ...over,
});
const failNote = (message: string) => ({
  annotation_level: "failure",
  message,
});
const JUDGE = "Test ratchet (all shards, against the known-red baseline)";
const CERTAIN =
  "certain red in this shard: apps/pod-admin/view.test.tsx: AssertionError: expected [] to deeply equal [ 1 ]";
const DOCKER_JOBS = [
  job(11, "Full suite (shard 1/12)", [step("Initialize containers")]),
  job(12, "Full suite", [step(JUDGE), step("Every shard job succeeded")]),
];
const RED_TEST_JOBS = [
  job(21, "Full suite (shard 1/12)", [
    step("Shard verdict (certain red only)"),
  ]),
  job(22, "Full suite (shard 2/12)", [step("Test (shard 2/12)", "cancelled")], {
    conclusion: "cancelled",
  }),
  job(23, "Full suite", [step(JUDGE), step("Every shard job succeeded")]),
];
const NOTES = {
  11: [failNote("Docker pull failed with exit code 1")],
  21: [failNote("Process completed with exit code 1."), failNote(CERTAIN)],
};

describe("merge-bot: why the queue failed a PR (scripts/ci/queue-failure.mjs)", () => {
  const sort = (jobs: Pr[], errors: Pr = {}, logs: Pr = {}) =>
    classifyRun(jobs, REQUIRED_CHECKS, (j: Pr) => ({
      errors: errors[j.id] ?? [],
      log: () => logs[j.id] ?? null,
    }));
  const layout = [
    job(1, "Full suite (shard 1/12)", [step("Monorepo layout + dependencies")]),
  ];
  const ratchet = [job(1, "Full suite", [step(JUDGE)])];
  const judgeLog = (reason: string) =>
    [
      "2026-12-30T07:49:00.1234567Z   [new-failure]",
      "2026-12-30T07:49:00.1234567Z   select:apps/pod-admin#shard3    67 files     0 red     810/810 tests passed",
      "2026-12-30T07:49:00.1234567Z       1 file(s) fail that are not in the baseline (failed twice).",
      "2026-12-30T07:49:00.1234567Z       scripts/ci/x.tripwire.test.ts",
      `2026-12-30T07:49:00.1234567Z         ↳ ${reason}`,
    ].join("\n");

  it.each([
    // 50214568678: Docker Hub refused the service image.
    ["a container that did not start", DOCKER_JOBS, NOTES, {}],
    // The shards' own Postgres steps (#3325), once that lands.
    [
      "a test database that did not start",
      [job(1, "Full suite (shard 1/12)", [step("Wait for the test database")])],
      { 1: ["the test database was not ready 5 min after the install"] },
      {},
    ],
    // 50368781220: every shard was green, the judge could not fetch the repo.
    [
      "a git checkout",
      [job(1, "Full suite", [step("Checkout Repository")])],
      { 1: [failNote("x").message] },
      {},
    ],
    // 50522525515
    [
      "an artifact upload",
      [
        job(1, "Full suite (shard 3/12)", [
          step("Upload this shard's reports"),
        ]),
      ],
      {},
      {},
    ],
    // 47117342155
    [
      "an npm download",
      layout,
      {},
      { 1: "npm error code EIDLETIMEOUT\nnpm error Idle timeout reached" },
    ],
    [
      "a lost runner",
      [job(1, "Release gate: lint", [])],
      { 1: ["The hosted runner lost communication with the server."] },
      {},
    ],
  ])("infrastructure: %s", (_n, jobs, errors, logs) => {
    expect(sort(jobs as Pr[], errors as Pr, logs as Pr)?.class).toBe("infra");
  });
  it.each([
    [
      "a certain red of a shard, its test named",
      RED_TEST_JOBS,
      { 21: [CERTAIN] },
      {},
      "apps/pod-admin/view.test.tsx",
    ],
    [
      "a typecheck",
      [
        job(1, "Release gate: typecheck, build, boot", [step("Typecheck")]),
        job(2, "Release gate", [step("Every Release gate job succeeded")]),
      ],
      { 1: ["Argument of type 'x' is not assignable"] },
      { 1: "src/x.ts(1,1): error TS2345" },
      "Typecheck: Argument of type",
    ],
    [
      "a test only the judge saw",
      ratchet,
      {},
      { 1: judgeLog("AssertionError: expected 1 to be 2") },
      "scripts/ci/x.tripwire.test.ts: AssertionError",
    ],
    [
      "a stale lockfile, though the log also names a download",
      layout,
      {},
      { 1: "ERR_PNPM_OUTDATED_LOCKFILE  Cannot install\nETIMEDOUT" },
      "ERR_PNPM_OUTDATED_LOCKFILE",
    ],
    [
      "one real red among infrastructure's",
      [...DOCKER_JOBS, ...RED_TEST_JOBS],
      { 21: [CERTAIN] },
      {},
      "view.test.tsx",
    ],
  ])("real: %s", (_n, jobs, errors, logs, says) => {
    const v = sort(jobs as Pr[], errors as Pr, logs as Pr);
    expect(v?.class).toBe("real");
    expect(v?.what).toContain(says);
  });
  it.each([
    [
      "an install that failed for no known cause",
      layout,
      { 1: "npm error 404" },
    ],
    ["an install whose log cannot be read", layout, {}],
    [
      "a download the tool tried again is not the cause",
      layout,
      {
        1: " WARN  GET https://x error (ETIMEDOUT). Will retry in 10 seconds.",
      },
    ],
    [
      "a judge that saw only a timeout",
      ratchet,
      { 1: judgeLog("Error: STACK_TRACE_ERROR") },
    ],
    [
      "a judge left without a cancelled shard's report",
      [
        ...ratchet,
        job(2, "Full suite (shard 1/2)", [], { conclusion: "cancelled" }),
      ],
      { 1: judgeLog("AssertionError: x") },
    ],
  ])("unknown, so handled as before: %s", (_n, jobs, logs) => {
    expect(sort(jobs as Pr[], {}, logs as Pr)?.class).toBe("unknown");
  });
  const typecheck = [
    job(1, "Release gate: typecheck, build, boot", [step("Typecheck")]),
  ];
  // #3297, run 53045579439: tsc out of heap, no TS error.
  it.each([
    ["exit 134", { 1: ["Process completed with exit code 134."] }, "x"],
    ["exit 137", { 1: ["Process completed with exit code 137."] }, "x"],
    ["exit 139 under pnpm", {}, " ELIFECYCLE  Exit status 139"],
    [
      "exit 134 under turbo",
      {},
      "command (/x) pnpm run typecheck exited (134)",
    ],
    [
      "heap OOM behind exit 1",
      { 1: ["Process completed with exit code 1."] },
      "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
    ],
    ["a full disk", {}, "Error: ENOSPC: No space left on device, write"],
    ["a log nobody could read", {}, null],
  ])("a code step that died is never real: %s", (_n, errors, log) => {
    const logs: Pr = log === null ? {} : { 1: log };
    expect(sort(typecheck, errors as Pr, logs)?.class).toBe("unknown");
  });
  it("a crash is not real behind a certain red, an install or the judge", () => {
    const oom = "JavaScript heap out of memory";
    expect(
      sort(RED_TEST_JOBS, { 21: [`certain red in this shard: a: ${oom}`] })
        ?.class
    ).toBe("unknown");
    expect(sort(layout, {}, { 1: `error TS2345\n${oom}` })?.class).toBe(
      "unknown"
    );
    expect(sort(ratchet, {}, { 1: judgeLog(`Error: ${oom}`) })?.class).toBe(
      "unknown"
    );
  });
  it.each([
    "Run actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
    "Run pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115",
    "Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    "Companion refs",
    "Control plane parity: pnpm store path",
    "Control plane parity: pnpm store cache",
    "A step added tomorrow",
  ])("a step no list names is never real: %s", (name) => {
    const jobs = [job(1, "Dependent repos typecheck", [step(name)])];
    expect(sort(jobs, {}, { 1: "boom" })?.class).toBe("unknown");
  });
  it("every step that alone means real is still a step of ci.yml", () => {
    const ci = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../.github/workflows/ci.yml"
      ),
      "utf8"
    );
    const names = new Set(
      [...ci.matchAll(/^ {6}- name: (.+)$/gm)].map((m) =>
        m[1].trim().replace(/^"(.*)"$/, "$1")
      )
    );
    expect([...CODE_STEPS].filter((s) => !names.has(s as string))).toEqual([]);
  });
  it("a step that timed out is unknown, never the machine's", () => {
    const jobs = [job(1, "Full suite (shard 1/4)", [step("Test (shard 1/4)")])];
    const note =
      "The action 'Test (shard 1/4)' has timed out after 45 minutes.";
    expect(sort(jobs, { 1: [note] })?.class).toBe("unknown");
  });
  it("a red job that is not a required check says nothing", () => {
    // "Targeted tests" is a ci.yml job no ruleset asks for.
    const other = job(9, "Targeted tests", [step("Verdict")]);
    expect(sort([other])).toBeNull();
    expect(sort([...DOCKER_JOBS, other])?.class).toBe("infra");
  });
  it("CI text in a comment is one line, with no mention, markup or command", () => {
    const text = shown("a\n/hold\n@someone <!-- x --> `y`");
    expect(text).not.toMatch(/[\n@<>`]/);
    expect(shown("x".repeat(900))).toHaveLength(200);
  });
});

describe("merge-bot: infrastructure does not count, a bounded number of times", () => {
  const f = (...classes: string[]) => classes.map((c) => ({ class: c }));
  it("counts real and unknown failures, not infrastructure's", () => {
    expect(countedFailures(f("infra", "infra", "real"))).toBe(1);
    expect(countedFailures(f("unknown", "real"))).toBe(2);
  });
  it("past the bound, infrastructure stops it too", () => {
    const n = MAX_INFRA_RETRIES_PER_HEAD;
    expect(countedFailures(f(...Array(n).fill("infra")))).toBe(0);
    expect(countedFailures(f(...Array(n + 1).fill("infra")))).toBe(
      MAX_QUEUE_FAILURES_PER_HEAD
    );
  });
});

describe(
  "merge-bot: a queue failure, end to end, through `gh api`",
  { timeout: 30_000 },
  () => {
    const minute = (m: number) =>
      `2026-10-29T10:${String(m).padStart(2, "0")}:00Z`;
    /** #7, green, that the queue removed at each minute; its runs began a minute before. */
    const failedAt = (minutes: number[], jobs: Pr[], over: Pr = {}): Pr => ({
      prs: [
        pr({
          number: 7,
          id: "PR_7",
          headRefOid: sha("7"),
          timelineItems: {
            nodes: minutes.map((m) => ({
              createdAt: minute(m),
              reason: "failed_checks",
            })),
          },
          ...over,
        }),
      ],
      checks: { [sha("7")]: greenOn(sha("7")) },
      pulls: { 7: { head: { sha: sha("7") }, draft: false } },
      queueRuns: minutes.map((m) => ({
        id: 900 + m,
        html_url: `https://github.com/${BACKEND}/actions/runs/${900 + m}`,
        head_branch: `gh-readonly-queue/main/pr-7-${sha("b")}`,
        head_sha: sha("c"),
        conclusion: "failure",
        created_at: minute(m - 1),
      })),
      jobs: Object.fromEntries(minutes.map((m) => [900 + m, jobs])),
      annotations: NOTES,
    });
    const comments = (calls: Call[]) =>
      calls
        .filter((c) => c.args[2] === "POST" && /comments$/.test(c.args[3]))
        .map((c) => JSON.parse(c.input).body as string);
    const drafts = (calls: Call[]) =>
      mutations(calls, "convertPullRequestToDraft");
    const DRAFT_NOTE = queueDraftMarker(sha("7"), 930);
    const told = (at: string, marker = DRAFT_NOTE) => ({
      comments: { nodes: [{ body: `${marker}\nx`, createdAt: at }] },
    });

    it("failed twice on infrastructure: let back in, no comment, no draft", async () => {
      const { r, calls, out } = await bot(failedAt([30, 50], DOCKER_JOBS));
      expect(r).toMatchObject({ code: 0, enqueued: [7], drafted: [] });
      expect(comments(calls)).toEqual([]);
      expect(drafts(calls)).toEqual([]);
      expect(out).toMatch(
        /on infrastructure .*Docker pull failed.*not counted/
      );
    });
    it("past the bound it stays out, and the comment blames the machines", async () => {
      const { r, calls } = await bot(failedAt([20, 30, 40, 50], DOCKER_JOBS));
      expect(r).toMatchObject({ enqueued: [], drafted: [] });
      expect(comments(calls)).toHaveLength(1);
      expect(comments(calls)[0]).toMatch(/on the machines, not on its code/);
    });
    it("one real failure: told first, then back to draft, and not queued", async () => {
      const { r, calls } = await bot(failedAt([30], RED_TEST_JOBS));
      expect(r).toMatchObject({ code: 0, enqueued: [], drafted: [7] });
      const [body] = comments(calls);
      expect(comments(calls)).toHaveLength(1);
      expect(body.startsWith(`${DRAFT_NOTE}\n`)).toBe(true);
      expect(body).toContain("apps/pod-admin/view.test.tsx");
      expect(body).toContain("actions/runs/930");
      expect(body).toContain(`Pod session: ${SID}`);
      // The pod ignores a draft's reds: the owner hears of it BEFORE.
      const writes = calls.filter(isWrite);
      expect(writes.map((c) => c.token)).toEqual(["bot-token", "bot-token"]);
      expect(writes[0].args[3]).toMatch(/issues\/7\/comments$/);
      expect(drafts([writes[1]])).toHaveLength(1);
    });
    it("no comment, no draft: a refused comment converts nothing, queues nothing, and turns the pass red", async () => {
      const { r, calls } = await bot({
        ...failedAt([30], RED_TEST_JOBS),
        refuseComment: true,
      });
      expect(r).toMatchObject({ code: 1, enqueued: [], drafted: [] });
      expect(drafts(calls)).toEqual([]);
    });
    it("a refused conversion is seen, and tried again without a second comment", async () => {
      const first = await bot({
        ...failedAt([30], RED_TEST_JOBS),
        refuseDraft: true,
      });
      expect(first.r).toMatchObject({ code: 1, enqueued: [], drafted: [] });
      expect(first.out).toMatch(/::error::#7 .*Resource not accessible/);
      const next = await bot(
        failedAt([30], RED_TEST_JOBS, told("2026-10-29T10:35:00Z"))
      );
      expect(next.r.drafted).toEqual([7]);
      expect(comments(next.calls)).toEqual([]);
    });
    it("marked ready after the failure: someone answered it, so it is queued again", async () => {
      const { r, calls } = await bot(
        failedAt([30], RED_TEST_JOBS, {
          readied: { nodes: [{ createdAt: minute(40) }] },
        })
      );
      expect(r).toMatchObject({ enqueued: [7], drafted: [] });
      expect(drafts(calls)).toEqual([]);
    });
    it.each([
      ["labelled security", labelled("security")],
      ["labelled hold", labelled("hold")],
      ["on /hold", { comments: { nodes: [holdComment("/hold", minute(40))] } }],
      ["a main-red fix", { headRefName: "fix/main-red-x" }],
      ["already a draft", { isDraft: true }],
    ])("never drafts or comments on a PR %s", async (_n, over) => {
      const { r, calls } = await bot(failedAt([30], RED_TEST_JOBS, over));
      expect(r.drafted).toEqual([]);
      expect(drafts(calls)).toEqual([]);
      expect(comments(calls)).toEqual([]);
    });
    it("drafts nothing and says nothing while main is red", async () => {
      const { r, calls } = await bot({
        ...failedAt([30], RED_TEST_JOBS),
        mainRuns: RED_MAIN,
      });
      expect(r.drafted).toEqual([]);
      expect(drafts(calls)).toEqual([]);
      expect(comments(calls)).toEqual([]);
    });
    it("a push since the listing leaves it alone", async () => {
      const { r } = await bot({
        ...failedAt([30], RED_TEST_JOBS),
        pulls: { 7: { head: { sha: sha("8") }, draft: false } },
      });
      expect(r.drafted).toEqual([]);
    });
    it("a red built on another entry that did not pass is not blamed on it (#3196 on #3190)", async () => {
      const data = failedAt([30], RED_TEST_JOBS);
      const ahead = { id: 1, head_sha: sha("b"), conclusion: "failure" };
      const blamed = await bot({
        ...data,
        queueRuns: [...data.queueRuns, { ...ahead, conclusion: "success" }],
      });
      expect(blamed.r.drafted).toEqual([7]);
      const { r } = await bot({
        ...data,
        queueRuns: [...data.queueRuns, ahead],
      });
      expect(r).toMatchObject({ enqueued: [7], drafted: [] });
    });
    it("an old failure moves nothing to draft", async () => {
      const { r } = await bot(failedAt([30], RED_TEST_JOBS), {
        now: Date.parse("2026-10-31T12:00:00Z"),
      });
      expect(r.drafted).toEqual([]);
    });
    it("a dry run says it and writes nothing", async () => {
      const { calls, out } = await bot(failedAt([30], RED_TEST_JOBS), {
        vars: { MERGE_BOT_DRY_RUN: "true" },
      });
      expect(calls.filter(isWrite)).toEqual([]);
      expect(out).toContain("#7 WOULD go back to draft");
    });
    it("the drafted PR is not swept as a 48 h stale draft, nor told a second time", () => {
      const old = pr({
        number: 7,
        headRefOid: sha("7"),
        isDraft: true,
        lastCommit: {
          nodes: [
            {
              commit: { oid: sha("7"), committedDate: "2026-10-20T00:00:00Z" },
            },
          ],
        },
        timelineItems: {
          nodes: [20, 30].map((m) => ({
            createdAt: minute(m),
            reason: "failed_checks",
          })),
        },
      });
      const sweep = (p: Pr, failures: number) =>
        sweepDecisions([p], NOW, {
          closeDrafts: true,
          queueFailed: {
            7: {
              head: sha("7"),
              failures,
              lastFailureAt: Date.parse(minute(30)),
            },
          },
        })[0].action;
      const drafted = { ...old, ...told("2026-10-29T10:35:00Z") };
      expect(sweep(old, 1)).toBe("close-draft");
      expect(sweep(drafted, 1)).toBe("none");
      expect(sweep(old, 2)).toBe("comment-queue-failed");
      expect(sweep(drafted, 2)).toBe("none");
    });
  }
);

// ── K. a /hold with a reason and an end ─────────────────────────────────────
describe("merge-bot: a /hold may say why and until when (K)", () => {
  const held = (body: string, at = "2026-10-29T10:30:00Z") =>
    holdComment(body, at);
  const withHolds = (...nodes: Pr[]) =>
    pr({ number: 7, id: "PR_7", headRefOid: sha("7"), comments: { nodes } });
  const settle = (p: Pr, pull: Pr | Error | null = null, now = NOW) =>
    settleHolds(
      {
        rest: () => {
          if (pull instanceof Error) throw pull;
          return pull;
        },
      },
      BACKEND,
      [p],
      "t",
      now
    );
  const MERGED = { merged: true, base: { ref: "main" } };

  it.each([
    ["/hold", {}],
    [" /hold ", {}],
    ["/hold: the founder reads it", { reason: "the founder reads it" }],
    ["/hold until #3258 merged", { pr: 3258 }],
    [
      "/hold until #3258 merged: same table",
      { pr: 3258, reason: "same table" },
    ],
    ["/hold until 2027-01-15", { time: Date.parse("2027-01-15T00:00Z") }],
    [
      "/hold until 2027-01-15T14:30Z: demo",
      { time: Date.parse("2027-01-15T14:30Z"), reason: "demo" },
    ],
    ["/hold until Alice is back", { unread: true }],
    ["/hold until 2027-99-99", { unread: true }],
    ["/holding", null],
    ["/hold this for me", null], // was never a hold: unchanged
    ["please do not /hold until #1 merged", null],
  ])("%s", (line, terms) => {
    expect(holdTerms(line)).toEqual(terms);
  });
  it("a bare /hold reads exactly as before, and nothing ends it", () => {
    const p = withHolds(held("/hold"));
    expect(settle(p, MERGED, NOW * 2)).toEqual([]);
    expect(holdOf(p)).toEqual({
      by: "Antoinesrvt",
      at: Date.parse("2026-10-29T10:30:00Z"),
    });
  });
  it("holds until the PR is merged into main; closed, elsewhere or unreadable keeps it", () => {
    const p = () => withHolds(held("/hold until #9 merged: same table"));
    expect(holdOf(p())).toMatchObject({ pr: 9, reason: "same table" });
    for (const pull of [
      { merged: false, base: { ref: "main" } },
      { merged: true, base: { ref: "stack" } },
      new Error("HTTP 502"),
      null,
    ]) {
      const q = p();
      expect(settle(q, pull)).toEqual([]);
      expect(holdOf(q)).not.toBeNull();
    }
    const q = p();
    expect(settle(q, MERGED)).toHaveLength(1);
    expect(holdOf(q)).toBeNull();
  });
  it("holds until its time, not a minute less", () => {
    const line = "/hold until 2026-10-29T12:00Z";
    const before = withHolds(held(line));
    expect(settle(before, null, NOW - 60_000)).toEqual([]);
    expect(holdOf(before)).not.toBeNull();
    const after = withHolds(held(line));
    expect(settle(after, null, NOW)).toHaveLength(1);
    expect(holdOf(after)).toBeNull();
  });
  it("an ended hold does not lift an earlier bare /hold", () => {
    const p = withHolds(
      held("/hold", "2026-10-29T10:00:00Z"),
      held("/hold until #9 merged")
    );
    settle(p, MERGED);
    expect(holdOf(p)).toEqual({
      by: "Antoinesrvt",
      at: Date.parse("2026-10-29T10:00:00Z"),
    });
  });
  it("an end nobody can read holds, and the reason says how to write one", () => {
    const p = withHolds(held("/hold until Alice is back"));
    expect(settle(p, MERGED, NOW * 2)).toEqual([]);
    expect(decide(p).reasons.join()).toMatch(/its end was not understood/);
  });
  it("end to end: held while #9 is open, queued and told once when it is merged", async () => {
    const data = (over: Pr = {}, more: Pr[] = []) => ({
      prs: [withHolds(held("/hold until #9 merged: same table"), ...more)],
      checks: { [sha("7")]: greenOn(sha("7")) },
      ...over,
    });
    const posts = (calls: Call[]) =>
      calls.filter((c) => c.args[2] === "POST" && /comments$/.test(c.args[3]));
    const waiting = await bot(data({ pulls: { 9: { merged: false } } }));
    expect(waiting.r.enqueued).toEqual([]);
    expect(waiting.out).toMatch(/until #9 is merged: same table/);
    const done = await bot(data({ pulls: { 9: MERGED } }));
    expect(done.r.enqueued).toEqual([7]);
    expect(posts(done.calls)).toHaveLength(1);
    const body = JSON.parse(posts(done.calls)[0].input).body as string;
    expect(body).toMatch(/ended by itself: #9 is merged/);
    const again = await bot(
      data({ pulls: { 9: MERGED } }, [
        { body, createdAt: "2026-10-29T11:00:00Z" },
      ])
    );
    expect(again.r.enqueued).toEqual([7]);
    expect(posts(again.calls)).toEqual([]);
  });
  it("end to end: it takes a queued PR out, and an ended one takes nothing out", async () => {
    const data = (merged: boolean) => ({
      prs: [
        {
          ...withHolds(held("/hold until #9 merged")),
          isInMergeQueue: true,
        },
      ],
      pulls: { 9: { ...MERGED, merged } },
    });
    expect((await bot(data(false))).r.dequeued).toEqual([7]);
    expect((await bot(data(true))).r.dequeued).toEqual([]);
  });
});

// ── L. two PRs on the same files ────────────────────────────────────────────
describe("merge-bot: a PR that changes a queued PR's files is told once (L)", () => {
  const FILE = "packages/api/src/shared.ts";
  const on = (n: number, over: Pr = {}, path = FILE) =>
    pr({
      number: n,
      id: `PR_${n}`,
      headRefOid: sha(String(n)),
      files: { nodes: [{ path }] },
      ...over,
    });
  const queuedAt = (at: string) => ({
    isInMergeQueue: true,
    enqueues: { nodes: [enqueuedBy("Antoinesrvt", at)] },
  });
  const pairs = (prs: Pr[], queued: number[]) =>
    sameFiles(
      prs,
      queued,
      new Map(prs.map((p) => [p.number, p.files.nodes.map((f: Pr) => f.path)]))
    ).map((x: Pr) => [x.pr.number, x.other]);

  it("tells the ready PR, not the queued one; of two queued, the later", () => {
    const first = on(2, queuedAt("2026-10-29T10:00:00Z"));
    expect(pairs([on(1), first], [2])).toEqual([[1, 2]]);
    const later = on(1, queuedAt("2026-10-29T11:00:00Z"));
    expect(pairs([later, first], [2, 1])).toEqual([[1, 2]]);
  });
  it.each([
    ["other files", on(1, {}, "packages/api/src/other.ts")],
    ["a draft", on(1, { isDraft: true })],
    ["a conflict", on(1, { mergeable: "CONFLICTING" })],
    [
      "a held PR",
      on(1, {
        comments: { nodes: [holdComment("/hold", "2026-10-29T10:00:00Z")] },
      }),
    ],
    ["a stack that says so", on(1, { body: "Depends-On: #2" })],
    [
      "a stack that shares a commit",
      on(1, { commits: { nodes: [{ commit: { oid: "own-2" } }] } }),
    ],
  ])("says nothing for %s", (_n, p) => {
    expect(pairs([p as Pr, on(2, { isInMergeQueue: true })], [2])).toEqual([]);
  });
  it("a file every PR regenerates does not count", () => {
    const lock = "pnpm-lock.yaml";
    expect(
      pairs([on(1, {}, lock), on(2, { isInMergeQueue: true }, lock)], [2])
    ).toEqual([]);
  });
  it("end to end: one comment, and the PR is still enqueued (a warning, never a gate)", async () => {
    const data = (over: Pr = {}) => ({
      prs: [on(1, over), on(2, queuedAt("2026-10-29T10:00:00Z"))],
      checks: { [sha("1")]: greenOn(sha("1")) },
    });
    const posts = (calls: Call[]) =>
      calls.filter((c) => c.args[2] === "POST" && /comments$/.test(c.args[3]));
    const { r, calls } = await bot(data());
    expect(r).toMatchObject({ code: 0, enqueued: [1], sameFiles: [1] });
    expect(posts(calls)).toHaveLength(1);
    const body = JSON.parse(posts(calls)[0].input).body as string;
    expect(body).toContain("#2 is in the merge queue");
    expect(body).toContain(FILE);
    const again = await bot(data({ comments: { nodes: [{ body }] } }));
    expect(posts(again.calls)).toEqual([]);
    const dry = await bot(data(), { vars: { MERGE_BOT_DRY_RUN: "true" } });
    expect(dry.calls.filter(isWrite)).toEqual([]);
    expect(dry.out).toContain("#1 WOULD be told it changes the same files");
  });
});
