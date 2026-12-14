/**
 * The merge bot's "the queue failed it twice" comment (merge-bot.mjs, sweep
 * rule G; lane H9b, 14 Dec 2026). backend#1869 sat 3 days with every check
 * green because the merge queue rejected it twice at its head (runs
 * 48841663328 and 48847424771); the bot logged "not enqueued: the merge queue
 * failed it 2 times" and told no one, and its lane had finished. Each rule is
 * pinned both ways: said once per head, at once, first in the comment
 * budget, never to a PR someone holds or whose author already answered.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 *
 * NOT covered (needs the live API): that GitHub's merge_group runs carry
 * `head_branch` `gh-readonly-queue/main/pr-<n>-<sha>` (read from run
 * 48847424771's listing, 14 Dec 2026), and the jobs' step names.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_QUEUE_FAILURES_PER_HEAD,
  MAX_SWEEP_COMMENTS,
  queueFailureTimesSince,
  queueFailuresSince,
  staleSweep,
  sweepComment,
  sweepDecisions,
  sweepMarker,
  // @ts-expect-error — plain ESM script, no declarations
} from "./merge-bot.mjs";

type Pr = Record<string, any>;
const SID = "4a33beb9-716a-4b54-a0ac-51255a973db5";
const NOW = Date.parse("2026-12-14T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const agoMs = (h: number) => NOW - h * 3600_000;
const head = (n: number, v = 0) => (n * 16 + v).toString(16).padStart(40, "0");
const fail = (h: number) => ({ reason: "failed_checks", createdAt: ago(h) });

/** A PR pushed 30 h ago, checks green, that the queue removed on a red `failures` hours ago. */
const qpr = (n: number, failures = [20, 10], over: Pr = {}): Pr => ({
  id: `PR_${n}`,
  number: n,
  title: `feat: thing ${n}`,
  body: `What.\n\nPod session: ${SID}\n`,
  state: "OPEN",
  isDraft: false,
  baseRefName: "main",
  headRefName: `feat/thing-${n}`,
  headRefOid: head(n),
  isCrossRepository: false,
  mergeable: "MERGEABLE",
  isInMergeQueue: false,
  author: { login: "Antoine" },
  labels: { nodes: [] },
  comments: { nodes: [] },
  timelineItems: { nodes: failures.map(fail) },
  lastCommit: {
    nodes: [
      {
        commit: {
          oid: head(n),
          committedDate: ago(30),
          parents: { nodes: [{ oid: head(n, 1) }] },
          statusCheckRollup: { state: "SUCCESS" },
        },
      },
    ],
  },
  ...over,
});
const fact = (n: number, over: Pr = {}) => ({
  head: head(n),
  failures: 2,
  lastFailureAt: agoMs(10),
  since: agoMs(30),
  ...over,
});
const judge = (prs: Pr[], queueFailed: Pr, env: Pr = {}) =>
  sweepDecisions(prs, NOW, { queueFailed, queuedRuns: 0, ...env });
const one = (p: Pr, f: Pr | null | undefined, env: Pr = {}) =>
  judge([p], f === undefined ? {} : { [p.number]: f }, env)[0];
const comment = (body: string, over: Pr = {}) => ({
  body,
  createdAt: ago(60),
  authorAssociation: "MEMBER",
  author: { login: "Antoine" },
  ...over,
});

describe("queue failed: the decision", () => {
  it("failed twice at this head: ONE comment, at once (a PR pushed 30 h ago is not 'stale' to need it, a fresh one neither)", () => {
    const d = one(qpr(1), fact(1));
    expect(d).toMatchObject({
      number: 1,
      action: "comment-queue-failed",
      failures: 2,
    });
    const young = qpr(2, [20, 10], {
      lastCommit: {
        nodes: [
          {
            commit: {
              oid: head(2),
              committedDate: ago(1),
              parents: { nodes: [] },
              statusCheckRollup: { state: "SUCCESS" },
            },
          },
        ],
      },
    });
    expect(one(young, fact(2)).action).toBe("comment-queue-failed");
  });
  it("the same head again: nothing (its marker is read back); a NEW head is told once", () => {
    const told = qpr(1, [20, 10], {
      comments: {
        nodes: [comment(`${sweepMarker("queue-failed", head(1))}\nsaid`)],
      },
    });
    const d = one(told, fact(1));
    expect(d.action).toBe("none");
    expect(d.reason).toMatch(/already told/);
    // a push: new head, its own two failures, the old marker is for the old head
    const pushed = qpr(1, [5, 2], {
      headRefOid: head(1, 2),
      comments: told.comments,
      lastCommit: {
        nodes: [
          {
            commit: {
              oid: head(1, 2),
              committedDate: ago(6),
              parents: { nodes: [] },
              statusCheckRollup: { state: "SUCCESS" },
            },
          },
        ],
      },
    });
    expect(
      one(pushed, fact(1, { head: head(1, 2), lastFailureAt: agoMs(2) })).action
    ).toBe("comment-queue-failed");
  });
  it(`failed once (< ${MAX_QUEUE_FAILURES_PER_HEAD}): nothing, and no read is owed`, () => {
    const once = qpr(1, [10]);
    const d = one(once, undefined);
    expect(d.action).toBe("none");
    expect(d.needs).toBeUndefined();
    expect(one(once, fact(1, { failures: 1 })).action).toBe("none");
  });
  it("failures of an OLDER head (the fact counts none at this head): nothing", () => {
    expect(one(qpr(1), fact(1, { failures: 0 })).action).toBe("none");
    expect(one(qpr(1), fact(1, { head: head(1, 9) })).action).toBe("none");
  });
  it("two red removals in the timeline but the facts unread: asks the driver for them, never guesses", () => {
    expect(one(qpr(1), undefined)).toMatchObject({
      action: "none",
      needs: "queueFailed",
    });
  });
  it("a failed read (null fact) falls to the ordinary rules, no comment", () => {
    expect(one(qpr(1), null).action).toBe("none");
  });
  it("/hold, labels, Dependabot, a fork, another base, a negctl branch, a main-red fix, queued: nothing", () => {
    const cases: Pr[] = [
      qpr(1, [20, 10], { comments: { nodes: [comment("/hold")] } }),
      qpr(2, [20, 10], { labels: { nodes: [{ name: "hold" }] } }),
      qpr(3, [20, 10], { labels: { nodes: [{ name: "security" }] } }),
      qpr(4, [20, 10], { author: { login: "dependabot[bot]" } }),
      qpr(5, [20, 10], { isCrossRepository: true }),
      qpr(6, [20, 10], { baseRefName: "release" }),
      qpr(7, [20, 10], { headRefName: "negctl/feat/x" }),
      qpr(8, [20, 10], { headRefName: "fix/main-red-abc12345" }),
      qpr(9, [20, 10], { isInMergeQueue: true }),
    ];
    for (const p of cases) {
      const d = one(p, fact(p.number));
      expect(d.action, `#${p.number}`).toBe("none");
    }
  });
  it("a DRAFT the queue failed is told too (a ready-and-green draft is not a thing, but the news is the same)", () => {
    expect(one(qpr(1, [20, 10], { isDraft: true }), fact(1)).action).toBe(
      "comment-queue-failed"
    );
  });
  it("its author commented AFTER the last failure: nothing; BEFORE it: told", () => {
    const after = qpr(1, [20, 10], {
      comments: { nodes: [comment("looking", { createdAt: ago(5) })] },
    });
    expect(one(after, fact(1)).action).toBe("none");
    expect(one(after, fact(1)).reason).toMatch(/author commented after/);
    const before = qpr(1, [20, 10], {
      comments: { nodes: [comment("looking", { createdAt: ago(15) })] },
    });
    expect(one(before, fact(1)).action).toBe("comment-queue-failed");
    // someone else's comment, or the bot's own, never counts as the author's answer
    const other = qpr(1, [20, 10], {
      comments: {
        nodes: [
          comment("ping", { createdAt: ago(5), author: { login: "someone" } }),
        ],
      },
    });
    expect(one(other, fact(1)).action).toBe("comment-queue-failed");
  });
  it(`budget: queue-failed comments go FIRST, ahead of older stale PRs, and share the ${MAX_SWEEP_COMMENTS} cap`, () => {
    const conflicting = (n: number) =>
      qpr(n, [], {
        mergeable: "CONFLICTING",
        lastCommit: {
          nodes: [
            {
              commit: {
                oid: head(n),
                committedDate: ago(500 - n), // far staler than any queue-failed PR
                parents: { nodes: [] },
                statusCheckRollup: { state: "FAILURE" },
              },
            },
          ],
        },
      });
    const stale = [101, 102, 103, 104, 105].map(conflicting);
    const failed = [1, 2].map((n) => qpr(n));
    const ds = judge(
      [...stale, ...failed],
      { 1: fact(1), 2: fact(2) },
      { behindBy: {} }
    );
    const acts = ds.filter((d: Pr) => d.action !== "none");
    expect(acts.map((d: Pr) => d.action)).toEqual([
      "comment-queue-failed",
      "comment-queue-failed",
      "comment-conflict",
      "comment-conflict",
      "comment-conflict",
    ]);
    expect(acts).toHaveLength(MAX_SWEEP_COMMENTS);
    // over the cap by queue-failed alone: the surplus waits a pass
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => qpr(n));
    const ds2 = judge(
      many,
      Object.fromEntries(many.map((p) => [p.number, fact(p.number)]))
    );
    expect(
      ds2.filter((d: Pr) => d.action === "comment-queue-failed")
    ).toHaveLength(MAX_SWEEP_COMMENTS);
    expect(
      ds2.filter((d: Pr) => /budget spent/.test(d.reason ?? ""))
    ).toHaveLength(2);
  });
});

describe("queue failed: one derivation shared with the enqueue hold", () => {
  it("the count and the times agree, and only failed_checks after the head's CI start count", () => {
    const pr = qpr(1, [40, 20, 10]);
    pr.timelineItems.nodes.push({
      reason: "dequeued_manually",
      createdAt: ago(5),
    });
    expect(queueFailureTimesSince(pr, agoMs(30))).toHaveLength(2);
    expect(queueFailuresSince(pr, agoMs(30))).toBe(2);
    expect(queueFailureTimesSince(pr, null)).toEqual([]);
  });
});

describe("queue failed: the comment", () => {
  const d = {
    number: 1,
    action: "comment-queue-failed",
    head: head(1),
    failures: 2,
  };
  it("carries its marker, the runs, the failed steps, what to do and the Pod session", () => {
    const body = sweepComment(qpr(1), d, {
      detail: {
        runs: [
          {
            url: "https://github.com/Synap-core/backend/actions/runs/48847424771",
            steps: ["Tripwires: pod-admin smoke"],
          },
        ],
      },
    });
    expect(body.startsWith(sweepMarker("queue-failed", head(1)))).toBe(true);
    expect(body).toContain("failed this PR 2 times at this head");
    expect(body).toContain("actions/runs/48847424771");
    expect(body).toContain("Tripwires: pod-admin smoke");
    expect(body).toMatch(/will not enqueue it again until a new commit/);
    expect(body).toMatch(/merge main into the branch/);
    expect(body).toContain(`Pod session: ${SID}`);
    expect(body).not.toMatch(/@\w/);
  });
  it("without detail it still says everything else and where to look", () => {
    const body = sweepComment(qpr(1), d, { detail: null });
    expect(body).toMatch(/could not be read/);
    expect(body).toMatch(/failed this PR 2 times/);
  });
});

describe("queue failed: the driver", () => {
  const RUN = (id: number, n: number, h = 12) => ({
    id,
    html_url: `https://github.com/Synap-core/backend/actions/runs/${id}`,
    head_branch: `gh-readonly-queue/main/pr-${n}-${head(n)}`,
    conclusion: "failure",
    created_at: ago(h),
  });
  const fake = (o: Pr = {}) => {
    const calls: Pr[] = [];
    const rest = (path: string, { token, method = "GET", body }: Pr = {}) => {
      calls.push({ path, method, token, body });
      if (method === "POST" && /issues\/\d+\/comments$/.test(path)) {
        if (o.refuseComment) throw new Error("gh api: HTTP 502");
        return { id: 1 };
      }
      if (/commits\/[0-9a-f]+\/check-runs/.test(path)) {
        if (o.checksFail) throw new Error("gh api: HTTP 502");
        const sha = path.match(/commits\/([0-9a-f]+)\//)![1];
        return {
          check_runs: [
            { app: { id: 15368 }, head_sha: sha, started_at: ago(30) },
          ],
        };
      }
      if (path.includes("event=merge_group")) {
        if (o.runsFail) throw new Error("gh api: HTTP 502");
        return {
          workflow_runs: o.runs ?? [RUN(11, 1, 20), RUN(12, 1, 10), RUN(13, 2)],
        };
      }
      if (/actions\/runs\/\d+\/jobs/.test(path)) {
        if (o.jobsFail) throw new Error("gh api: HTTP 502");
        return {
          jobs: [
            { name: "Full suite", conclusion: "success", steps: [] },
            {
              name: "Tripwires",
              conclusion: "failure",
              steps: [
                { name: "Set up job", conclusion: "success" },
                { name: "Run tripwires", conclusion: "failure" },
              ],
            },
          ],
        };
      }
      throw new Error(`fake gh: unknown path ${path}`);
    };
    return { calls, gh: { rest, graphql: () => ({}) } };
  };
  const run = (prs: Pr[], o: Pr = {}, args: Pr = {}) => {
    const f = fake(o);
    const lines: string[] = [];
    const res = staleSweep({
      gh: f.gh,
      repo: "Synap-core/backend",
      prs,
      readToken: "read-token",
      botToken: "bot-token",
      dryRun: false,
      log: (l: string) => lines.push(l),
      now: NOW,
      mainRed: "green",
      ...args,
    });
    const posts = f.calls.filter((c) => c.method === "POST");
    return { res, calls: f.calls, posts, out: lines.join("\n") };
  };
  it("reads the head's CI start, comments once with the queue runs and the failed step, with the bot's token", () => {
    const { res, posts } = run([qpr(1)]);
    expect(res.commented).toEqual([1]);
    expect(posts).toHaveLength(1);
    expect(posts[0].token).toBe("bot-token");
    const b = posts[0].body.body;
    expect(b.startsWith(sweepMarker("queue-failed", head(1)))).toBe(true);
    expect(b).toContain("actions/runs/11");
    expect(b).toContain("actions/runs/12");
    expect(b).not.toContain("actions/runs/13"); // another PR's queue run
    expect(b).toContain("Tripwires: Run tripwires");
  });
  it("an unreadable run list, or unreadable jobs, is a warning: the comment still posts without the detail", () => {
    const a = run([qpr(1)], { runsFail: true });
    expect(a.res.commented).toEqual([1]);
    expect(a.res.warnings).toBeGreaterThan(0);
    expect(a.posts[0].body.body).toMatch(/could not be read/);
    const j = run([qpr(1)], { jobsFail: true });
    expect(j.res.commented).toEqual([1]);
    expect(j.res.warnings).toBeGreaterThan(0);
    expect(j.posts[0].body.body).toContain("actions/runs/11");
  });
  it("an unreadable check-runs read: a warning and no comment (the facts are not guessed)", () => {
    const r = run([qpr(1)], { checksFail: true });
    expect(r.res.commented).toEqual([]);
    expect(r.res.warnings).toBeGreaterThan(0);
    expect(r.posts).toHaveLength(0);
  });
  it("failures from BEFORE the head's CI began do not count: nothing", () => {
    const r = run([qpr(1, [50, 40])]);
    expect(r.posts).toHaveLength(0);
  });
  it("dry run writes nothing and says WOULD", () => {
    const r = run([qpr(1)], {}, { dryRun: true });
    expect(r.posts).toHaveLength(0);
    expect(r.res.would).toEqual([1]);
    expect(r.out).toMatch(/#1 stale sweep WOULD comment-queue-failed/);
  });
  it("a failed comment write is a warning, never a throw", () => {
    const r = run([qpr(1)], { refuseComment: true });
    expect(r.res.commented).toEqual([]);
    expect(r.res.warnings).toBe(1);
  });
});
