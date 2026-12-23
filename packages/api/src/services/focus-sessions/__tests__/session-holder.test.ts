/**
 * `deriveSessionHolder` — the one "who has it" rule, pure. Pinned: each
 * source's own word maps onto ONE wait kind (no new state set), and the
 * holder's `kind` is that word's ball:
 *   - a session that ended is held by nobody;
 *   - the external agent's status: running / pending_start / needs_input;
 *   - a live runner's state, the most urgent first, a roster agent's first;
 *     a runner that names no state is judged by the live rule;
 *   - the roster's last-added agent by the live rule on the AGENT's clock
 *     (a person's act moves `lastAt`, never `lastAgentWorkAt`);
 *   - an agent not at work, with the person's wait leading: handed back;
 *   - nobody on it: nobody (no_agent).
 * The read side (agents named, a failed read) is pinned on PGlite in
 * `session-holder.pglite.test.ts`.
 */
import { describe, it, expect } from "vitest";
import type { RunnerState, WaitingOnMark } from "@synap-core/types/units";
import {
  deriveSessionHolder,
  holderWithPlaybookRun,
  newestRun,
  playbookRunAsRunner,
  type SessionHolderFacts,
} from "../session-holder.js";
import type { SessionExternalAgent } from "../../agent-dispatch/session-external-agent.js";

const NOW = Date.parse("2026-11-01T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const A = "agent-a";
const B = "agent-b";

const BASE: SessionHolderFacts = {
  session: { status: "active", agentIds: [A], expectedOutputs: [] },
  externalAgent: null,
  runners: [],
  live: {
    turnInFlight: false,
    since: null,
    lastAt: null,
    lastAgentWorkAt: null,
  },
  waitingOn: [],
  now: NOW,
};
const facts = (over: Partial<SessionHolderFacts> = {}): SessionHolderFacts => ({
  ...BASE,
  ...over,
  session: { ...BASE.session, ...over.session },
});

const runner = (
  agentUserId: string | null,
  state: RunnerState | null,
  live = true
) => ({
  agentUserId,
  state,
  live,
  stateSince: ago(30_000),
  lastSeenAt: ago(10_000),
});

const ext = (status: SessionExternalAgent["status"]): SessionExternalAgent =>
  ({
    runId: "run-1",
    runStatus: "running",
    agentUserId: B,
    agentName: "Acme",
    provider: "acme",
    status,
    proposalId: null,
    url: null,
    prUrl: null,
    branch: null,
    previewUrl: null,
    summary: null,
    pollError: null,
    cancelStopsAgent: null,
    reportedAt: {},
    polledAt: null,
    startedAt: ago(600_000),
    lastNewsAt: ago(60_000),
    quietAfterMs: null,
  }) as SessionExternalAgent;

const owedAnswer: WaitingOnMark[] = [
  {
    reason: "input",
    count: 1,
    refs: [{ kind: "slot", label: "Pick a cover", waitKind: "answer" }],
  },
];

describe("deriveSessionHolder", () => {
  it("an ended session is held by nobody, whatever else is on it", () => {
    for (const status of ["closed", "failed", "cancelled"]) {
      const h = deriveSessionHolder(
        facts({
          session: {
            status,
            agentIds: [A],
            expectedOutputs: [],
            closedAt: ago(5_000),
          },
          runners: [runner(A, "busy")],
        })
      );
      expect(h).toMatchObject({
        kind: "nobody",
        waitKind: null,
        reason: "ended",
        agentUserId: null,
        since: ago(5_000),
        source: { from: "session", status },
      });
    }
  });

  it("the external agent's status maps onto one wait kind", () => {
    expect(
      deriveSessionHolder(facts({ externalAgent: ext("running") }))
    ).toMatchObject({
      kind: "agent",
      waitKind: "agent_work",
      agentUserId: B,
      since: ago(60_000),
      source: { from: "external_agent", status: "running" },
    });
    expect(
      deriveSessionHolder(facts({ externalAgent: ext("pending_start") }))
    ).toMatchObject({ kind: "person", waitKind: "approval", agentUserId: B });
    expect(
      deriveSessionHolder(facts({ externalAgent: ext("needs_input") }))
    ).toMatchObject({ kind: "person", waitKind: "answer", agentUserId: B });
    // A finished dispatch holds nothing: the roster decides.
    expect(
      deriveSessionHolder(facts({ externalAgent: ext("done") }))
    ).toMatchObject({
      kind: "agent",
      waitKind: "agent_stopped",
      agentUserId: A,
    });
  });

  it("a live runner's word: needs_permission over busy over idle, a roster agent's first", () => {
    expect(
      deriveSessionHolder(facts({ runners: [runner(A, "busy")] }))
    ).toMatchObject({
      kind: "agent",
      waitKind: "agent_work",
      agentUserId: A,
      since: ago(30_000),
      source: { from: "runner", state: "busy" },
    });
    expect(
      deriveSessionHolder(
        facts({ runners: [runner(A, "idle"), runner(A, "needs_permission")] })
      )
    ).toMatchObject({ kind: "person", waitKind: "approval", agentUserId: A });
    expect(
      deriveSessionHolder(facts({ runners: [runner(A, "idle")] }))
    ).toMatchObject({ kind: "agent", waitKind: "agent_stopped" });
    // B is not on the roster: A's runner holds it even though B is busier.
    expect(
      deriveSessionHolder(
        facts({ runners: [runner(B, "busy"), runner(A, "idle")] })
      )
    ).toMatchObject({ agentUserId: A, waitKind: "agent_stopped" });
    // A runner past its live window, or a person's own key, holds nothing.
    expect(
      deriveSessionHolder(
        facts({
          session: { status: "active", agentIds: [], expectedOutputs: [] },
          runners: [runner(B, "busy", false), runner(null, "busy")],
        })
      )
    ).toMatchObject({ kind: "nobody", reason: "no_agent" });
  });

  it("needs_answer: a question at the terminal is the person's answer, below a permission dialog", () => {
    expect(
      deriveSessionHolder(
        facts({ runners: [runner(A, "busy"), runner(A, "needs_answer")] })
      )
    ).toMatchObject({
      kind: "person",
      waitKind: "answer",
      agentUserId: A,
      since: ago(30_000),
      source: { from: "runner", state: "needs_answer" },
    });
    // The one order: a permission dialog outranks a question.
    expect(
      deriveSessionHolder(
        facts({
          runners: [runner(A, "needs_answer"), runner(A, "needs_permission")],
        })
      )
    ).toMatchObject({ kind: "person", waitKind: "approval" });
  });

  it("an ended runner is not live: with a roster the live rule reads agent_stopped, never nobody", () => {
    expect(
      deriveSessionHolder(facts({ runners: [runner(A, "ended", false)] }))
    ).toMatchObject({
      kind: "agent",
      waitKind: "agent_stopped",
      agentUserId: A,
      source: { from: "live", working: false },
    });
    // Only an empty roster reads nobody.
    expect(
      deriveSessionHolder(
        facts({
          session: { status: "active", agentIds: [], expectedOutputs: [] },
          runners: [runner(A, "ended", false)],
        })
      )
    ).toMatchObject({ kind: "nobody", reason: "no_agent" });
  });

  it("a runner that names no state is judged by the live rule", () => {
    expect(
      deriveSessionHolder(
        facts({
          runners: [runner(A, null)],
          live: {
            turnInFlight: false,
            since: null,
            lastAt: ago(10_000),
            lastAgentWorkAt: ago(10_000),
          },
        })
      )
    ).toMatchObject({
      kind: "agent",
      waitKind: "agent_work",
      source: { from: "live", working: true },
    });
  });

  it("the roster's last-added agent, on the agent's own clock", () => {
    const quiet = deriveSessionHolder(
      facts({
        session: { status: "active", agentIds: [B, A], expectedOutputs: [] },
        // A person approved something a minute ago; the agent last worked an hour ago.
        live: {
          turnInFlight: false,
          since: null,
          lastAt: ago(60_000),
          lastAgentWorkAt: ago(3_600_000),
        },
      })
    );
    expect(quiet).toMatchObject({
      kind: "agent",
      waitKind: "agent_stopped",
      agentUserId: A,
      since: ago(3_600_000),
      source: { from: "live", working: false },
    });
    const turn = deriveSessionHolder(
      facts({
        live: {
          turnInFlight: true,
          since: ago(20_000),
          lastAt: ago(20_000),
          lastAgentWorkAt: ago(3_600_000),
        },
      })
    );
    expect(turn).toMatchObject({
      kind: "agent",
      waitKind: "agent_work",
      since: ago(20_000),
    });
  });

  it("an agent not at work with the person's wait leading: handed back to the person", () => {
    const h = deriveSessionHolder(
      facts({
        session: {
          status: "active",
          agentIds: [A],
          expectedOutputs: [
            {
              key: "cover",
              label: "Pick a cover",
              kind: "decision",
              owner: "human",
              status: "pending",
              owedSince: ago(120_000),
            },
          ],
        },
        waitingOn: owedAnswer,
      })
    );
    expect(h).toMatchObject({
      kind: "person",
      waitKind: "answer",
      agentUserId: A,
      since: ago(120_000),
      source: { from: "waiting_on" },
    });
    // An agent at work keeps it, even with an answer owed.
    expect(
      deriveSessionHolder(
        facts({ runners: [runner(A, "busy")], waitingOn: owedAnswer })
      )
    ).toMatchObject({ kind: "agent", waitKind: "agent_work" });
  });

  it("an agent that only acted a moment ago yields to the review the person owes (finding 63bc678d)", () => {
    // An import run: its agent filed the proposal minutes ago (the live
    // rule reads "working"), and that proposal now waits for the person.
    const reviewOwed: WaitingOnMark[] = [
      {
        reason: "approval",
        count: 1,
        refs: [
          {
            kind: "proposal",
            id: "p-1",
            label: "Import 13 files",
            waitKind: "approval",
          },
        ],
      },
    ];
    const recent = {
      turnInFlight: false,
      since: null,
      lastAt: ago(240_000),
      lastAgentWorkAt: ago(240_000),
    };
    // Without the person's wait, the live rule's word stands.
    expect(deriveSessionHolder(facts({ live: recent }))).toMatchObject({
      kind: "agent",
      waitKind: "agent_work",
    });
    expect(
      deriveSessionHolder(facts({ live: recent, waitingOn: reviewOwed }))
    ).toMatchObject({
      kind: "person",
      waitKind: "approval",
      agentUserId: A,
      source: { from: "waiting_on" },
    });
    // A turn in flight, or a runner saying busy, is work, not a guess.
    expect(
      deriveSessionHolder(
        facts({
          live: { ...recent, turnInFlight: true, since: ago(5_000) },
          waitingOn: reviewOwed,
        })
      )
    ).toMatchObject({ kind: "agent", waitKind: "agent_work" });
    expect(
      deriveSessionHolder(
        facts({ runners: [runner(A, "busy")], waitingOn: reviewOwed })
      )
    ).toMatchObject({ kind: "agent", waitKind: "agent_work" });
  });

  it("nobody on it: nobody (no_agent), never a guess", () => {
    expect(
      deriveSessionHolder(
        facts({
          session: { status: "active", agentIds: [], expectedOutputs: [] },
        })
      )
    ).toEqual({
      kind: "nobody",
      waitKind: null,
      since: null,
      agentUserId: null,
      runner: null,
      source: { from: "roster" },
      reason: "no_agent",
    });
  });
});

describe("deriveSessionHolder — where the agent runs (runner)", () => {
  const at = (
    agentUserId: string,
    state: RunnerState | null,
    live: boolean,
    harness: string,
    model: string
  ) => ({
    ...runner(agentUserId, state, live),
    harness,
    model,
    provider: null,
    machineUserId: "machine-1",
    processHost: "devbox",
  });

  it("names the live runner the word came from, not the agent's other one", () => {
    // Most urgent first: needs_permission outranks busy, so THAT runner is it.
    const h = deriveSessionHolder(
      facts({
        runners: [
          at(A, "busy", true, "codex", "gpt-5"),
          at(A, "needs_permission", true, "claude-code", "claude-opus-4"),
        ],
      })
    );
    expect(h.source).toEqual({ from: "runner", state: "needs_permission" });
    expect(h.runner).toEqual({
      harness: "claude-code",
      model: "claude-opus-4",
      provider: null,
      machineUserId: "machine-1",
      processHost: "devbox",
      state: "needs_permission",
      stateSince: ago(30_000),
      lastSeenAt: ago(10_000),
      live: true,
      exitCode: null,
      verdict: null,
      verdictReason: null,
      reasonCode: null,
    });
  });

  it("an ended runner carries how it ended: its exit code, its verdict and the run's reason", () => {
    const h = deriveSessionHolder(
      facts({
        runners: [
          {
            ...at(A, "ended", false, "claude-code", "claude-opus-4"),
            exitCode: "0",
            verdict: "blocked",
            verdictReason: "a writable sandbox is needed",
          },
        ],
      })
    );
    expect(h.runner).toMatchObject({
      live: false,
      state: "ended",
      exitCode: "0",
      verdict: "blocked",
      verdictReason: "a writable sandbox is needed",
    });
  });

  it("no live runner: the agent's most recently seen one, marked not live", () => {
    const h = deriveSessionHolder(
      facts({
        runners: [
          at(B, "ended", false, "codex", "gpt-5"),
          at(A, "ended", false, "claude-code", "claude-sonnet-4"),
          at(A, "ended", false, "claude-code", "claude-opus-4"),
        ],
      })
    );
    expect(h.agentUserId).toBe(A);
    expect(h.runner).toMatchObject({
      harness: "claude-code",
      model: "claude-sonnet-4",
      live: false,
    });
  });

  it("no runner of that agent ever: none, never another agent's", () => {
    const h = deriveSessionHolder(
      facts({ runners: [at(B, "ended", false, "codex", "gpt-5")] })
    );
    expect(h.agentUserId).toBe(A);
    expect(h.runner).toBeNull();
  });

  it("a subagent's runner (shared agent user) is never the holder's runner nor its word", () => {
    // synap-bridge#2: a `claude-code-subagent` row carries its lead's
    // agentUserId; its urgent state must not stand in for the lead's.
    const h = deriveSessionHolder(
      facts({
        runners: [
          at(A, "needs_permission", true, "claude-code-subagent", "haiku"),
          at(A, "busy", true, "claude-code", "claude-opus-4"),
        ],
      })
    );
    expect(h.source).toEqual({ from: "runner", state: "busy" });
    expect(h.runner).toMatchObject({
      harness: "claude-code",
      state: "busy",
    });
  });

  it("only a subagent's runner: no runner, the roster's live rule decides", () => {
    const h = deriveSessionHolder(
      facts({
        runners: [at(A, "busy", true, "claude-code-subagent", "haiku")],
      })
    );
    expect(h.agentUserId).toBe(A);
    expect(h.source).toEqual({ from: "live", working: false });
    expect(h.runner).toBeNull();
  });

  it("a runner whose client named no harness or model reads unknown, never a default", () => {
    const h = deriveSessionHolder(facts({ runners: [runner(A, "busy")] }));
    expect(h.runner).toMatchObject({
      harness: null,
      model: null,
      machineUserId: null,
      processHost: null,
      state: "busy",
      live: true,
    });
  });
});

describe("a playbook run's own turns count as a run", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const started = new Date(NOW - 2 * DAY);

  it("an ended run reads as an ended runner with its verdict and reason", () => {
    const r = playbookRunAsRunner({
      status: "failed",
      startedAt: started,
      completedAt: new Date(NOW - 1000),
      error: "key cannot read pod health",
    });
    expect(r).toMatchObject({
      state: "ended",
      live: false,
      verdict: "failed",
      verdictReason: "key cannot read pod health",
      stateSince: new Date(NOW - 1000).toISOString(),
    });
  });

  it("a blocked or waiting run reads blocked; a completed one done", () => {
    const at = { startedAt: started, completedAt: started };
    expect(playbookRunAsRunner({ status: "blocked", ...at })?.verdict).toBe(
      "blocked"
    );
    expect(
      playbookRunAsRunner({ status: "waiting_on_you", ...at })?.verdict
    ).toBe("blocked");
    expect(playbookRunAsRunner({ status: "completed", ...at })?.verdict).toBe(
      "done"
    );
  });

  it("a run still going is no ending", () => {
    expect(
      playbookRunAsRunner({ status: "running", startedAt: started })
    ).toBeNull();
  });

  it("the last run is the newer of the roster runner and the run", () => {
    const old = playbookRunAsRunner({
      status: "blocked",
      startedAt: new Date(NOW - 5 * DAY),
      completedAt: new Date(NOW - 5 * DAY),
    });
    const fresh = playbookRunAsRunner({
      status: "completed",
      startedAt: new Date(NOW - 1000),
      completedAt: new Date(NOW - 1000),
    });
    expect(newestRun(old, fresh)).toBe(fresh);
    expect(newestRun(fresh, old)).toBe(fresh);
    expect(newestRun(null, old)).toBe(old);
    expect(newestRun(old, null)).toBe(old);
  });
});

describe("holderWithPlaybookRun — who runs it when a run's turns ran last", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const verdict = {
    kind: "person" as const,
    waitKind: "agent_not_running" as const,
    since: ago(DAY),
    agentUserId: A,
    runner: null,
    source: { from: "nobody_running" as const },
  };
  const oldRunner = {
    harness: null,
    model: null,
    provider: null,
    machineUserId: null,
    processHost: null,
    state: "ended" as const,
    stateSince: ago(5 * DAY),
    lastSeenAt: ago(5 * DAY),
    live: false,
    exitCode: null,
    verdict: "blocked",
    verdictReason: null,
    reasonCode: null,
  };
  const run = (status: string, over = {}) => ({
    status,
    startedAt: ago(DAY / 2),
    completedAt: status === "running" ? null : ago(1000),
    agentUserId: null,
    ...over,
  });

  it("a running run is who runs it: working, Synap AI, the roster agent kept", () => {
    const v = holderWithPlaybookRun(verdict, oldRunner, run("running"));
    expect(v).toMatchObject({
      kind: "agent",
      waitKind: "agent_work",
      agentUserId: A,
      runner: null,
      executor: { agentUserId: null, status: "running" },
      // An existing source arm: the dependents read the union exhaustively.
      source: { from: "live", working: true },
    });
  });

  it("a run waiting on the person reads as the person's answer", () => {
    const v = holderWithPlaybookRun(verdict, null, run("waiting_on_you"));
    expect(v).toMatchObject({
      kind: "person",
      waitKind: "answer",
      source: { from: "waiting_on" },
    });
  });

  it("an ended newer run is the last run with its verdict, never not running", () => {
    const v = holderWithPlaybookRun(
      verdict,
      oldRunner,
      run("failed", { error: "boom", agentUserId: B, agentName: "Scout" })
    );
    expect(v.waitKind).toBe("agent_stopped");
    expect(v.source).toEqual({ from: "live", working: false });
    expect(v.runner).toMatchObject({
      verdict: "failed",
      verdictReason: "boom",
    });
    expect(v.executor).toEqual({
      agentUserId: B,
      name: "Scout",
      status: "failed",
    });
  });

  it("an older run leaves the verdict and the runner as they were", () => {
    const fresh = { ...oldRunner, stateSince: ago(100), lastSeenAt: ago(100) };
    const v = holderWithPlaybookRun(verdict, fresh, run("completed"));
    expect(v.waitKind).toBe("agent_not_running");
    expect(v.runner).toBe(fresh);
    expect(v.executor).toBeUndefined();
  });
});
