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
import { CANNOT_RUN_DOORS } from "@synap-core/types/vocabulary";
import {
  GITHUB_PUSH_ANCHOR,
  cannotRunDoorHref,
  cannotRunOf,
  handOffCandidates,
  handOffRefusalWords,
  handOverInput,
  noTakerDoor,
  wakeFixDoor,
  liveRunsOf,
  notRunningActs,
  notRunningFixOf,
  runningByAgent,
  runsMove,
  sessionRunView,
  waitingRunsOf,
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

  it("a run that took over from a replaced one says so, naming the computer the pod read", () => {
    const took = (computer: string | null) =>
      sessionRunView(
        ok(
          holder({
            runner: {
              ...holder({}).runner!,
              tookOver: {
                epoch: 2,
                from: { computer, lastSeenAt: "2026-12-09T08:02:00.000Z" },
              },
            },
          })
        )
      );
    expect(took("old-laptop")).toMatchObject({
      kind: "live",
      tookOver: {
        epoch: 2,
        computer: "old-laptop",
        stoppedAt: "2026-12-09T08:02:00.000Z",
      },
    });
    expect(took(null)).toMatchObject({
      tookOver: { epoch: 2, computer: null },
    });
    // A run that replaced none carries no line (the live view above is exact).
    expect(sessionRunView(ok(holder({})))).not.toHaveProperty("tookOver");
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
            verdictReason: "the tests did not build",
          },
        })
      )
    );
    expect(view).toMatchObject({
      kind: "ended",
      endedAt: "2026-12-09T10:00:00.000Z",
      verdict: "failed",
      reason: "the tests did not build",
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

  it("a handed session no run of it ever picked up: not running, no last run (not started yet)", () => {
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
      lastRun: null,
    });
  });

  // Finding 86dca58d: Codex ran three times (no result, blocked, done) and
  // the line still said "Nothing has picked it up since it was handed over".
  // Rules out: a run that DID run dropped from the not-running line, its
  // verdict or its reason lost.
  it.each([
    ["done", null, "0"],
    ["blocked", "a writable sandbox is needed", "0"],
    ["failed", null, "1"],
    [null, null, null],
  ] as const)(
    "a handed session nobody runs NOW, whose run ended %s: not running, with that last run",
    (verdict, reason, exitCode) => {
      const view = sessionRunView(
        ok(
          holder({
            waitKind: "agent_not_running",
            runner: {
              live: false,
              state: "ended",
              stateSince: "2026-12-09T10:00:00.000Z",
              lastSeenAt: "2026-12-09T09:59:00.000Z",
              exitCode,
              verdict,
              verdictReason: reason,
            },
          })
        )
      );
      expect(view).toMatchObject({
        kind: "not_running",
        label: "Agent not running",
        lastRun: {
          endedAt: "2026-12-09T10:00:00.000Z",
          verdict,
          reason,
          exitCode,
        },
      });
    }
  );

  // 0557: the pod refused the run its GitHub pass; the line said only
  // "Agent not running". Rules out: the held reason dropped, a transient one
  // shown as blocking, a door pod admin has no page for drawn as a link.
  it("a handed session whose last run carries a HELD cannot-run code: its line and the page that clears it", () => {
    const ended = (reasonCode: string | null) =>
      sessionRunView(
        ok(
          holder({
            waitKind: "agent_not_running",
            runner: {
              live: false,
              state: "ended",
              stateSince: "2026-12-09T10:00:00.000Z",
              lastSeenAt: "2026-12-09T09:59:00.000Z",
              verdict: "blocked",
              verdictReason: "GITHUB_PUSH_NOT_GRANTED: not allowed",
              reasonCode,
            },
          })
        )
      );
    expect(ended("GITHUB_PUSH_NOT_GRANTED")).toMatchObject({
      kind: "not_running",
      label: "Agent not running",
      cannotRun: {
        code: "GITHUB_PUSH_NOT_GRANTED",
        href: `/settings/review#${GITHUB_PUSH_ANCHOR}`,
      },
    });
    expect(ended("CODE_HOST_NOT_CONNECTED")).toMatchObject({
      cannotRun: {
        code: "CODE_HOST_NOT_CONNECTED",
        href: "/settings/review#code-host",
      },
    });
    // Transient, unknown or none: nothing beyond "Agent not running".
    expect(ended("GITHUB_MINT_FAILED")).toMatchObject({ cannotRun: null });
    expect(ended("NOPE")).toMatchObject({ cannotRun: null });
    expect(ended(null)).toMatchObject({ cannotRun: null });
  });

  it("every cannot-run door but the hand-off maps to a pod admin page", () => {
    expect(cannotRunDoorHref("pod-admin:settings/review#github-push")).toBe(
      "/settings/review#github-push"
    );
    expect(cannotRunDoorHref("pod-admin:settings/updates")).toBe("/updates");
    expect(cannotRunDoorHref("cp:mint-enabled")).toBe(
      "/settings/review#code-host"
    );
    expect(cannotRunDoorHref("session:hand-off")).toBeNull();
    expect(cannotRunDoorHref("pod-admin:nowhere")).toBeNull();
    expect(cannotRunDoorHref(null)).toBeNull();
    for (const door of CANNOT_RUN_DOORS) {
      const href = cannotRunDoorHref(door);
      if (href !== null) expect(href.startsWith("/")).toBe(true);
    }
    expect(cannotRunOf("GITHUB_MINT_DISABLED")).toEqual({
      code: "GITHUB_MINT_DISABLED",
      href: "/settings/review#code-host",
    });
  });

  it("no agent, or a closed session's agent with no runner: nothing to tell", () => {
    expect(sessionRunView(ok(holder({ agent: null })))).toEqual({
      kind: "none",
    });
    expect(
      sessionRunView(
        ok(holder({ waitKind: "agent_stopped", runner: null })),
        false
      )
    ).toEqual({ kind: "none" });
    // Handed back to the person: not starting, nothing to tell here.
    expect(
      sessionRunView(ok(holder({ waitKind: "answer", runner: null })))
    ).toEqual({ kind: "none" });
  });

  // Lane U2 (journey gap): an open session with no agent offered nothing.
  // Rules out: inviting a hand-over on a closed session, on one the person
  // holds (handed back), or on a holder this pod did not classify.
  it("open with no agent on it at all: unhanded; closed or someone's move: nothing", () => {
    const nobody = { kind: "nobody", reason: "no_agent", agent: null };
    expect(sessionRunView(ok(holder(nobody)))).toEqual({ kind: "unhanded" });
    expect(sessionRunView(ok(holder(nobody)), false)).toEqual({
      kind: "none",
    });
    expect(sessionRunView(ok(holder({ ...nobody, reason: "ended" })))).toEqual({
      kind: "none",
    });
    expect(sessionRunView(ok(holder({ kind: "person", agent: null })))).toEqual(
      { kind: "none" }
    );
    expect(sessionRunView(ok(holder({ agent: null })))).toEqual({
      kind: "none",
    });
  });

  it("handed, no run of it yet: starting, with its agent (never a vanished line)", () => {
    expect(
      sessionRunView(ok(holder({ waitKind: "agent_stopped", runner: null })))
    ).toMatchObject({
      kind: "starting",
      agent: { id: A, name: "Claude" },
      computer: { id: PC, name: "devbox" },
    });
  });

  it("working by the live rule with no runner row: live, never starting", () => {
    expect(
      sessionRunView(ok(holder({ waitKind: "agent_work", runner: null })))
    ).toMatchObject({ kind: "live", label: "Agent at work" });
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

describe("sessionRunView — a playbook run under its own executor", () => {
  const ended = {
    live: false,
    state: "ended",
    stateSince: "2026-12-22T10:00:00.000Z",
    lastSeenAt: "2026-12-22T10:00:00.000Z",
    exitCode: null,
    verdict: "failed",
  };

  it("working: names Synap AI for this playbook, not the roster agent or its computer", () => {
    const view = sessionRunView(
      ok(
        holder({
          runner: null,
          executor: { agentUserId: null, name: null, status: "running" },
        })
      )
    );
    expect(view).toMatchObject({
      kind: "live",
      agent: { name: "Synap AI, for this playbook" },
      computer: null,
    });
  });

  it("names the agent the run carries", () => {
    const view = sessionRunView(
      ok(
        holder({
          runner: null,
          executor: { agentUserId: B, name: "Scout", status: "running" },
        })
      )
    );
    expect(view).toMatchObject({
      kind: "live",
      agent: { id: B, name: "Scout" },
    });
  });

  it("waiting on the person's answer reads live and asking, never not running", () => {
    const view = sessionRunView(
      ok(
        holder({
          waitKind: "answer",
          runner: null,
          executor: { agentUserId: null, name: null, status: "waiting_on_you" },
        })
      )
    );
    expect(view.kind).toBe("live");
  });

  it("ended: the run's own ending is the last run", () => {
    const view = sessionRunView(
      ok(
        holder({
          waitKind: "agent_stopped",
          runner: ended,
          executor: { agentUserId: null, name: null, status: "failed" },
        })
      )
    );
    expect(view).toMatchObject({
      kind: "ended",
      agent: { name: "Synap AI, for this playbook" },
      verdict: "failed",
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

// Lane U2 (journey gap: agent and computer pages not live). Rules out a
// blind timer (a settled list polled forever) and a handed session nobody
// runs vanishing from its agent's page.
describe("runsMove / waitingRunsOf", () => {
  const starting = ok(holder({ waitKind: "agent_stopped", runner: null }));
  const nobodyRuns = ok(
    holder({ waitKind: "agent_not_running", runner: null })
  );
  const ended = ok(
    holder({
      waitKind: "agent_stopped",
      runner: {
        live: false,
        state: "ended",
        stateSince: null,
        lastSeenAt: null,
      },
    })
  );

  it("a list moves while a run is live or starting, never while settled", () => {
    expect(runsMove([{ id: "s1", holder: ok(holder({})) }])).toBe(true);
    expect(runsMove([{ id: "s1", holder: starting }])).toBe(true);
    expect(runsMove([{ id: "s1", holder: nobodyRuns }])).toBe(false);
    expect(runsMove([{ id: "s1", holder: ended }])).toBe(false);
    expect(runsMove([])).toBe(false);
    expect(
      runsMove([{ id: "s1", holder: { status: "unavailable", reason: "x" } }])
    ).toBe(false);
  });

  it("waiting to start: this agent's handed sessions nothing runs yet, each with its mark", () => {
    const rows = [
      { id: "s1", title: "Live", holder: ok(holder({})) },
      { id: "s2", title: "Handed", holder: starting },
      { id: "s3", title: "Nobody", holder: nobodyRuns },
      {
        id: "s4",
        title: "Other agent",
        holder: ok(
          holder({
            agent: agent(B),
            waitKind: "agent_not_running",
            runner: null,
          })
        ),
      },
      { id: "s5", title: "Ended", holder: ended },
    ];
    expect(
      waitingRunsOf(rows, A).map((w) => [w.sessionId, w.kind, w.label])
    ).toEqual([
      ["s2", "starting", null],
      ["s3", "not_running", "Agent not running"],
    ]);
    expect(waitingRunsOf(rows, B).map((w) => w.sessionId)).toEqual(["s4"]);
  });
});

describe("notRunningFixOf — the card's reason and the session page's fix", () => {
  const roster = (wake: {
    state: string;
    why: string | null;
  }): RosterAgentLike[] => [
    {
      agentUserId: A,
      name: "Claude",
      canTakeYourWork: true,
      paused: false,
      live: false,
      computer: { agentUserId: PC, name: "devbox" },
      wake,
      allowedWork: ["code"],
    },
  ];
  const at = {
    agentHref: "/open/agent/a",
    computerHref: (id: string) => `/devices/${id}`,
    marketplaceHref: "/marketplace",
  };

  it("why it can't start and the computer card its fix is made on", () => {
    expect(
      notRunningFixOf(roster({ state: "cant_wake", why: "wakes_off" }), A, at)
    ).toMatchObject({
      why: "wakes_off",
      door: { kind: "computer", href: `/devices/${PC}#start-agents` },
    });
  });

  it("an agent that could start, or one not on the roster: no reason, no door", () => {
    expect(
      notRunningFixOf(roster({ state: "awake", why: null }), A, at)
    ).toMatchObject({ why: null, door: null });
    expect(notRunningFixOf([], A, at)).toEqual({
      own: null,
      why: null,
      door: null,
    });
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
      handOffCandidates(list, { work: "code", except: A }).map(
        (a) => a.agentUserId
      )
    ).toEqual(["live", "idle"]);
  });

  it("never one that does not take the session's work (the pod would refuse it wrong_work)", () => {
    const list = [
      roster({ agentUserId: "folder", allowedWork: ["work-folder"] }),
      roster({ agentUserId: "none", allowedWork: [] }),
      roster({ agentUserId: "code", allowedWork: ["code"] }),
    ];
    expect(
      handOffCandidates(list, { work: "code", except: A }).map(
        (a) => a.agentUserId
      )
    ).toEqual(["code"]);
    expect(
      handOffCandidates(list, { work: "work-folder", except: A }).map(
        (a) => a.agentUserId
      )
    ).toEqual(["folder"]);
  });

  it("handing over is one act: the new agent on, the one nobody runs off", () => {
    expect(handOverInput("s1", B, A)).toEqual({
      id: "s1",
      agentId: B,
      removeAgentId: A,
    });
  });

  it("another agent that takes it leads; the wake fix is the other act", () => {
    expect(
      notRunningActs({
        wake: { state: "cant_wake", why: "computer_offline" },
        fixHref: "/computers/x",
        candidates: 2,
      })
    ).toEqual({ primary: "hand_off", secondary: "fix_wake" });
    expect(
      notRunningActs({
        wake: { state: "cant_wake", why: "computer_offline" },
        fixHref: "/computers/x",
        candidates: 0,
      })
    ).toEqual({ primary: "fix_wake", secondary: null });
  });

  // MUST 1 (audit, 10 Dec 2026): "Resume it" only linked to the agent's
  // page; a paused agent is resumed right here, with Undo.
  it("a paused agent is resumed in place, never sent to its page", () => {
    expect(
      notRunningActs({
        wake: { state: "cant_wake", why: "paused" },
        fixHref: null,
        candidates: 0,
      })
    ).toEqual({ primary: "resume", secondary: null });
    expect(
      notRunningActs({
        wake: { state: "cant_wake", why: "paused" },
        fixHref: null,
        candidates: 2,
      })
    ).toEqual({ primary: "hand_off", secondary: "resume" });
  });

  it("with no fix page, another agent leads; with none, no act at all", () => {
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

describe("wakeFixDoor — THE page each wake refusal's fix names", () => {
  const at = {
    agentHref: "/open/agent/a",
    computerHref: (id: string) => `/devices/${id}`,
    computerId: "c1",
    marketplaceHref: "/marketplace",
  };
  // Lane B1: no_computer = the agent is on no computer: it is moved onto
  // one from its own page, never sent to the Computers list.
  it.each([
    ["paused", null],
    ["no_template", { kind: "marketplace", href: "/marketplace" }],
    ["no_computer", { kind: "move", href: "/open/agent/a#computer" }],
    ["no_waker", { kind: "computer", href: "/devices/c1#start-agents" }],
    [
      "computer_offline",
      { kind: "computer", href: "/devices/c1#start-agents" },
    ],
    ["wakes_off", { kind: "computer", href: "/devices/c1#start-agents" }],
    ["cli_outdated", { kind: "computer", href: "/devices/c1#update" }],
    ["binding_broken", null],
    ["no_template_wake", null],
    [null, null],
  ])("%s → %j", (why, door) => {
    expect(wakeFixDoor(why, at)).toEqual(door);
  });

  it("a computer reason with no computer, and a self page, have no door", () => {
    expect(wakeFixDoor("wakes_off", { ...at, computerId: null })).toBeNull();
    expect(wakeFixDoor("no_computer", { ...at, agentHref: null })).toBeNull();
  });
});

describe("noTakerDoor — where to go when no agent takes the work", () => {
  const r = (over: Partial<RosterAgentLike>): RosterAgentLike => ({
    agentUserId: B,
    name: "Codex",
    canTakeYourWork: true,
    paused: false,
    live: false,
    computer: { agentUserId: PC, name: "devbox" },
    wake: { state: "can_wake", why: null },
    allowedWork: ["code"],
    ...over,
  });
  it("its own agent's computer first, then any agent's that refuses the work", () => {
    expect(
      noTakerDoor(
        [
          r({}),
          r({ agentUserId: A, computer: { agentUserId: "c2", name: "mac" } }),
        ],
        A,
        "work-folder"
      )
    ).toEqual({ kind: "takes", computerId: "c2", computerName: "mac" });
    expect(noTakerDoor([r({})], A, "work-folder")).toEqual({
      kind: "takes",
      computerId: PC,
      computerName: "devbox",
    });
  });
  it("no computer to change: the Agents page", () => {
    expect(noTakerDoor([r({ computer: null })], A, "work-folder")).toEqual({
      kind: "agents",
    });
    expect(noTakerDoor([], A, "code")).toEqual({ kind: "agents" });
  });
});

describe("handOffRefusalWords — the pod's typed reason, in the person's words", () => {
  it("wrong_work names the work and what the agent takes, in en and fr", () => {
    expect(
      handOffRefusalWords("wrong_work", {
        who: "Codex",
        work: "work-folder",
        takes: ["code"],
      })
    ).toBe(
      "Codex does not take playbook runs over pod data: it takes code work only."
    );
    expect(
      handOffRefusalWords("paused", {
        who: "Codex",
        work: "code",
        takes: [],
        locale: "fr",
      })
    ).toMatch(/^Codex est en pause/);
  });
  it("no typed reason: null, never the pod's raw sentence", () => {
    expect(
      handOffRefusalWords(undefined, { who: "x", work: "code", takes: [] })
    ).toBeNull();
    expect(
      handOffRefusalWords("synap_list_agents", {
        who: "x",
        work: "code",
        takes: [],
      })
    ).toBeNull();
  });
});
