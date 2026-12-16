import { describe, expect, it } from "vitest";
import { AGENT_BINDING_ERROR_CODES } from "@synap-core/types/agents";
import {
  addAgentNextStep,
  agentListMark,
  agentOwnerKey,
  agentOwnerOf,
  agentReviewHref,
  agentRunsOnOf,
  agentsByCreator,
  groupAgentsByRunsOn,
  yourAiMark,
  agentWakeLine,
  agentWakeSource,
  agentWakeView,
  buildAgentRoster,
  hostComputerHref,
  keyCountsLine,
  originLine,
  reachErrorSentence,
  standingLine,
  viaSynapAccount,
  type AgentRosterRowLike,
  type AgentWakeRowLike,
} from "./agent-roster";

const NOW = Date.parse("2026-10-12T12:00:00Z");
const rel = (iso: string) =>
  `${Math.round((NOW - Date.parse(iso)) / 86_400_000)}d ago`;

const row = (over: Partial<AgentRosterRowLike>): AgentRosterRowLike => ({
  id: "a1",
  name: "devbox-worker",
  lastSeenAt: null,
  host: null,
  activeKeys: 0,
  pendingKeys: 0,
  revokedKeys: 0,
  origin: "cli",
  createdByUserId: "u-owner",
  ...over,
});

function only(r: AgentRosterRowLike, viewer: string | null = "u-owner") {
  return buildAgentRoster([r], [], viewer, rel, NOW)[0]!;
}

describe("buildAgentRoster — status and sentence", () => {
  it("recently seen: healthy, says when and where", () => {
    const v = only(
      row({
        activeKeys: 1,
        lastSeenAt: "2026-10-11T12:00:00Z",
        host: "cli:devbox-01",
      })
    );
    expect(v.status).toEqual({ kind: "healthy", label: "Active" });
    expect(v.sentence).toBe("Seen 1d ago on devbox-01.");
    expect(v.needsReview).toBe(false);
  });

  it("names the computer it runs on instead of its key's host label", () => {
    const v = only(
      row({
        activeKeys: 1,
        lastSeenAt: "2026-10-11T12:00:00Z",
        host: "cli:devbox-01",
        hostComputer: { id: "c1", name: "Build box" },
      })
    );
    expect(v.sentence).toBe("Seen 1d ago on Build box.");
  });

  it("seen long ago: quiet, never green", () => {
    const v = only(row({ activeKeys: 1, lastSeenAt: "2026-09-30T12:00:00Z" }));
    expect(v.status).toEqual({ kind: "stale", label: "Quiet" });
    expect(v.sentence).toBe("Quiet — seen 12d ago.");
  });

  it("only key pending: needs approval, the row's action is Review", () => {
    const v = only(row({ pendingKeys: 1 }));
    expect(v.status).toEqual({ kind: "stale", label: "Needs approval" });
    expect(v.sentence).toBe("Waiting for your approval before it can connect.");
    expect(v.needsReview).toBe(true);
  });

  it("a live agent with another key waiting still asks for review", () => {
    const v = only(
      row({
        activeKeys: 1,
        pendingKeys: 1,
        lastSeenAt: "2026-10-11T12:00:00Z",
      })
    );
    expect(v.needsReview).toBe(true);
    expect(v.status.label).toBe("Needs approval");
    expect(v.sentence).toBe(
      "Seen 1d ago. Another key is waiting for your approval."
    );
  });

  it("an open connect request needs review even with no pending key", () => {
    expect(only(row({ pendingProposalId: "p1" })).needsReview).toBe(true);
  });

  it("revoked keys only: disconnected, down", () => {
    const v = only(row({ revokedKeys: 2, lastSeenAt: "2026-10-09T12:00:00Z" }));
    expect(v.status).toEqual({ kind: "down", label: "Disconnected" });
    expect(v.sentence).toBe("Disconnected — no live key. Last seen 3d ago.");
  });

  it("a live key never used is waiting; no key at all is noKey", () => {
    expect(only(row({ activeKeys: 1 })).sentence).toBe(
      "Has a key but has not called the pod yet."
    );
    expect(only(row({})).sentence).toBe("Never connected — it has no key yet.");
  });

  it("built-in agents are the pod's own", () => {
    const v = only(row({ builtIn: true, origin: "system" }));
    expect(v.status).toEqual({ kind: "unknown", label: "Built-in" });
    expect(v.direction).toBe("house");
  });
});

describe("buildAgentRoster — join and order", () => {
  it("joins standings on agentUserId and marks ownership by viewer", () => {
    const [v] = buildAgentRoster(
      [row({ id: "a1" })],
      [
        {
          agentUserId: "a1",
          approveRate: 0.5,
          refuseRate: 0.5,
          scoredTotal: 4,
        },
      ],
      "u-owner",
      rel,
      NOW
    );
    expect(v!.standing?.scoredTotal).toBe(4);
    expect(v!.ownedByViewer).toBe(true);
    expect(only(row({}), "someone-else").ownedByViewer).toBe(false);
    expect(only(row({ createdByUserId: null }), null).ownedByViewer).toBe(
      false
    );
  });

  it("puts rows that wait on a person first, then most recently seen", () => {
    const views = buildAgentRoster(
      [
        row({ id: "old", activeKeys: 1, lastSeenAt: "2026-10-01T00:00:00Z" }),
        row({ id: "new", activeKeys: 1, lastSeenAt: "2026-10-12T00:00:00Z" }),
        row({ id: "pending", pendingKeys: 1 }),
      ],
      [],
      null,
      rel,
      NOW
    );
    expect(views.map((v) => v.row.id)).toEqual(["pending", "new", "old"]);
  });
});

describe("lines", () => {
  it("standingLine needs at least one decision", () => {
    expect(standingLine(null)).toBeNull();
    expect(
      standingLine({
        agentUserId: "a",
        approveRate: 0,
        refuseRate: 0,
        scoredTotal: 0,
      })
    ).toBeNull();
    expect(
      standingLine({
        agentUserId: "a",
        approveRate: 0.7931,
        refuseRate: 0.2,
        scoredTotal: 1318,
      })
    ).toBe("79% approved of 1318 reviewed");
  });

  it("keyCountsLine shows only what exists", () => {
    expect(keyCountsLine(row({ activeKeys: 2, revokedKeys: 1 }))).toBe(
      "2 live · 1 revoked"
    );
    expect(keyCountsLine(row({}))).toBe("No keys");
  });

  it("originLine words known origins and stays silent otherwise", () => {
    expect(originLine("cli")).toMatch(/synap init/);
    expect(originLine(null)).toBeNull();
    expect(originLine("martian")).toBeNull();
  });

  it("a Synap account agent says so, whatever created_via the pod recorded (review bf96d410, lane B)", () => {
    expect(originLine("cli", "synap:account")).toMatch(/Synap account/);
    expect(originLine("cli", "antoine")).toMatch(/synap init/);
    expect(viaSynapAccount(row({ hostSeat: "synap:account" }))).toBe(true);
    expect(viaSynapAccount(row({ hostSeat: null }))).toBe(false);
    const [view] = buildAgentRoster(
      [row({ hostSeat: "synap:account" })],
      [],
      null,
      () => "now"
    );
    expect(view!.sentence).toMatch(/Through your Synap account\.$/);
  });

  it("agentsByCreator lists what removeByUserId would take", () => {
    const rows = [
      row({ id: "a", createdByUserId: "u1" }),
      row({ id: "b", createdByUserId: "u2" }),
      row({ id: "c", createdByUserId: "u1" }),
    ];
    expect(agentsByCreator(rows, "u1").map((r) => r.id)).toEqual(["a", "c"]);
  });
});

describe("agentReviewHref", () => {
  it("prefers the pending keys' approval page", () => {
    expect(
      agentReviewHref(
        row({
          approveUrl: "https://pod.example/approve-agents?keys=k1",
          pendingProposalId: "p1",
        })
      )
    ).toBe("https://pod.example/approve-agents?keys=k1");
  });

  it("falls back to its connect request in Review's Access view", () => {
    expect(agentReviewHref(row({ pendingProposalId: "p1" }))).toBe(
      "/review?type=access&focus=p1"
    );
    expect(agentReviewHref(row({}))).toBe("/review?type=access");
  });
});

describe("hostComputerHref", () => {
  it("opens the computer it runs on; null off a computer", () => {
    expect(
      hostComputerHref(row({ hostComputer: { id: "c 1", name: "devbox" } }))
    ).toBe("/devices/c%201");
    expect(hostComputerHref(row({ hostComputer: null }))).toBeNull();
    expect(hostComputerHref(row({}))).toBeNull();
  });
});

describe("reachErrorSentence", () => {
  it("words every known code and never leaks an unknown one", () => {
    const fallback = reachErrorSentence(undefined);
    for (const code of AGENT_BINDING_ERROR_CODES) {
      expect(reachErrorSentence(code)).not.toBe(fallback);
    }
    expect(reachErrorSentence("tool_inactive")).toBe(
      "The connector it was set up with is turned off."
    );
    expect(reachErrorSentence("something_new")).toBe(
      "The pod cannot reach it through its connector."
    );
    expect(reachErrorSentence(null)).toBe(
      "The pod cannot reach it through its connector."
    );
  });
});

describe("buildAgentRoster — a paused agent", () => {
  it("reads Paused and says it takes no work", () => {
    const v = only(
      row({
        activeKeys: 1,
        lastSeenAt: "2026-10-11T12:00:00Z",
        pausedAt: "2026-10-12T08:00:00Z",
      })
    );
    expect(v.status).toEqual({ kind: "stale", label: "Paused" });
    expect(v.sentence).toBe("Paused: it takes no work. Seen 1d ago.");
  });

  it("a waiting key still outranks the pause", () => {
    const v = only(
      row({ activeKeys: 1, pendingKeys: 1, pausedAt: "2026-10-12T08:00:00Z" })
    );
    expect(v.status.label).toBe("Needs approval");
  });

  it("null pausedAt is not paused", () => {
    const v = only(
      row({ activeKeys: 1, lastSeenAt: "2026-10-11T12:00:00Z", pausedAt: null })
    );
    expect(v.status.label).toBe("Active");
    expect(v.sentence).not.toContain("Paused");
  });
});

describe("agentWakeView — the pod's wake read, in words, with the fix's door", () => {
  const claude = {
    slug: "claude-code",
    label: "Claude Code",
    version: "0.26.0",
    wake: null,
    run: null,
  };
  const read = (agents: AgentWakeRowLike[]) =>
    agentWakeSource({ isLoading: false, isError: false, data: { agents } });
  const cant = (why: AgentWakeRowLike["wake"]["why"]) => ({
    state: "cant_wake" as const,
    how: null,
    why,
  });

  // Lane B1: no_computer = the agent is on no computer. There is nothing to
  // run a command on: the fix moves it onto one (its own page's Computer
  // section, so no door from the page to itself) and hands over no command.
  it("no computer: the reason and the fix to move it, no command", () => {
    const v = agentWakeView(
      row({}),
      read([
        { agentUserId: "a1", template: claude, wake: cant("no_computer") },
      ]),
      "darwin"
    );
    expect(v).toMatchObject({
      kind: "known",
      template: "Claude Code",
      state: "Can’t start",
      cantWake: true,
      why: "No computer",
      setup: null,
      fixHref: null,
    });
    expect(v.kind === "known" && v.fix).toMatch(/Move it onto the computer/);
    expect(agentWakeLine(v)).toBe("Claude Code · Can’t start: No computer");
  });

  // MUST 6 (audit, 10 Dec 2026): the Agents page handed a Windows computer
  // the macOS/Linux service command. The command is its OS's, from the ONE
  // rule the computer page reads (`setupCommandFor`).
  it("nothing on its computer starts agents: the command for that computer's OS, and its card", () => {
    const at = (platform: string | null) =>
      agentWakeView(
        row({ hostComputer: { id: "c1", name: "mac" } }),
        read([{ agentUserId: "a1", template: claude, wake: cant("no_waker") }]),
        platform
      );
    const mac = at("darwin");
    expect(mac).toMatchObject({
      kind: "known",
      setup: {
        command: "npm install -g @synap-core/cli@latest && synap waker install",
        note: null,
      },
    });
    expect(at("win32")).toMatchObject({
      setup: { command: "npx @synap-core/cli@latest waker" },
    });
    expect(at("linux")).toMatchObject({
      setup: { noteCommand: "sudo loginctl enable-linger $USER" },
    });
    // Its OS not known here: no guessed command; its computer's card has it.
    expect(at(null)).toMatchObject({ setup: null });
    // THE map (`wakeFixDoor`): its computer's Starts its agents card.
    expect(mac.kind === "known" && mac.fixHref).toBe(
      "/devices/c1#start-agents"
    );
    expect(mac.kind === "known" && mac.fix).not.toMatch(/waker/i);
  });

  it("computer offline: the door is its computer's page, no command", () => {
    const v = agentWakeView(
      row({ hostComputer: { id: "c1", name: "mac" } }),
      read([
        { agentUserId: "a1", template: claude, wake: cant("computer_offline") },
      ]),
      "darwin"
    );
    expect(v).toMatchObject({ kind: "known", setup: null });
    expect(v.kind === "known" && v.fixHref).toBe(
      `${hostComputerHref(row({ hostComputer: { id: "c1", name: "mac" } }))}#start-agents`
    );
  });

  it("no template: says so by name, and points at the catalog", () => {
    const v = agentWakeView(
      row({}),
      read([{ agentUserId: "a1", template: null, wake: cant("no_template") }])
    );
    expect(agentWakeLine(v)).toBe("Can’t start: No agent template");
    expect(v.kind === "known" && v.fix).toMatch(/Marketplace/);
    expect(v).toMatchObject({
      fixHref: "/marketplace",
      fixKind: "marketplace",
    });
  });

  it("awake: the state only, no reason, no fix", () => {
    const v = agentWakeView(
      row({}),
      read([
        {
          agentUserId: "a1",
          template: claude,
          wake: { state: "awake", how: "runner", why: null },
        },
      ])
    );
    expect(v).toMatchObject({
      kind: "known",
      cantWake: false,
      why: null,
      fix: null,
      setup: null,
    });
    expect(agentWakeLine(v)).toBe("Claude Code · Ready");
  });

  it("a pod's own agent with no template reads its state only, never 'No agent template'", () => {
    const v = agentWakeView(
      row({}),
      read([
        {
          agentUserId: "a1",
          template: null,
          wake: { state: "awake", how: "built_in", why: null },
        },
      ])
    );
    expect(agentWakeLine(v)).toBe("Ready");
  });

  it("a failed read is unavailable, never can't wake; loading or unlisted is unknown", () => {
    expect(
      agentWakeView(
        row({}),
        agentWakeSource({ isLoading: false, isError: true })
      )
    ).toEqual({ kind: "unavailable" });
    expect(
      agentWakeView(
        row({}),
        agentWakeSource({ isLoading: true, isError: false })
      )
    ).toEqual({ kind: "unknown" });
    expect(agentWakeView(row({ id: "other" }), read([]))).toEqual({
      kind: "unknown",
    });
    expect(agentWakeLine({ kind: "unavailable" })).toBeNull();
  });
});

// Variant A (founder, 10–11 Dec 2026): the list groups by how each agent
// runs, and marks only the exception.
describe("agentRunsOnOf / groupAgentsByRunsOn — how each agent runs", () => {
  const read = (agents: AgentWakeRowLike[]) =>
    agentWakeSource({ isLoading: false, isError: false, data: { agents } });
  const runner = (id: string): AgentWakeRowLike => ({
    agentUserId: id,
    template: null,
    wake: { state: "cant_wake", how: "runner", why: "no_computer" },
  });

  it("the pod's own is Managed by Synap; a person's Synap AI too", () => {
    const none = read([]);
    expect(agentRunsOnOf(row({ origin: "system" }), none)).toBe("managed");
    expect(
      agentRunsOnOf(row({ origin: "system", direction: "house" }), none)
    ).toBe("managed");
    expect(agentRunsOnOf(row({ isPersonalAgent: true }), none)).toBe("managed");
  });

  it("on a computer, or started through a computer's runner, is On a computer", () => {
    expect(
      agentRunsOnOf(row({ hostComputer: { id: "c1", name: "Mac" } }), read([]))
    ).toBe("computer");
    expect(agentRunsOnOf(row({ id: "t1" }), read([runner("t1")]))).toBe(
      "computer"
    );
  });

  it("anything else connects by itself — and so while the wake read loads or fails", () => {
    expect(agentRunsOnOf(row({}), read([]))).toBe("self");
    expect(agentRunsOnOf(row({}), { status: "loading" })).toBe("self");
    expect(agentRunsOnOf(row({}), { status: "failed" })).toBe("self");
  });

  it("groups keep the roster's order", () => {
    const views = buildAgentRoster(
      [
        row({ id: "m", origin: "system" }),
        row({ id: "c", hostComputer: { id: "c1", name: "Mac" } }),
        row({ id: "s1", name: "b" }),
        row({ id: "s2", name: "a" }),
      ],
      [],
      "u-owner",
      rel,
      NOW
    );
    const g = groupAgentsByRunsOn(views, read([]));
    expect(g.managed.map((v) => v.row.id)).toEqual(["m"]);
    expect(g.computer.map((v) => v.row.id)).toEqual(["c"]);
    expect(g.self.map((v) => v.row.id)).toEqual(["s2", "s1"]);
  });
});

describe("agentOwnerOf — who it works for", () => {
  it("a person's Synap AI works for that person; the pod's own for the pod", () => {
    expect(
      agentOwnerOf(row({ isPersonalAgent: true, createdByUserId: "u-lea" }))
    ).toEqual({ kind: "person", id: "u-lea" });
    expect(agentOwnerOf(row({ origin: "system" }))).toEqual({ kind: "pod" });
    expect(agentOwnerKey(row({ origin: "system" }))).toBe("pod");
  });

  it("an agent a person brought works for them; unrecorded is null, never guessed", () => {
    expect(agentOwnerOf(row({}))).toEqual({ kind: "person", id: "u-owner" });
    expect(agentOwnerOf(row({ createdByUserId: null }))).toBeNull();
    expect(agentOwnerKey(row({ createdByUserId: null }))).toBeNull();
  });
});

describe("agentListMark — the exception, not the default", () => {
  it("a healthy agent: a dot and when it was seen, no word", () => {
    const m = agentListMark(
      only(row({ activeKeys: 1, lastSeenAt: "2026-10-12T11:58:00Z" }))
    );
    expect(m).toMatchObject({
      tone: "success",
      word: null,
      seenAt: "2026-10-12T11:58:00.000Z",
      exception: null,
    });
    expect(m.label).toBe("Active");
  });

  it("a waiting key: Needs your OK (outranks a pause)", () => {
    const m = agentListMark(
      only(
        row({
          activeKeys: 1,
          pendingKeys: 1,
          pausedAt: "2026-10-01T00:00:00Z",
        })
      )
    );
    expect(m).toMatchObject({
      word: "Needs your OK",
      exception: "needs_your_ok",
      tone: "warning",
    });
  });

  it("paused: Paused", () => {
    const m = agentListMark(
      only(row({ activeKeys: 1, pausedAt: "2026-10-01T00:00:00Z" }))
    );
    expect(m).toMatchObject({ word: "Paused", exception: "paused" });
  });

  it("no live key: Not connected — never for the pod's own, which needs none", () => {
    const m = agentListMark(only(row({ revokedKeys: 2 })));
    expect(m).toMatchObject({
      word: "Not connected",
      exception: "not_connected",
    });
    expect(agentListMark(only(row({ origin: "system" }))).exception).toBeNull();
  });

  // UX review r3 (13 Dec 2026): Léa's Synap AI was a bare grey dot. A
  // person's Synap AI needs its key: with none live it says Not connected.
  it("another person's Synap AI with no live key: Not connected, in words", () => {
    const lea = {
      origin: "system",
      isPersonalAgent: true,
      createdByUserId: "u-lea",
    };
    expect(agentListMark(only(row(lea)))).toMatchObject({
      word: "Not connected",
      exception: "not_connected",
    });
    expect(
      agentListMark(only(row({ ...lea, activeKeys: 1 }))).exception
    ).toBeNull();
  });
});

describe("yourAiMark — the person's own Synap AI", () => {
  it("paused, not connected, or a quiet dot", () => {
    expect(
      yourAiMark({ connected: true, paused: true, grants: [] })
    ).toMatchObject({ word: "Paused", exception: "paused" });
    expect(
      yourAiMark({ connected: false, paused: false, grants: [] })
    ).toMatchObject({ word: "Not connected", exception: "not_connected" });
    expect(
      yourAiMark({ connected: true, paused: false, grants: [] })
    ).toMatchObject({ word: null, tone: "success", exception: null });
  });
});

describe("addAgentNextStep — first how it runs, then one step", () => {
  const ok = (ids: string[]) => ({
    data: ids.map((id) => ({ id })),
    isError: false,
  });

  it("an AI app: the connect command", () => {
    expect(addAgentNextStep("self", ok([]))).toEqual({ kind: "connect" });
  });

  it("on a computer: the only computer's page, Devices for several, setup for none", () => {
    expect(addAgentNextStep("computer", ok(["c1"]))).toEqual({
      kind: "page",
      computerId: "c1",
    });
    expect(addAgentNextStep("computer", ok(["c1", "c2"]))).toEqual({
      kind: "page",
      computerId: null,
    });
    expect(addAgentNextStep("computer", ok([]))).toEqual({ kind: "setup" });
  });

  it("a failed computers read goes to Devices, never a guessed 'no computer'", () => {
    expect(
      addAgentNextStep("computer", { data: undefined, isError: true })
    ).toEqual({ kind: "page", computerId: null });
  });
});
