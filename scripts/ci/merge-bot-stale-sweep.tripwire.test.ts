/**
 * The merge bot's stale-PR sweep (merge-bot.mjs, F; lane H9, 11 Dec 2026).
 * 10 Dec 2026: eight PRs of dead lanes sat conflicting or red on a stale
 * base for up to a week. The sweep brings main into a stale red PR ONCE,
 * comments ONCE per head on a stale conflicting PR or a stale draft, and
 * closes a stale draft only when STALE_DRAFT_CLOSE is `true`. A wrong sweep
 * spends a CI run per update for everyone, or spams or closes a live
 * lane's PR, so each rule is pinned both ways: a live lane is untouched,
 * a held PR is untouched, the same head acts once, the budgets cap, and
 * closing never happens while the variable is off.
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 *
 * NOT covered (needs the live API): that `statusCheckRollup` reads FAILURE
 * for a PR whose Test ratchet is red, that GitHub accepts the app's close.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_QUEUED_RUNS_FOR_UPDATES,
  MAX_SWEEP_COMMENTS,
  MAX_SWEEP_UPDATES,
  STALE_DRAFT_HOURS,
  STALE_HOURS,
  lastActivityOf,
  runBot,
  staleSweep,
  sweepComment,
  sweepDecisions,
  sweepMarker,
  // @ts-expect-error — plain ESM script, no declarations
} from "./merge-bot.mjs";

type Pr = Record<string, any>;
const SID = "4a33beb9-716a-4b54-a0ac-51255a973db5";
const NOW = Date.parse("2026-12-11T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const head = (n: number) => n.toString(16).padStart(40, "0");
const parentOf = (n: number) => "f" + n.toString(16).padStart(39, "0");
const MAIN = "e".repeat(40);

/** A stale (72 h), mergeable, red PR, its head commit as the listing reads it. */
const spr = (n: number, over: Pr = {}, commit: Pr = {}): Pr => ({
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
  author: { login: "Antoinesrvt" },
  labels: { nodes: [] },
  comments: { nodes: [] },
  lastCommit: {
    nodes: [
      {
        commit: {
          oid: head(n),
          committedDate: ago(72),
          parents: { nodes: [{ oid: parentOf(n) }] },
          statusCheckRollup: { state: "FAILURE" },
          ...commit,
        },
      },
    ],
  },
  ...over,
});
const comment = (body: string, over: Pr = {}) => ({
  body,
  createdAt: ago(60),
  authorAssociation: "MEMBER",
  author: { login: "Antoinesrvt" },
  ...over,
});
const withComments = (...nodes: Pr[]) => ({ comments: { nodes } });
/** Every input read: each PR 3 commits behind main, nothing queued. */
const judge = (prs: Pr[], env: Pr = {}) =>
  sweepDecisions(prs, NOW, {
    behindBy: Object.fromEntries(prs.map((p) => [p.number, 3])),
    queuedRuns: 0,
    ...env,
  });
const one = (p: Pr, env: Pr = {}) => judge([p], env)[0];
const acting = (ds: Pr[]) => ds.filter((d) => d.action !== "none");

describe("stale sweep: staleness reads GitHub only (head commit date, author's last comment)", () => {
  it("a stale, mergeable, red PR behind main is brought up to main once", () => {
    const d = one(spr(1));
    expect(d).toMatchObject({ number: 1, action: "update", behindBy: 3 });
    expect(d.reason).toMatch(
      /stale \(72 h\), checks red, 3 commit\(s\) behind main/
    );
  });
  it("a live lane is untouched: its author commented 1 h ago on a 3-day-old head", () => {
    const d = one(
      spr(1, withComments(comment("still on it", { createdAt: ago(1) })))
    );
    expect(d.action).toBe("none");
    expect(d.reason).toMatch(/^live: last push or author comment 1 h ago/);
  });
  it("a head pushed less than STALE_HOURS ago is untouched; just over, it is stale", () => {
    const young = spr(1, {}, { committedDate: ago(STALE_HOURS - 1) });
    expect(one(young).action).toBe("none");
    const old = spr(1, {}, { committedDate: ago(STALE_HOURS + 1) });
    expect(one(old).action).toBe("update");
  });
  it("another person's comment, or the bot's own sweep comment, is not the author's sign of life", () => {
    const other = comment("ping", {
      createdAt: ago(1),
      author: { login: "someone" },
    });
    expect(one(spr(1, withComments(other))).action).toBe("update");
    const own = comment(`${sweepMarker("conflict", head(9))}\nsaid`, {
      createdAt: ago(1),
    });
    expect(lastActivityOf(spr(1, withComments(own)))).toBe(Date.parse(ago(72)));
  });
  it("a head the listing did not read (or of another commit) is never judged stale", () => {
    expect(one(spr(1, { lastCommit: undefined })).reason).toBe(
      "its head commit was not read"
    );
    expect(one(spr(1, { headRefOid: head(2) })).reason).toBe(
      "its head commit was not read"
    );
  });
});

describe("stale sweep: an update only where it can help", () => {
  it("green or pending: no update (the merge queue tests it with main anyway)", () => {
    for (const state of ["SUCCESS", "PENDING", null]) {
      const d = one(
        spr(1, {}, { statusCheckRollup: state ? { state } : null })
      );
      expect(d.action, String(state)).toBe("none");
    }
    expect(
      one(spr(1, {}, { statusCheckRollup: { state: "ERROR" } })).action
    ).toBe("update");
  });
  it("red at main's tip (0 behind): its own red, no update", () => {
    expect(one(spr(1), { behindBy: { 1: 0 } }).reason).toMatch(/its own red/);
  });
  it("mergeability not known yet: no update", () => {
    expect(one(spr(1, { mergeable: "UNKNOWN" })).action).toBe("none");
  });
  it("main not green: no update (it would bring the red in)", () => {
    expect(one(spr(1), { mainRed: "red" }).action).toBe("none");
    expect(one(spr(1), { mainRed: "unknown" }).action).toBe("none");
  });
  it("what is not read yet is asked for, never guessed", () => {
    const p = spr(1);
    expect(sweepDecisions([p], NOW, {})[0]).toMatchObject({
      action: "none",
      needs: "behindBy",
    });
    expect(sweepDecisions([p], NOW, { behindBy: { 1: 3 } })[0]).toMatchObject({
      action: "none",
      needs: "queuedRuns",
    });
    expect(
      sweepDecisions([p], NOW, { behindBy: { 1: null }, queuedRuns: 0 })[0]
        .reason
    ).toMatch(/could not compare/);
    expect(
      sweepDecisions([p], NOW, { behindBy: { 1: 3 }, queuedRuns: null })[0]
        .reason
    ).toMatch(/queued runs could not be read/);
  });
});

describe("stale sweep: never on a PR someone holds or that has its own rule", () => {
  const cases: [string, Pr][] = [
    [
      "a maintainer's /hold",
      spr(1, withComments(comment("/hold", { createdAt: ago(70) }))),
    ],
    ["a `hold` label", spr(1, { labels: { nodes: [{ name: "hold" }] } })],
    [
      "the `security` label",
      spr(1, { labels: { nodes: [{ name: "security" }] } }),
    ],
    ["a negctl branch", spr(1, { headRefName: "negctl/feat/x" })],
    ["a main-red fix branch", spr(1, { headRefName: "fix/main-red-abc12345" })],
    [
      "a Dependabot PR",
      spr(1, {
        author: { login: "dependabot" },
        headRefName: "dependabot/npm/x",
      }),
    ],
    ["a fork", spr(1, { isCrossRepository: true })],
    ["a base other than main", spr(1, { baseRefName: "feat/base" })],
    ["a queued PR", spr(1, { isInMergeQueue: true })],
  ];
  it.each(cases)("%s: left alone", (_n, p) => {
    const d = one(p);
    expect(d.action).toBe("none");
    expect(d.reason).toMatch(/^left alone: /);
  });
  it("conflicting or a draft, held: left alone too", () => {
    const hold = withComments(comment("/hold", { createdAt: ago(70) }));
    expect(one(spr(1, { ...hold, mergeable: "CONFLICTING" })).action).toBe(
      "none"
    );
    expect(one(spr(1, { ...hold, isDraft: true })).action).toBe("none");
  });
  it("an /unhold after the /hold lets it be swept", () => {
    const p = spr(
      1,
      withComments(
        comment("/hold", { createdAt: ago(70) }),
        comment("/unhold", { createdAt: ago(69) })
      )
    );
    expect(one(p).action).toBe("update");
  });
  it("a PR this pass already enqueued, ran again or dequeued: left alone", () => {
    expect(one(spr(1), { skip: [1] }).reason).toBe(
      "left alone: already acted on in this pass"
    );
  });
});

describe("stale sweep: once per head", () => {
  it("the same head twice acts once: its marker comment is read back", () => {
    const first = spr(1);
    expect(one(first).action).toBe("update");
    const told = spr(
      1,
      withComments(
        comment(sweepMarker("updated", head(1)), {
          author: { login: "synap-merge-bot" },
        })
      )
    );
    expect(one(told).reason).toMatch(/already updated at this head/);
  });
  it("the merge commit the update made is not updated again (its first parent is the marked head): one update per push", () => {
    const own = spr(
      2,
      withComments(comment(sweepMarker("updated", parentOf(2))))
    );
    expect(one(own).reason).toMatch(
      /the sweep's own update of main: waits for a push/
    );
  });
  it("conflicting: one comment per head, again only after a push", () => {
    const p = spr(1, { mergeable: "CONFLICTING" });
    expect(one(p).action).toBe("comment-conflict");
    const told = spr(1, {
      mergeable: "CONFLICTING",
      ...withComments(comment(sweepMarker("conflict", head(1)))),
    });
    expect(one(told).action).toBe("none");
    // A push after the comment: a new head, stale again later, told again.
    const pushed = spr(3, {
      mergeable: "CONFLICTING",
      ...withComments(
        comment(sweepMarker("conflict", head(1)), { createdAt: ago(100) })
      ),
    });
    expect(one(pushed).action).toBe("comment-conflict");
  });
  it("a conflicting PR is never updated (nothing is pushed to it)", () => {
    expect(one(spr(1, { mergeable: "CONFLICTING" })).action).not.toBe("update");
  });
});

describe("stale sweep: drafts (no push for 48 h)", () => {
  const draft = (n: number, hours: number, over: Pr = {}) =>
    spr(n, { isDraft: true, ...over }, { committedDate: ago(hours) });
  it("a draft idle less than STALE_DRAFT_HOURS is untouched (even past the 24 h of a ready PR)", () => {
    expect(one(draft(1, STALE_DRAFT_HOURS - 1)).action).toBe("none");
  });
  it("idle 48 h, STALE_DRAFT_CLOSE off: ONE comment saying where its work stands, never a close", () => {
    expect(one(draft(1, STALE_DRAFT_HOURS + 2)).action).toBe("comment-draft");
    const told = draft(
      1,
      60,
      withComments(comment(sweepMarker("draft", head(1))))
    );
    expect(one(told).action).toBe("none");
  });
  it("STALE_DRAFT_CLOSE off never closes, whatever the draft", () => {
    const drafts = [
      draft(1, 50),
      draft(2, 500),
      draft(3, 100, { mergeable: "CONFLICTING" }),
      draft(4, 100, withComments(comment(sweepMarker("draft", head(4))))),
    ];
    for (const env of [{}, { closeDrafts: false }, { closeDrafts: "true" }])
      expect(judge(drafts, env).map((d: Pr) => d.action)).not.toContain(
        "close-draft"
      );
  });
  it("STALE_DRAFT_CLOSE=true: the stale draft is closed (after its comment), a younger one is not", () => {
    const ds = judge([draft(1, 50), draft(2, 10)], { closeDrafts: true });
    expect(ds.map((d: Pr) => [d.number, d.action])).toEqual([
      [1, "close-draft"],
      [2, "none"],
    ]);
  });
  it("the draft's comment says where it stands: title, Pod session, merge state, checks, last push", () => {
    const p = draft(1, 50);
    const d = one(p);
    const body = sweepComment(p, d);
    expect(body.startsWith(sweepMarker("draft", head(1)))).toBe(true);
    for (const s of [
      `"feat: thing 1"`,
      `Pod session: ${SID}`,
      "merge state mergeable",
      "checks failure",
      `last push ${ago(50)}`,
      "STALE_DRAFT_CLOSE",
    ])
      expect(body).toContain(s);
    expect(sweepComment(p, d, { closed: true })).toMatch(
      /closed it .*Reopen it to go on/
    );
  });
});

describe("stale sweep: bounded", () => {
  it(`at most ${MAX_SWEEP_UPDATES} updates a pass; the rest wait for the next`, () => {
    const ds = judge([1, 2, 3, 4, 5].map((n) => spr(n)));
    expect(acting(ds).map((d: Pr) => d.action)).toEqual(
      Array(MAX_SWEEP_UPDATES).fill("update")
    );
    expect(
      ds.filter((d: Pr) => /update budget spent/.test(d.reason))
    ).toHaveLength(5 - MAX_SWEEP_UPDATES);
  });
  it(`at most ${MAX_SWEEP_COMMENTS} comments a pass, an update's comment included`, () => {
    const conflicts = [11, 12, 13, 14, 15, 16, 17].map((n) =>
      spr(n, { mergeable: "CONFLICTING" })
    );
    expect(acting(judge(conflicts))).toHaveLength(MAX_SWEEP_COMMENTS);
    const mixed = acting(judge([1, 2, 3].map((n) => spr(n)).concat(conflicts)));
    expect(mixed).toHaveLength(MAX_SWEEP_COMMENTS);
    expect(mixed.filter((d: Pr) => d.action === "update")).toHaveLength(3);
  });
  it(`no update while more than ${MAX_QUEUED_RUNS_FOR_UPDATES} runs are queued; comments still go`, () => {
    const prs = [spr(1), spr(2, { mergeable: "CONFLICTING" })];
    const busy = judge(prs, { queuedRuns: MAX_QUEUED_RUNS_FOR_UPDATES + 1 });
    expect(busy.map((d: Pr) => d.action)).toEqual(["none", "comment-conflict"]);
    expect(busy[0].reason).toMatch(/16 runs queued \(> 15\)/);
    expect(
      judge(prs, { queuedRuns: MAX_QUEUED_RUNS_FOR_UPDATES })[0].action
    ).toBe("update");
  });
  it("oldest activity first: the budget goes to the PRs idle longest", () => {
    const prs = [1, 2, 3, 4].map((n) =>
      spr(n, {}, { committedDate: ago(30 + n * 10) })
    );
    const ds = judge(prs);
    expect(ds.map((d: Pr) => d.number)).toEqual([4, 3, 2, 1]);
    expect(acting(ds).map((d: Pr) => d.number)).toEqual([4, 3, 2]);
  });
});

describe("stale sweep: the comments", () => {
  it("the update comment carries its marker, names the session and mentions no one", () => {
    const p = spr(1);
    const d = one(p);
    const body = sweepComment(p, d);
    expect(body.startsWith(sweepMarker("updated", head(1)))).toBe(true);
    expect(body).toContain(`Pod session: ${SID}`);
    expect(body).not.toMatch(/@\w/);
    expect(sweepComment(p, d, { refused: "HTTP 403" })).toMatch(
      /refused \(HTTP 403\)\. Run `gh pr update-branch 1` by hand/
    );
  });
  it("the conflict comment points at the Pod session line, or says there is none", () => {
    const p = spr(1, { mergeable: "CONFLICTING" });
    expect(sweepComment(p, one(p))).toMatch(
      /conflicts with main .*Pod session: 4a33beb9/s
    );
    const bare = spr(1, { mergeable: "CONFLICTING", body: "no line" });
    expect(sweepComment(bare, one(bare))).toMatch(/no `Pod session:` line/);
  });
});

// ── the driver, through an in-process fake `gh` ─────────────────────────────

type Call = {
  path?: string;
  method?: string;
  token?: string;
  body?: any;
  graphql?: string;
  vars?: any;
};
function fakeGh(o: Pr = {}) {
  const calls: Call[] = [];
  const rest = (path: string, { token, method = "GET", body }: Pr = {}) => {
    calls.push({ path, method, token, body });
    if (method === "PUT" && /update-branch$/.test(path)) {
      if (o.refuseUpdate)
        throw new Error("gh api: HTTP 403 workflows permission");
      return { message: "Updating pull request branch." };
    }
    if (method === "POST" && /issues\/\d+\/comments$/.test(path)) {
      if (o.refuseComment) throw new Error("gh api: HTTP 502");
      return { id: 1 };
    }
    if (method === "PATCH" && /pulls\/\d+$/.test(path))
      return { state: "closed" };
    if (path.includes("actions/artifacts?")) return { artifacts: [] };
    if (path.endsWith("git/ref/heads/main")) return { object: { sha: MAIN } };
    if (path.includes("/compare/")) return { behind_by: o.behind ?? 3 };
    if (path.includes("actions/runs?status=queued")) {
      if (o.queued === "fail") throw new Error("gh api: HTTP 502");
      return { total_count: o.queued ?? 0 };
    }
    if (path.includes("runs?branch=main&event=push"))
      return {
        workflow_runs: [
          {
            id: 1,
            event: "push",
            head_branch: "main",
            status: "completed",
            conclusion: "success",
            created_at: ago(2),
            updated_at: ago(1),
          },
        ],
      };
    if (path.includes("pulls?state=closed")) return [];
    if (path.includes("rules/branches/main")) return [];
    if (/check-runs/.test(path)) return { check_runs: [] };
    throw new Error(`fake gh: unknown path ${path}`);
  };
  const graphql = (query: string, vars: any, { token }: Pr = {}) => {
    calls.push({ graphql: query, vars, token });
    if (query.includes("pullRequests("))
      return {
        data: {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: false },
              nodes: o.prs ?? [],
            },
          },
        },
      };
    throw new Error("fake gh: unknown query");
  };
  return { calls, gh: { rest, graphql } };
}
const writes = (calls: Call[]) =>
  calls.filter((c) => c.method && c.method !== "GET");
const sweep = (prs: Pr[], o: Pr = {}, args: Pr = {}) => {
  const f = fakeGh(o);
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
  return { res, calls: f.calls, out: lines.join("\n") };
};

describe("stale sweep: the driver", () => {
  it("reads how far behind and the queue, brings main in at the judged head with the bot's token, then comments", () => {
    const { res, calls, out } = sweep([spr(1)]);
    expect(res).toMatchObject({
      updated: [1],
      commented: [1],
      closed: [],
      warnings: 0,
    });
    expect(
      calls.some((c) => c.path?.includes(`compare/${MAIN}...${head(1)}`))
    ).toBe(true);
    expect(writes(calls).map((c) => [c.method, c.path, c.token])).toEqual([
      ["PUT", "repos/Synap-core/backend/pulls/1/update-branch", "bot-token"],
      ["POST", "repos/Synap-core/backend/issues/1/comments", "bot-token"],
    ]);
    expect(writes(calls)[0].body).toEqual({ expected_head_sha: head(1) });
    expect(
      writes(calls)[1].body.body.startsWith(sweepMarker("updated", head(1)))
    ).toBe(true);
    expect(out).toContain("#1 stale sweep: main brought in");
  });
  it("a live lane, a held PR and an already-updated head: nothing written, each logged with its reason", () => {
    const prs = [
      spr(1, withComments(comment("on it", { createdAt: ago(1) }))),
      spr(2, withComments(comment("/hold", { createdAt: ago(70) }))),
      spr(3, withComments(comment(sweepMarker("updated", head(3))))),
    ];
    const { calls, out } = sweep(prs);
    expect(writes(calls)).toEqual([]);
    expect(out).toMatch(/#1 stale sweep: nothing: live/);
    expect(out).toMatch(
      /#2 stale sweep: nothing: left alone: \/hold by Antoinesrvt/
    );
    expect(out).toMatch(
      /#3 stale sweep: nothing: .*already updated at this head/
    );
  });
  it("too many queued runs: no update; a failed queue read: no update, a warning", () => {
    expect(writes(sweep([spr(1)], { queued: 40 }).calls)).toEqual([]);
    const failed = sweep([spr(1)], { queued: "fail" });
    expect(writes(failed.calls)).toEqual([]);
    expect(failed.res.warnings).toBe(1);
  });
  it("STALE_DRAFT_CLOSE off: a stale draft gets a comment, never a close", () => {
    const { calls } = sweep([spr(1, { isDraft: true })]);
    expect(writes(calls).map((c) => c.method)).toEqual(["POST"]);
  });
  it("STALE_DRAFT_CLOSE on: comment, then close; a failed comment closes nothing", () => {
    const on = sweep([spr(1, { isDraft: true })], {}, { closeDrafts: true });
    expect(writes(on.calls).map((c) => [c.method, c.body])).toEqual([
      [
        "POST",
        expect.objectContaining({
          body: expect.stringContaining("The merge bot closed it"),
        }),
      ],
      ["PATCH", { state: "closed" }],
    ]);
    expect(on.res.closed).toEqual([1]);
    const failed = sweep(
      [spr(1, { isDraft: true })],
      { refuseComment: true },
      { closeDrafts: true }
    );
    expect(writes(failed.calls).map((c) => c.method)).toEqual(["POST"]);
    expect(failed.res.closed).toEqual([]);
  });
  it("a refused update is said once on the marker and is a warning, never a throw", () => {
    const { res, calls } = sweep([spr(1)], { refuseUpdate: true });
    expect(res).toMatchObject({ updated: [], commented: [1], warnings: 1 });
    expect(writes(calls)[1].body.body).toMatch(/GitHub refused/);
  });
  it("dry run: judges and logs, writes nothing", () => {
    const { calls, out } = sweep(
      [spr(1), spr(2, { mergeable: "CONFLICTING" })],
      {},
      { dryRun: true }
    );
    expect(writes(calls)).toEqual([]);
    expect(out).toContain("#1 stale sweep WOULD update");
    expect(out).toContain("#2 stale sweep WOULD comment-conflict");
    expect(out).toContain(
      "stale sweep (dry run, nothing written): 2 would act (#1, #2), 0 warning(s)"
    );
  });
});

describe("stale sweep: inside the bot's pass", () => {
  const pass = async (o: Pr, event = "schedule") => {
    const f = fakeGh(o);
    const lines: string[] = [];
    const r = await runBot({
      env: {
        GITHUB_REPOSITORY: "Synap-core/backend",
        GITHUB_EVENT_NAME: event,
        GH_TOKEN: "read-token",
        MERGE_BOT_TOKEN: "bot-token",
        ...(o.vars ?? {}),
      },
      argv: [],
      log: (l: string) => lines.push(l),
      gh: f.gh,
      dependsOf: async () => [],
      now: NOW,
    });
    return { r, calls: f.calls, out: lines.join("\n") };
  };
  it("a sweep updates a stale red PR behind main", async () => {
    const { r, calls } = await pass({ prs: [spr(1)] });
    expect(r.code).toBe(0);
    expect(r.swept).toMatchObject({ updated: [1] });
    expect(writes(calls).map((c) => c.path)).toContain(
      "repos/Synap-core/backend/pulls/1/update-branch"
    );
  });
  it("a sweep's failed writes are warnings: the pass stays green", async () => {
    const { r, out } = await pass({
      prs: [spr(1), spr(2, { mergeable: "CONFLICTING" })],
      refuseUpdate: true,
      refuseComment: true,
    });
    expect(r.code).toBe(0);
    expect(r.failures).toBe(0);
    expect(r.swept.warnings).toBeGreaterThan(0);
    expect(out).toMatch(
      /::warning::#1 stale sweep: main could not be brought in/
    );
  });
  it("the variable reaches the sweep: STALE_DRAFT_CLOSE=true closes, anything else does not", async () => {
    const draft = () => spr(1, { isDraft: true });
    const on = await pass({
      prs: [draft()],
      vars: { STALE_DRAFT_CLOSE: "true" },
    });
    expect(on.r.swept.closed).toEqual([1]);
    for (const v of [undefined, "", "false", "TRUE", "1"]) {
      const off = await pass({
        prs: [draft()],
        vars: v === undefined ? {} : { STALE_DRAFT_CLOSE: v },
      });
      expect(off.r.swept.closed, String(v)).toEqual([]);
    }
  });
});
