/**
 * The generated-files bot (founder, 18 Dec 2026; scripts/ci/apply-generated.mjs,
 * .github/workflows/apply-generated.yml). Pinned here:
 *   1. decide: only a red pull_request run of an open same-repo PR based on
 *      main, whose head is still the sha CI judged; never a fork, main, a
 *      negctl/* or merge-queue branch; never on the bot's own commit, at most
 *      MAX_BOT_COMMITS per PR; only when a known artifact was handed back;
 *   2. check-staged: only the allowlisted paths, never the token-budget
 *      baseline, only added/modified regular files under the size cap, read
 *      from REAL `git diff --cached --raw -z` output;
 *   3. the wiring, read from the workflow and the script text: the trailer
 *      the loop guard reads is the one the script writes, the push is a
 *      compare-and-swap on the judged sha, the allowlist check runs before
 *      the commit, the app token is contents-only from environment ci-bots,
 *      every action is pinned, and no event value is expanded into a shell.
 * NOT COVERED: a real run (the app token's push starting CI, GitHub accepting
 * the push on a PR branch, the artifact download): NEEDS-DOGFOOD on the first
 * red PR.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ARTIFACTS,
  MAX_BOT_COMMITS,
  MAX_FILE_BYTES,
  TRAILER,
  decide,
  isAllowedPath,
  isBotCommit,
  parseRaw,
  stagedRefusals,
} from "./apply-generated.mjs";

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const WF = readFileSync(
  join(REPO, ".github/workflows/apply-generated.yml"),
  "utf8"
);
const SH = readFileSync(join(REPO, "scripts/ci/apply-ci-artifacts.sh"), "utf8");
const CI = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");

const SELF = "Synap-core/backend";
const SHA = "a".repeat(40);
const API = "packages/api-types/src/generated.d.ts";
const MANIFEST = "packages/api/src/routers/mcp/tools/mcp-tools.manifest.json";
const BASELINE =
  "packages/api/src/routers/mcp/tools/token-budget.baseline.json";

type Obj = Record<string, unknown>;
const run = (over: Obj = {}) => ({
  id: 9001,
  event: "pull_request",
  conclusion: "failure",
  head_branch: "feat/x",
  head_sha: SHA,
  head_repository: { full_name: SELF },
  head_commit: { message: "feat: x" },
  pull_requests: [{ number: 42 }],
  ...over,
});
const pr = (over: Obj = {}) => ({
  number: 42,
  state: "open",
  base: { ref: "main" },
  head: { ref: "feat/x", sha: SHA, repo: { full_name: SELF } },
  ...over,
});
const arts = [{ name: "generated-api-types", expired: false }];
const ok = (o: Obj = {}) =>
  decide({
    run: run(),
    repo: SELF,
    pr: pr(),
    messages: [],
    artifacts: arts,
    ...o,
  });

describe("decide: when the bot applies a run's artifacts", () => {
  it("a red PR run with a handed-back artifact: apply", () => {
    const d = ok();
    expect(d.reasons).toEqual([]);
    expect(d.apply).toBe(true);
    expect(d).toMatchObject({ pr: 42, sha: SHA, runId: 9001 });
    expect(d.artifacts).toEqual(["generated-api-types"]);
  });

  it("only a failed pull_request run (a green PR may be in the merge queue)", () => {
    for (const c of ["success", "cancelled", "skipped", null])
      expect(ok({ run: run({ conclusion: c }) }).apply, String(c)).toBe(false);
    for (const e of ["push", "merge_group", "workflow_dispatch"])
      expect(ok({ run: run({ event: e }) }).apply, e).toBe(false);
  });

  it("never a fork: the run's head repository or the PR's head", () => {
    const fork = { full_name: "someone/backend" };
    expect(ok({ run: run({ head_repository: fork }) }).reasons).toContain(
      "from a fork"
    );
    const d = ok({ pr: pr({ head: { ref: "feat/x", sha: SHA, repo: fork } }) });
    expect(d.apply).toBe(false);
    expect(d.reasons).toContain("PR head from a fork");
    // A fork's run lists no PR: nothing to apply to.
    expect(ok({ run: run({ pull_requests: [] }), pr: null }).apply).toBe(false);
  });

  it("never main, a negctl/* branch or a merge-queue branch", () => {
    for (const b of [
      "main",
      "negctl/x",
      "gh-readonly-queue/main/pr-1-abc",
      "",
    ]) {
      const d = ok({
        run: run({ head_branch: b }),
        pr: pr({ head: { ref: b, sha: SHA, repo: { full_name: SELF } } }),
      });
      expect(d.apply, b).toBe(false);
    }
    expect(ok({ run: run({ head_branch: "negctl/x" }) }).reasons).toContain(
      "negctl branch"
    );
  });

  it("only an open PR based on main", () => {
    expect(ok({ pr: pr({ state: "closed" }) }).apply).toBe(false);
    expect(ok({ pr: pr({ base: { ref: "feat/stack" } }) }).apply).toBe(false);
    expect(ok({ pr: null }).apply).toBe(false);
  });

  it("only while the head is the sha CI judged", () => {
    const moved = pr({
      head: { ref: "feat/x", sha: "b".repeat(40), repo: { full_name: SELF } },
    });
    const d = ok({ pr: moved });
    expect(d.apply).toBe(false);
    expect(d.reasons).toContain("head moved since CI judged it");
    expect(ok({ run: run({ head_sha: "nope" }) }).apply).toBe(false);
  });

  it("loop guard: never on its own commit, at most MAX_BOT_COMMITS per PR", () => {
    const mine = `chore: regenerate\n\n${TRAILER} (CI run 1)`;
    expect(isBotCommit(mine)).toBe(true);
    expect(isBotCommit("Merge branch 'main' into feat/x")).toBe(false);
    expect(ok({ run: run({ head_commit: { message: mine } }) }).apply).toBe(
      false
    );
    expect(MAX_BOT_COMMITS).toBe(2);
    expect(ok({ messages: [mine] }).apply).toBe(true);
    expect(ok({ messages: [mine, "x", mine] }).apply).toBe(false);
  });

  it("only known, unexpired artifacts; none: nothing to do", () => {
    expect(ok({ artifacts: [] }).apply).toBe(false);
    expect(
      ok({ artifacts: [{ name: "generated-api-types", expired: true }] }).apply
    ).toBe(false);
    expect(
      ok({ artifacts: [{ name: "shard-timings", expired: false }] }).apply
    ).toBe(false);
    const all = ARTIFACTS.map((name) => ({ name, expired: false }));
    expect(ok({ artifacts: all }).artifacts).toEqual([...ARTIFACTS].sort());
  });
});

describe("check-staged: what a bot commit may hold", () => {
  const size = () => 10;
  const entry = (path: string, over: Obj = {}) => ({
    path,
    status: "M",
    dstMode: "100644",
    ...over,
  });

  it("the three allowlisted kinds pass", () => {
    for (const p of [
      API,
      MANIFEST,
      "docs/reference/hub-openapi.json",
      "docs/reference/events.md",
    ])
      expect(isAllowedPath(p), p).toBe(true);
    expect(
      stagedRefusals(
        [entry(API), entry("docs/reference/x.json", { status: "A" })],
        size
      )
    ).toEqual([]);
  });

  it("NEVER the token-budget baseline, whatever the artifact holds", () => {
    expect(isAllowedPath(BASELINE)).toBe(false);
    const r = stagedRefusals([entry(BASELINE)], size);
    expect(r.join()).toMatch(/never applied/);
  });

  it("nothing else: source, workflows, nested or hidden reference files, traversal", () => {
    for (const p of [
      "packages/api/src/index.ts",
      ".github/workflows/ci.yml",
      "docs/reference/sub/x.json",
      "docs/reference/.hidden.json",
      "docs/reference/x.sh",
      "docs/reference/../../package.json",
      "packages/api-types/src/generated.d.ts.bak",
    ])
      expect(isAllowedPath(p), p).toBe(false);
  });

  it("only an added or modified regular file under the cap", () => {
    expect(
      stagedRefusals([entry(API, { dstMode: "120000" })], size)
    ).toHaveLength(1);
    expect(
      stagedRefusals([entry(API, { dstMode: "100755" })], size)
    ).toHaveLength(1);
    expect(
      stagedRefusals([entry(API, { dstMode: "160000" })], size)
    ).toHaveLength(1);
    expect(
      stagedRefusals([entry(API, { status: "D", dstMode: "000000" })], size)
        .length
    ).toBeGreaterThan(0);
    expect(stagedRefusals([entry(API)], () => null)).toHaveLength(1);
    expect(stagedRefusals([entry(API)], () => MAX_FILE_BYTES + 1)).toHaveLength(
      1
    );
    expect(stagedRefusals([], size)).toEqual(["nothing staged"]);
  });

  it("reads REAL `git diff --cached --raw -z` output (and refuses a symlink)", () => {
    const dir = mkdtempSync(join(tmpdir(), "apply-generated-"));
    const git = (...a: string[]) =>
      spawnSync(
        "git",
        [
          "-C",
          dir,
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "-c",
          "commit.gpgsign=false",
          ...a,
        ],
        {
          encoding: "utf8",
        }
      );
    expect(git("init", "-q").status).toBe(0);
    mkdirSync(join(dir, "packages/api-types/src"), { recursive: true });
    mkdirSync(join(dir, "docs/reference"), { recursive: true });
    writeFileSync(join(dir, API), "old\n");
    git("add", "-A");
    expect(git("commit", "-q", "-m", "base").status).toBe(0);
    writeFileSync(join(dir, API), "new\n");
    writeFileSync(join(dir, "docs/reference/events.json"), "{}\n");
    symlinkSync("/etc/passwd", join(dir, "docs/reference/link.json"));
    git("add", "-A");
    const raw = git("diff", "--cached", "--raw", "-z", "--no-renames").stdout;
    const entries = parseRaw(raw);
    expect(
      entries.map((e) => `${e.status} ${e.dstMode} ${e.path}`).sort()
    ).toEqual([
      `A 100644 docs/reference/events.json`,
      `A 120000 docs/reference/link.json`,
      `M 100644 ${API}`,
    ]);
    // Through the CLI, as the script pipes it (cwd = the worktree).
    const cli = (input: string) =>
      spawnSync(
        "node",
        [join(REPO, "scripts/ci/apply-generated.mjs"), "check-staged"],
        {
          cwd: dir,
          input,
          encoding: "utf8",
        }
      );
    const refused = cli(raw);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("docs/reference/link.json: mode 120000");
    git("rm", "-q", "--cached", "docs/reference/link.json");
    const passed = cli(
      git("diff", "--cached", "--raw", "-z", "--no-renames").stdout
    );
    expect(passed.stderr).toBe("");
    expect(passed.status).toBe(0);
  });
});

describe("the wiring (apply-generated.yml and apply-ci-artifacts.sh)", () => {
  it("the trailer the script writes is the one the loop guard reads", () => {
    const line = /^Applied-by: apply-generated \(CI run \$RUN\)"; fi$/m.exec(
      SH
    )?.[0];
    expect(line).toBeTruthy();
    expect(isBotCommit("x\n\nApplied-by: apply-generated (CI run 7)")).toBe(
      true
    );
    expect(SH).toContain(TRAILER);
  });

  it("the script checks the judged head, checks the allowlist before the commit, and pushes with a lease", () => {
    expect(SH).toMatch(
      /EXPECTED_SHA:-\}" \] && \[ "\$SHA" != "\$EXPECTED_SHA" \]/
    );
    expect(SH).toContain('[ "$(git rev-parse FETCH_HEAD)" = "$SHA" ]');
    const check = SH.indexOf('apply-generated.mjs" check-staged');
    const commit = SH.indexOf("commit -q -m");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(commit);
    expect(SH).toContain(
      'push -q --force-with-lease="refs/heads/$BRANCH:$SHA"'
    );
    expect(
      spawnSync("bash", ["-n", join(REPO, "scripts/ci/apply-ci-artifacts.sh")])
        .status
    ).toBe(0);
  });

  it("runs after CI, never for main, negctl/* or the merge queue", () => {
    expect(WF).toMatch(
      /workflow_run:\n\s+workflows: \[CI\]\n\s+types: \[completed\]/
    );
    for (const b of ['"main"', '"gh-readonly-queue/**"', '"negctl/**"'])
      expect(WF).toContain(`      - ${b}\n`);
    expect(WF).toContain("github.event.workflow_run.conclusion == 'failure'");
    expect(WF).toContain(
      "github.event.workflow_run.head_repository.full_name == github.repository"
    );
    expect(WF).toContain("run: node scripts/ci/apply-generated.mjs decide");
  });

  it("least privilege: reads for the job, a contents-only app token from ci-bots", () => {
    expect(WF).toMatch(/^permissions: \{\}$/m);
    expect(WF).toMatch(/^ {4}environment: ci-bots$/m);
    const perms = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(WF)?.[1] ?? "";
    const granted = [...perms.matchAll(/^ {6}([\w-]+): (\w+)$/gm)].map(
      (m) => `${m[1]}: ${m[2]}`
    );
    expect(granted.sort()).toEqual([
      "actions: read",
      "contents: read",
      "pull-requests: read",
    ]);
    const mint = WF.slice(WF.indexOf("create-github-app-token"));
    const mintWith = mint.slice(0, mint.indexOf("\n      - name:"));
    expect(
      [...mintWith.matchAll(/permission-([\w-]+): (\w+)/g)].map(
        (m) => `${m[1]}: ${m[2]}`
      )
    ).toEqual(["contents: write"]);
    expect(mintWith).toContain("repositories: backend");
    expect(WF).toContain("persist-credentials: false");
  });

  it("every action is pinned to a full sha", () => {
    const uses = [...WF.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const u of uses) expect(/@[0-9a-f]{40}$/.test(u), u).toBe(true);
  });

  it("no expression is expanded inside a shell script (values go through env)", () => {
    const runs = [
      ...WF.matchAll(/^ {8}run: \|\n((?: {10}.*\n|\n)+)|^ {8}run: (.+)$/gm),
    ].map((m) => m[1] ?? m[2]);
    expect(runs.length).toBeGreaterThanOrEqual(3);
    for (const r of runs) expect(r).not.toContain("${{");
  });

  it("ci.yml still uploads the three artifacts the bot applies (names as uploaded)", () => {
    for (const a of ARTIFACTS)
      expect(CI).toMatch(new RegExp(`\\n\\s+name: ${a}\\n`));
  });
});
