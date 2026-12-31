/**
 * The merge queue's tests run before a draft's (scripts/ci/queue-first.mjs;
 * founder, 2026-12-31). Pinned here:
 *   1. the hold: only a queue read that succeeded and has an entry holds;
 *   2. the release: which runs are started again, and why the others are not;
 *   3. ci.yml and draft-tests.yml: only a draft waits, only after its marker
 *      was uploaded, before its jobs take a runner, and a job skipped that way
 *      never carries a required check's name (a skipped job counts as passed).
 * The bot's pass that calls the release: merge-bot.tripwire.test.ts (H).
 * NOT COVERED: GitHub's own evaluation of the `if:` and `name:` expressions
 * (read as text). Seen on backend#3236, run 52876220577: a waiting draft ran
 * "What changed" and Preflight only, and GitHub reported each renamed job
 * under its `name:` expression's own text, unevaluated.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  HELD_ARTIFACT,
  HELD_WORKFLOWS,
  heldCandidates,
  main,
  notReleasedReason,
  queueLength,
  releaseHeldDrafts,
  // @ts-expect-error — plain ESM script, no declarations
} from "./queue-first.mjs";
// @ts-expect-error — plain ESM script, no declarations
import { REQUIRED_CHECKS } from "./release-gate-wait.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const NAME = "Synap-core/backend";
const read = (p: string) => readFileSync(join(REPO, p), "utf8");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;

const reply = (n: unknown) => ({
  data: { repository: { mergeQueue: { entries: { totalCount: n } } } },
});

describe("1. the hold", () => {
  it("reads the queue's length; anything else is unknown", () => {
    expect(queueLength(reply(0))).toBe(0);
    expect(queueLength(reply(7))).toBe(7);
    for (const bad of [
      null,
      {},
      reply(null),
      reply("3"),
      { data: { repository: { mergeQueue: null } } },
      { ...reply(3), errors: [{ message: "x" }] },
    ])
      expect(queueLength(bad), JSON.stringify(bad)).toBeNull();
  });

  const run = async (fetchFn: unknown, wait = true) => {
    const dir = mkdtempSync(join(tmpdir(), "queue-first-"));
    try {
      const log: string[] = [];
      const env = {
        GITHUB_REPOSITORY: NAME,
        GITHUB_TOKEN: "t",
        GITHUB_OUTPUT: join(dir, "out"),
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        HELD_FILE: join(dir, "sub/held.txt"),
      };
      const busy = await main({
        env,
        log: (l: string) => log.push(l),
        fetchFn,
        wait,
      });
      const file = (p: string) => {
        try {
          return readFileSync(p, "utf8");
        } catch {
          return null;
        }
      };
      return {
        busy,
        out: file(env.GITHUB_OUTPUT),
        held: file(env.HELD_FILE),
        summary: file(env.GITHUB_STEP_SUMMARY),
        log: log.join("\n"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const ok = (body: unknown) => async () => ({
    ok: true,
    json: async () => body,
  });

  it("an entry in the queue: busy, the marker file and the reason written", async () => {
    const r = await run(ok(reply(2)));
    expect(r).toMatchObject({ busy: true, out: "busy=true\n" });
    expect(r.held).toContain("The merge queue has 2 PR(s)");
    expect(r.summary).toContain("### Not tested yet: merge queue first");
  });
  it("switched off: the queue is not even read", async () => {
    const r = await run(async () => {
      throw new Error("read");
    }, false);
    expect(r).toMatchObject({ busy: false, out: "busy=false\n", held: null });
    expect(r.log).not.toContain("::warning::");
  });
  it.each([
    ["empty", ok(reply(0))],
    ["an HTTP error", async () => ({ ok: false, status: 502 })],
    ["a GraphQL error", ok({ errors: [{}] })],
    [
      "no network",
      async () => {
        throw new Error("ECONNRESET");
      },
    ],
  ])("%s: the draft does not wait", async (_n, f) => {
    expect(await run(f)).toMatchObject({
      busy: false,
      out: "busy=false\n",
      held: null,
    });
  });
});

const T0 = "2026-12-31T10:00:00Z";
const T1 = "2026-12-31T10:01:00Z";
const T2 = "2026-12-31T11:00:00Z";
const head = (n: number) => String(n).repeat(40).slice(0, 40);
const draft = (n: number, over: Any = {}) => ({
  number: n,
  isDraft: true,
  isCrossRepository: false,
  headRefOid: head(n),
  headRefName: `lane/${n}`,
  ...over,
});
const held = (runId: number, n: number, over: Any = {}) => ({
  name: HELD_ARTIFACT,
  expired: false,
  created_at: T1,
  workflow_run: { id: runId, head_sha: head(n) },
  ...over,
});
const restRun = (id: number, n: number, over: Any = {}) => ({
  id,
  name: "CI",
  path: HELD_WORKFLOWS[0],
  event: "pull_request",
  status: "completed",
  head_sha: head(n),
  head_branch: `lane/${n}`,
  head_repository: { full_name: NAME },
  run_started_at: T0,
  ...over,
});
const pull = (n: number, over: Any = {}) => ({
  state: "open",
  draft: true,
  head: { sha: head(n) },
  ...over,
});

describe("2. the release", () => {
  it("candidates: an open draft's head, one per run, oldest first", () => {
    const c = heldCandidates(
      [
        held(12, 2, { created_at: T2 }),
        held(11, 1),
        held(11, 1, { created_at: T0 }),
        held(13, 3), // ready
        held(14, 4), // a fork
        held(15, 5), // no open PR at that head
        held(16, 1, { expired: true }),
        held(17, 1, { name: "other" }),
      ],
      [
        draft(1),
        draft(2),
        draft(3, { isDraft: false }),
        draft(4, { isCrossRepository: true }),
      ]
    );
    expect(c.map((x: Any) => x.runId)).toEqual([11, 12]);
    expect(c[0].heldAt).toBe(Date.parse(T1));
  });

  const why = (over: Any = {}) =>
    notReleasedReason({
      candidate: { runId: 11, heldAt: Date.parse(T1), pr: draft(1) },
      run: restRun(11, 1),
      live: pull(1),
      newestCi: { id: 11 },
      repo: NAME,
      ...over,
    });
  it("a finished held run of an open draft's head is started again", () => {
    expect(why()).toBeNull();
    // Draft tests: its jobs have their own groups, so a newer CI run is no reason.
    expect(
      why({
        run: restRun(11, 1, { path: HELD_WORKFLOWS[1] }),
        newestCi: { id: 99 },
      })
    ).toBeNull();
  });
  it.each([
    [
      "another workflow",
      { run: restRun(11, 1, { path: ".github/workflows/deploy-staging.yml" }) },
      /workflow that waits/,
    ],
    [
      "a push run",
      { run: restRun(11, 1, { event: "push" }) },
      /workflow that waits/,
    ],
    ["an unread run", { run: null }, /workflow that waits/],
    [
      "a fork's run",
      { run: restRun(11, 1, { head_repository: { full_name: "x/backend" } }) },
      /not a run of this draft/,
    ],
    ["another head", { run: restRun(11, 2) }, /not a run of this draft/],
    [
      "still running",
      { run: restRun(11, 1, { status: "in_progress" }) },
      /still running/,
    ],
    [
      "its last attempt did not wait",
      { run: restRun(11, 1, { run_started_at: T2 }) },
      /already run again/,
    ],
    [
      "marked ready meanwhile",
      { live: pull(1, { draft: false }) },
      /no longer an open draft/,
    ],
    [
      "closed meanwhile",
      { live: pull(1, { state: "closed" }) },
      /no longer an open draft/,
    ],
    [
      "pushed meanwhile",
      { live: pull(1, { head: { sha: head(9) } }) },
      /head moved/,
    ],
    ["a newer CI run", { newestCi: { id: 12 } }, /newer CI run/],
    ["the newest CI run unread", { newestCi: undefined }, /newer CI run/],
  ])("not when: %s", (_n, over, re) => {
    expect(why(over as Any)).toMatch(re);
  });

  const release = (n: number, over: Any = {}, fail: number[] = []) => {
    const posts: string[] = [];
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    const log: string[] = [];
    const gh = {
      rest: (path: string, { method = "GET" }: Any = {}) => {
        let m;
        if (method === "POST") {
          if (fail.some((id) => path.endsWith(`/${id}/rerun`)))
            throw new Error("HTTP 403");
          posts.push(path);
          return null;
        }
        if (path.includes("actions/artifacts?"))
          return { artifacts: ids.map((i) => held(100 + i, i)) };
        if ((m = /actions\/runs\/(\d+)$/.exec(path)))
          return restRun(Number(m[1]), Number(m[1]) - 100);
        if ((m = /head_sha=(\d+)/.exec(path)))
          return {
            workflow_runs: [{ id: 100 + ids.find((i) => head(i) === m![1])! }],
          };
        if ((m = /pulls\/(\d+)$/.exec(path))) return pull(Number(m[1]));
        throw new Error(`unknown path ${path}`);
      },
    };
    const r = releaseHeldDrafts({
      gh,
      repo: NAME,
      prs: ids.map((i) => draft(i)),
      queued: 0,
      token: "t",
      dryRun: false,
      log: (l: string) => log.push(l),
      ...over,
    });
    return { r, posts, log: log.join("\n") };
  };
  it("at most `max` runs a pass; the rest wait for the next", () => {
    const { r, posts, log } = release(5, { max: 3 });
    expect(r.released).toEqual([101, 102, 103]);
    expect(posts).toHaveLength(3);
    expect(log).toContain("more drafts wait for the next pass");
  });
  it("a refused re-run is a warning, and the others still start", () => {
    const { r } = release(3, {}, [102]);
    expect(r).toMatchObject({ released: [101, 103], warnings: 1 });
  });
  it("an unreadable list starts nothing", () => {
    const { r } = release(1, {
      gh: {
        rest: () => {
          throw new Error("HTTP 502");
        },
      },
    });
    expect(r).toMatchObject({ released: [], warnings: 1 });
  });
});

const jobsOf = (text: string) =>
  text
    .slice(text.indexOf("\njobs:\n"))
    .split(/\n(?= {2}[A-Za-z0-9_-]+:\s*\n)/)
    .slice(1)
    .map((block) => ({
      id: /^ {2}([A-Za-z0-9_-]+):/m.exec(block)?.[1] ?? "",
      name: /^ {4}name: (.+)$/m.exec(block)?.[1] ?? "",
      needs: /^ {4}needs: (.+)$/m.exec(block)?.[1] ?? "",
      if: /^ {4}if: (.+)$/m.exec(block)?.[1] ?? "",
      block,
    }));

describe("3. the workflows", () => {
  const CI = jobsOf(read(HELD_WORKFLOWS[0]));
  const DRAFT = jobsOf(read(HELD_WORKFLOWS[1]));
  const asks = [
    ["ci.yml", CI.find((j) => j.id === "changes")!],
    ["draft-tests.yml", DRAFT.find((j) => j.id === "queue-first")!],
  ] as const;

  it.each(asks)(
    "%s: held only once the marker is uploaded; a failure never holds",
    (_f, job) => {
      expect(job.block).toContain(
        "held: ${{ steps.held.outcome == 'success' && 'true' || '' }}"
      );
      const steps = job.block.split(/^ {6}- /m);
      const ask = steps.find((s) => /\n {8}id: queue-first\n/.test(s))!;
      const mark = steps.find((s) => /\n {8}id: held\n/.test(s))!;
      expect(ask).toContain("run: node scripts/ci/queue-first.mjs");
      expect(ask).toContain("continue-on-error: true");
      expect(mark).toContain(
        "if: ${{ steps.queue-first.outputs.busy == 'true' }}"
      );
      expect(mark).toContain("continue-on-error: true");
      expect(mark).toContain(`name: ${HELD_ARTIFACT}\n`);
      expect(mark).toContain("if-no-files-found: error");
      // A second held attempt replaces the first one's marker.
      expect(mark).toContain("overwrite: true");
    }
  );

  it("ci.yml: only a draft whose suites are held as `draft` is asked", () => {
    expect(asks[0][1].block).toContain(
      "if: ${{ github.event_name == 'pull_request' && steps.decide.outputs.hold == 'draft' }}"
    );
  });

  it("ci.yml: every job a draft runs after `changes` waits, but Preflight", () => {
    // Off on a draft by their own output, or not a pull_request job.
    const never = [
      "full-suite-shard",
      "full-suite-infra",
      "full-suite-shard-rerun",
      "targeted-tests",
      "red-main",
    ];
    const rest = CI.filter(
      (j) => !["changes", "preflight", ...never].includes(j.id)
    );
    expect(rest.length).toBeGreaterThanOrEqual(9);
    for (const j of rest)
      expect(j.if, j.id).toContain(
        "!cancelled() && needs.changes.outputs.held != 'true'"
      );
    for (const id of never.slice(0, 3))
      expect(CI.find((j) => j.id === id)?.if, id).toMatch(
        /outputs\.suites == 'true'|full-suite-infra\.result == 'success'/
      );
  });

  it("ci.yml: a job that waits never reports a required check's name", () => {
    // `held` is only ever set with hold == 'draft' (pinned above).
    const named = (expr: string) => {
      const m =
        /^\$\{\{ needs\.changes\.outputs\.(?:held == 'true'|hold == 'draft') && '([^']+)' \|\| '([^']+)' \}\}$/.exec(
          expr
        );
      return m ? { waits: m[1], runs: m[2] } : { waits: expr, runs: expr };
    };
    const names = CI.map((j) => named(j.name));
    for (const req of REQUIRED_CHECKS) {
      expect(
        names.filter((n) => n.runs === req),
        req
      ).toHaveLength(1);
      expect(
        names.map((n) => n.waits),
        req
      ).not.toContain(req);
    }
  });

  it("draft-tests.yml: both test jobs wait, and the gate asks for every event that starts one", () => {
    const gate = DRAFT.find((j) => j.id === "queue-first")!;
    const tests = DRAFT.filter((j) => j.id !== "queue-first");
    expect(tests).toHaveLength(2);
    for (const j of tests) {
      expect(j.needs, j.id).toBe("queue-first");
      expect(j.if, j.id).toContain(
        "!cancelled() && needs.queue-first.outputs.held != 'true' && "
      );
    }
    // The three conditions, evaluated: GitHub's functions as JS.
    const evaluate = (
      expr: string,
      action: string,
      on: boolean,
      label = ""
    ) => {
      const js = expr
        .replace(/^\$\{\{|\}\}$/g, "")
        .replace(/github\.event\.pull_request\.labels\.\*\.name/g, "labels")
        .replace(/needs\.queue-first\.outputs\.held/g, "held");
      return new Function(
        "github",
        "labels",
        "held",
        "contains",
        "startsWith",
        "cancelled",
        `return (${js});`
      )(
        {
          repository: NAME,
          head_ref: "lane/x",
          event: {
            action,
            label: { name: label },
            pull_request: { draft: true, head: { repo: { full_name: NAME } } },
          },
        },
        on ? ["run-tests"] : [],
        "",
        (a: string[], x: string) => a.includes(x),
        (a: string, x: string) => a.startsWith(x),
        () => false
      );
    };
    const events: [string, boolean, string?][] = [
      ["opened", false],
      ["opened", true],
      ["synchronize", false],
      ["synchronize", true],
      ["reopened", false],
      ["converted_to_draft", true],
      ["labeled", true, "run-tests"],
      ["labeled", true, "other"],
      ["labeled", false, "other"],
    ];
    const got = events.map(([a, on, l]) => evaluate(gate.if, a, on, l));
    expect(got).toEqual(
      events.map(([a, on, l]) => tests.some((j) => evaluate(j.if, a, on, l)))
    );
    expect(got).toContain(true);
    expect(got).toContain(false);
  });

  it("the merge bot may start a run again, and checks this script out", () => {
    const wf = read(".github/workflows/merge-bot.yml");
    expect(wf).toMatch(/^ {6}actions: write$/m);
    expect(wf).toContain("scripts/ci/queue-first.mjs\n");
  });
});
