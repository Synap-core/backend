/**
 * Who is running a session, as pod admin reads the pod's ONE holder read.
 *
 * Rules out: a failed holder read drawn as "nobody runs it"; another agent's
 * live run shown on this agent's page or row; an ended run that loses how it
 * ended; a session nobody runs offering to hand it to the agent that does not
 * run, to a paused one or to one that cannot be woken; the hand-off leading
 * when the pod knows why the agent cannot wake and where to fix it.
 */
import { describe, expect, it } from "vitest";
import {
  handOffCandidates,
  handOverInput,
  liveRunsOf,
  notRunningActs,
  runningByAgent,
  sessionRunView,
  type HolderLike,
  type RosterAgentLike,
} from "./agent-runs";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "a0000000-0000-4000-8000-00000000000b";
const PC = "c0000000-0000-4000-8000-000000000001";

const agent = (id = A) => ({
  agentUserId: id,
  name: id === A ? "Claude" : "Codex",
  displayName: "Claude Code on devbox",
  computer: { agentUserId: PC, name: "devbox" },
});

const holder = (over: Partial<HolderLike>): HolderLike => ({
  waitKind: "agent_work",
  since: "2026-12-09T09:00:00.000Z",
  agent: agent(),
  runner: {
    live: true,
    state: "busy",
    stateSince: "2026-12-09T09:30:00.000Z",
    lastSeenAt: "2026-12-09T09:31:00.000Z",
    exitCode: null,
    verdict: null,
  },
  ...over,
});

const ok = (h: HolderLike) => ({ status: "ok" as const, holder: h });

describe("sessionRunView", () => {
  it("a failed holder read is failed, never nothing", () => {
    expect(
      sessionRunView({ status: "unavailable", reason: "runners" })
    ).toEqual({ kind: "failed" });
    expect(sessionRunView(undefined)).toEqual({ kind: "failed" });
  });

  it("the live run: the agent, its computer, its word and since when", () => {
    expect(sessionRunView(ok(holder({})))).toEqual({
      kind: "live",
      agent: { id: A, name: "Claude" },
      computer: { id: PC, name: "devbox" },
      tone: "ai",
      label: "Working",
      since: "2026-12-09T09:30:00.000Z",
    });
  });

  it("an ended run keeps its verdict and exit code", () => {
    const view = sessionRunView(
      ok(
        holder({
          waitKind: "agent_stopped",
          runner: {
            live: false,
            state: "ended",
            stateSince: "2026-12-09T10:00:00.000Z",
            lastSeenAt: "2026-12-09T10:00:00.000Z",
            exitCode: "1",
            verdict: "failed",
          },
        })
      )
    );
    expect(view).toMatchObject({
      kind: "ended",
      endedAt: "2026-12-09T10:00:00.000Z",
      verdict: "Failed",
      exitCode: "1",
    });
  });

  it("an ended run that said nothing reads nothing, never a guessed verdict", () => {
    const view = sessionRunView(
      ok(
        holder({
          waitKind: "agent_stopped",
          runner: {
            live: false,
            state: "ended",
            stateSince: null,
            lastSeenAt: "2026-12-09T10:00:00.000Z",
          },
        })
      )
    );
    expect(view).toMatchObject({
      kind: "ended",
      endedAt: "2026-12-09T10:00:00.000Z",
      verdict: null,
      exitCode: null,
    });
  });

  it("a handed session nobody runs reads not running, even with an old runner", () => {
    const view = sessionRunView(
      ok(
        holder({
          waitKind: "agent_not_running",
          runner: null,
        })
      )
    );
    expect(view).toMatchObject({
      kind: "not_running",
      agent: { id: A, name: "Claude" },
      label: "Agent not running",
      tone: "primary",
    });
  });

  it("no agent, or an agent with no runner ever: nothing to tell", () => {
    expect(sessionRunView(ok(holder({ agent: null })))).toEqual({
      kind: "none",
    });
    expect(
      sessionRunView(ok(holder({ waitKind: "agent_stopped", runner: null })))
    ).toEqual({ kind: "none" });
  });

  it("an agent with no name is named by its display name", () => {
    const view = sessionRunView(
      ok(holder({ agent: { ...agent(), name: null, computer: null } }))
    );
    expect(view).toMatchObject({
      agent: { name: "Claude Code on devbox" },
      computer: null,
    });
  });
});

describe("liveRunsOf / runningByAgent", () => {
  const rows = [
    { id: "s1", title: "Ship takes", holder: ok(holder({})) },
    {
      id: "s2",
      title: "Codex work",
      holder: ok(holder({ agent: agent(B) })),
    },
    {
      id: "s3",
      title: "Done earlier",
      holder: ok(
        holder({
          runner: {
            live: false,
            state: "ended",
            stateSince: null,
            lastSeenAt: null,
          },
        })
      ),
    },
    {
      id: "s4",
      title: "Unread",
      holder: { status: "unavailable" as const, reason: "x" },
    },
    { id: "s5", title: null, goal: "Second run\nmore", holder: ok(holder({})) },
  ];

  it("only this agent's live runs, in the list's order", () => {
    expect(liveRunsOf(rows, A).map((r) => [r.sessionId, r.title])).toEqual([
      ["s1", "Ship takes"],
      ["s5", "Second run"],
    ]);
    expect(liveRunsOf(rows, B).map((r) => r.sessionId)).toEqual(["s2"]);
  });

  it("each agent's first live run", () => {
    const by = runningByAgent(rows);
    expect(by.get(A)?.sessionId).toBe("s1");
    expect(by.get(B)?.sessionId).toBe("s2");
    expect(by.size).toBe(2);
  });
});

describe("a session nobody runs: who else, and which act leads", () => {
  const roster = (over: Partial<RosterAgentLike>): RosterAgentLike => ({
    agentUserId: B,
    name: "Codex",
    canTakeYourWork: true,
    paused: false,
    live: false,
    computer: { agentUserId: PC, name: "devbox" },
    wake: { state: "can_wake", why: null },
    allowedWork: ["code", "work-folder"],
    ...over,
  });

  it("never the agent itself, a paused one, one that can't take the work or can't wake", () => {
    const list = [
      roster({ agentUserId: A }),
      roster({ agentUserId: "p", paused: true }),
      roster({ agentUserId: "n", canTakeYourWork: false }),
      roster({
        agentUserId: "w",
        wake: { state: "cant_wake", why: "no_waker" },
      }),
      roster({ agentUserId: "idle" }),
      roster({ agentUserId: "live", live: true }),
    ];
    expect(
      handOffCandidates(list, A, "code").map((a) => a.agentUserId)
    ).toEqual(["live", "idle"]);
  });

  it("never one that does not take the session's work (the pod would refuse it wrong_work)", () => {
    const list = [
      roster({ agentUserId: "folder", allowedWork: ["work-folder"] }),
      roster({ agentUserId: "none", allowedWork: [] }),
      roster({ agentUserId: "code", allowedWork: ["code"] }),
    ];
    expect(
      handOffCandidates(list, A, "code").map((a) => a.agentUserId)
    ).toEqual(["code"]);
    expect(
      handOffCandidates(list, A, "work-folder").map((a) => a.agentUserId)
    ).toEqual(["folder"]);
  });

  it("handing over is one act: the new agent on, the one nobody runs off", () => {
    expect(handOverInput("s1", B, A)).toEqual({
      id: "s1",
      agentId: B,
      removeAgentId: A,
    });
  });

  it("its wake fix leads when the pod knows why and where", () => {
    expect(
      notRunningActs({
        wake: { state: "cant_wake", why: "computer_offline" },
        fixHref: "/computers/x",
        candidates: 2,
      })
    ).toEqual({ primary: "fix_wake", secondary: "hand_off" });
  });

  it("otherwise another agent leads; with none, no act at all", () => {
    expect(
      notRunningActs({
        wake: { state: "can_wake", why: null },
        fixHref: null,
        candidates: 1,
      })
    ).toEqual({ primary: "hand_off", secondary: null });
    expect(
      notRunningActs({
        wake: { state: "cant_wake", why: "no_template" },
        fixHref: null,
        candidates: 0,
      })
    ).toEqual({ primary: null, secondary: null });
  });
});
