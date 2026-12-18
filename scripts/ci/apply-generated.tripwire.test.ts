/**
 * The generated-files bot (founder, 18 Dec 2026; scripts/ci/apply-generated.mjs,
 * .github/workflows/apply-generated.yml). Pinned here:
 *   1. decide: only a red pull_request run of an open same-repo PR based on
 *      main, whose head is still the sha CI judged; never a fork, main, a
 *      negctl/* or merge-queue branch; never on the bot's own commit, at most
 *      MAX_BOT_COMMITS per PR; only when a known artifact was handed back;
 *   2. stage, run for REAL (the script, a local bare repo as origin, a fake
 *      `gh`): an artifact file never reaches a working tree, so a branch
 *      symlink (a destination file or directory) or a symlink in the
 *      artifact cannot write through; only allowlisted paths, never the
 *      token-budget baseline, a lease rejection is a quiet exit 5, the push
 *      token reaches git fetch and git push only; a draft PR is skipped;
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
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  ARTIFACTS,
  MAX_BOT_COMMITS,
  MAX_FILE_BYTES,
  REFERENCE_DIR,
  TRAILER,
  decide,
  isAllowedPath,
  isBotCommit,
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
const ref = (name: string) => `${REFERENCE_DIR}/${name}`;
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

describe("stagedRefusals: what a bot commit may hold", () => {
  const size = () => 10;
  const entry = (path: string, over: Obj = {}) => ({
    path,
    status: "M",
    dstMode: "100644",
    ...over,
  });

  it("the three allowlisted kinds pass", () => {
    for (const p of [API, MANIFEST, ref("a.json"), ref("b.md")])
      expect(isAllowedPath(p), p).toBe(true);
    expect(
      stagedRefusals([entry(API), entry(ref("x.json"), { status: "A" })], size)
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
      ref("sub/x.json"),
      ref(".hidden.json"),
      ref("x.sh"),
      ref("../../package.json"),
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
});

// The real script, run end to end against a local bare repo as origin, a fake
// `gh` on PATH (the PR, the run, the artifacts), and a clone that holds NO
// working tree: what is checked is what reached origin.
describe("stage: the real script, a symlink never writes through", () => {
  const SCRIPT = join(REPO, "scripts/ci/apply-ci-artifacts.sh");
  const IDENT = [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "-c",
    "commit.gpgsign=false",
  ];
  const git = (cwd: string, ...a: string[]) =>
    spawnSync("git", ["-C", cwd, ...IDENT, ...a], { encoding: "utf8" });
  const FAKE_GH = `#!/usr/bin/env bash
env >> "$FAKE_ENV_LOG"
case "$1 $2" in
  "pr view") echo "feat/x $FAKE_SHA" ;;
  "run view") echo completed ;;
  "run download")
    while [ $# -gt 0 ]; do case "$1" in -n) name="$2";; -D) dir="$2";; esac; shift; done
    cp -PR "$FAKE_ART_ROOT/$name/." "$dir"
    if [ -n "\${FAKE_ON_DOWNLOAD:-}" ]; then eval "$FAKE_ON_DOWNLOAD"; fi ;;
  api*) printf '%s\\n' $FAKE_ARTS ;;
  *) echo "fake gh: unexpected $*" >&2; exit 9 ;;
esac
`;

  const made: string[] = [];
  afterAll(() => {
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });

  type World = {
    base: string;
    origin: string;
    seed: string;
    root: string;
    sha: string;
    tip: () => string;
    show: (path: string) => string;
    art: (name: string, files: Record<string, string | null>) => string;
    runScript: (
      arts: string[],
      env?: Record<string, string>
    ) => SpawnSyncReturns<string>;
  };

  /** A branch feat/x on origin whose seed content `prep` writes. */
  const world = (prep: (seed: string) => void = () => {}): World => {
    const base = mkdtempSync(join(tmpdir(), "apply-generated-w-"));
    made.push(base);
    const origin = join(base, "origin.git");
    const seed = join(base, "seed");
    const root = join(base, "root");
    mkdirSync(join(base, "bin"));
    writeFileSync(join(base, "bin/gh"), FAKE_GH, { mode: 0o755 });
    expect(spawnSync("git", ["init", "-q", "--bare", origin]).status).toBe(0);
    mkdirSync(seed);
    git(seed, "init", "-q");
    git(seed, "checkout", "-q", "-b", "feat/x");
    mkdirSync(join(seed, "packages/api-types/src"), { recursive: true });
    mkdirSync(join(seed, "scripts/ci"), { recursive: true });
    writeFileSync(join(seed, "scripts/ci/canary.txt"), "intact\n");
    writeFileSync(join(seed, API), "old\n");
    prep(seed);
    git(seed, "add", "-A");
    expect(git(seed, "commit", "-q", "-m", "base").status).toBe(0);
    git(seed, "remote", "add", "origin", origin);
    expect(git(seed, "push", "-q", "origin", "feat/x").status).toBe(0);
    mkdirSync(root);
    git(root, "init", "-q");
    git(root, "remote", "add", "origin", origin);
    const sha = git(seed, "rev-parse", "HEAD").stdout.trim();
    const tip = () =>
      git(origin, "rev-parse", "refs/heads/feat/x").stdout.trim();
    return {
      base,
      origin,
      seed,
      root,
      sha,
      tip,
      show: (p) => git(origin, "show", `feat/x:${p}`).stdout,
      art: (name, files) => {
        const d = join(base, "art", name);
        mkdirSync(d, { recursive: true });
        for (const [f, body] of Object.entries(files)) {
          mkdirSync(join(d, f, ".."), { recursive: true });
          if (body === null) symlinkSync("/etc/passwd", join(d, f));
          else writeFileSync(join(d, f), body);
        }
        return d;
      },
      runScript: (arts, env = {}) =>
        spawnSync("bash", [SCRIPT, "42"], {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${join(base, "bin")}:${process.env.PATH}`,
            FAKE_SHA: sha,
            FAKE_ARTS: arts.join(" "),
            FAKE_ART_ROOT: join(base, "art"),
            FAKE_ENV_LOG: join(base, "env.log"),
            FAKE_SEED: seed,
            EXPECTED_SHA: sha,
            CI_RUN_ID: "77",
            APPLIED_BY_BOT: "1",
            REPO: "x/y",
            GIT_AUTHOR_NAME: "bot",
            GIT_AUTHOR_EMAIL: "bot@t",
            GIT_COMMITTER_NAME: "bot",
            GIT_COMMITTER_EMAIL: "bot@t",
            ...env,
          },
        }),
    };
  };

  it("a regular destination: ONE commit on the judged head, the baseline never, no working tree written", () => {
    const w = world((s) => {
      mkdirSync(join(s, REFERENCE_DIR), { recursive: true });
      writeFileSync(join(s, ref("a.json")), "old\n");
    });
    w.art("reference-docs", { "a.json": "new\n", "b.md": "# b\n" });
    w.art("generated-api-types", { "out/generated.d.ts": "new types\n" });
    w.art("mcp-generated", {
      "mcp-tools.manifest.json": "{}\n",
      "token-budget.baseline.json": '{"grown":true}\n',
    });
    const r = w.runScript([
      "reference-docs",
      "generated-api-types",
      "mcp-generated",
    ]);
    expect(r.stderr, String(r.stdout)).toBe("");
    expect(r.status).toBe(0);
    expect(w.tip()).not.toBe(w.sha);
    expect(git(w.origin, "rev-parse", "feat/x^").stdout.trim()).toBe(w.sha);
    expect(w.show(ref("a.json"))).toBe("new\n");
    expect(w.show(ref("b.md"))).toBe("# b\n");
    expect(w.show(API)).toBe("new types\n");
    expect(w.show(MANIFEST)).toBe("{}\n");
    expect(w.show(BASELINE)).toBe("");
    expect(
      git(w.origin, "log", "-1", "--format=%B", "feat/x").stdout
    ).toContain(TRAILER);
    // Nothing from the artifact was written into the working tree.
    expect(readdirSync(w.root)).toEqual([".git"]);
  });

  it("an artifact that changes nothing pushes nothing", () => {
    const w = world();
    w.art("generated-api-types", { "generated.d.ts": "old\n" });
    const r = w.runScript(["generated-api-types"]);
    expect(r.status, String(r.stderr)).toBe(0);
    expect(r.stdout).toContain("change nothing");
    expect(w.tip()).toBe(w.sha);
  });

  it("a destination file that is a SYMLINK in the branch: refused, origin untouched", () => {
    const w = world((s) => {
      mkdirSync(join(s, REFERENCE_DIR), { recursive: true });
      symlinkSync("../../scripts/ci/canary.txt", join(s, ref("a.json")));
    });
    w.art("reference-docs", { "a.json": "owned\n" });
    const r = w.runScript(["reference-docs"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("mode 120000");
    expect(w.tip()).toBe(w.sha);
    expect(w.show("scripts/ci/canary.txt")).toBe("intact\n");
  });

  it("a destination DIRECTORY that is a symlink in the branch: refused, origin untouched", () => {
    const w = world((s) => {
      mkdirSync(join(s, "docs"), { recursive: true });
      symlinkSync("../scripts/ci", join(s, REFERENCE_DIR));
    });
    w.art("reference-docs", { "apply-generated.json": "owned\n" });
    const r = w.runScript(["reference-docs"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("a directory is required");
    expect(w.tip()).toBe(w.sha);
  });

  it("a symlink INSIDE the artifact: refused", () => {
    for (const [name, files] of [
      ["reference-docs", { "a.json": "ok\n", "link.json": null }],
      ["generated-api-types", { "generated.d.ts": null }],
    ] as const) {
      const w = world();
      w.art(name, files);
      const r = w.runScript([name]);
      expect(r.status, name).toBe(1);
      expect(r.stderr).toContain("a symlink in the artifact");
      expect(w.tip()).toBe(w.sha);
    }
  });

  it("an off-allowlist or nested path refuses the WHOLE run, the good files too", () => {
    for (const bad of ["x.sh", "sub/y.json", ".hidden.json"]) {
      const w = world();
      w.art("reference-docs", { "a.json": "ok\n", [bad]: "bad\n" });
      const r = w.runScript(["reference-docs"]);
      expect(r.status, bad).toBe(1);
      expect(r.stderr).toContain("not an allowed path");
      expect(w.tip(), bad).toBe(w.sha);
    }
  });

  it("only the three known artifacts are fetched", () => {
    const w = world();
    w.art("generated-api-types", { "generated.d.ts": "new\n" });
    const r = w.runScript(["generated-api-types", "shard-timings"]);
    // shard-timings is not fetched at all; the known one is applied.
    expect(r.status, String(r.stderr)).toBe(0);
    expect(w.show(API)).toBe("new\n");
  });

  it("the author pushes while the bot works: the lease rejects, exit 5, the author's commit stays", () => {
    const w = world();
    w.art("generated-api-types", { "generated.d.ts": "new\n" });
    const author =
      `git -C "$FAKE_SEED" ${IDENT.join(" ")} commit --allow-empty -q -m author` +
      ` && git -C "$FAKE_SEED" push -q origin feat/x`;
    const r = w.runScript(["generated-api-types"], {
      FAKE_ON_DOWNLOAD: author,
    });
    expect(r.status, String(r.stderr)).toBe(5);
    expect(r.stdout).toContain("nothing pushed");
    expect(w.tip()).toBe(git(w.seed, "rev-parse", "HEAD").stdout.trim());
    expect(git(w.origin, "log", "-1", "--format=%s", "feat/x").stdout).toBe(
      "author\n"
    );
  });

  it("the push token reaches no command but git fetch and git push", () => {
    const w = world();
    w.art("generated-api-types", { "generated.d.ts": "new\n" });
    const r = w.runScript(["generated-api-types"], {
      PUSH_TOKEN: "s3cr3t-push-token-value",
    });
    expect(r.status, String(r.stderr)).toBe(0);
    const log = readFileSync(join(w.base, "env.log"), "utf8");
    expect(log).toContain("FAKE_SHA="); // gh ran, and its env was recorded
    expect(log).not.toContain("s3cr3t-push-token-value");
    expect(log).not.toContain("PUSH_TOKEN");
    expect(log).not.toContain(
      Buffer.from("x-access-token:s3cr3t-push-token-value").toString("base64")
    );
  });
});

describe("decide: a draft PR is left alone", () => {
  it("a draft: no apply (agents push to drafts; a bot commit breaks their next push)", () => {
    const d = ok({ pr: pr({ draft: true }) });
    expect(d.apply).toBe(false);
    expect(d.reasons.join()).toMatch(/draft/);
    expect(ok({ pr: pr({ draft: false }) }).apply).toBe(true);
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
    const check = SH.indexOf('node "$GUARD" stage');
    const commit = SH.indexOf("commit-tree");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(commit);
    // Main's copy of the guard, and nothing written into a working tree.
    expect(SH).toContain(
      'GUARD="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)'
    );
    const code = SH.split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    expect(code).not.toMatch(
      /\bcp -|git (checkout|worktree|add|apply)\b|sparse-checkout/
    );
    // The token is taken out of the environment before anything else runs.
    expect(code.indexOf("unset PUSH_TOKEN")).toBeGreaterThan(0);
    expect(code.indexOf("unset PUSH_TOKEN")).toBeLessThan(
      code.indexOf("gh pr view")
    );
    expect(WF).not.toContain("GIT_CONFIG_VALUE");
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
