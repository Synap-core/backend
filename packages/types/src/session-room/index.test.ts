/**
 * The session room model (`./index.ts`). Each rule has a case that goes red
 * when that rule is removed (negative controls run on the devbox: each line
 * reverted in turn, see the PR).
 */
import { describe, expect, it } from "vitest";
import {
  askCardSlotOf,
  askCardView,
  type AskCardSlotSource,
} from "../ask/card.js";
import type { ProposalReviewGraph } from "../proposals/index.js";
import { projectSessionOutcomes } from "../units/outcome.js";
import {
  agentLineOf,
  deliveryOf,
  handedRoleOf,
  isOpenQuestion,
  roomCards,
  roomQuestions,
  roomTimeline,
  ROOM_RUNNER_LIVE_MS,
  type AgentLine,
  type RoomCardItem,
  type RoomMessageLike,
  type RoomSlot,
} from "./index.js";

/** The person answered a choose and the pod filed its decision. */
const DECIDED: Partial<RoomSlot> = {
  decisionId: "d-1",
  answer: {
    text: "Nurturing",
    answeredAt: "2026-11-18T11:26:02.183Z",
    askSnapshot: { mode: "choose" },
  },
};

const open = (over: Partial<RoomSlot> = {}): RoomSlot => ({
  label: "Disposition Esteban Arias",
  owner: "human",
  status: "pending",
  owedSince: "2026-11-17T14:10:00.000Z",
  ...over,
});

describe("isOpenQuestion", () => {
  it("an owed, unanswered human slot is open", () => {
    expect(isOpenQuestion(open())).toBe(true);
  });
  it("each closing fact closes it", () => {
    expect(isOpenQuestion(open({ owner: undefined }))).toBe(false);
    expect(isOpenQuestion(open({ owner: "agent" }))).toBe(false);
    expect(isOpenQuestion(open({ status: "done" }))).toBe(false);
    expect(isOpenQuestion(open({ retiredAt: "2026-11-18T00:00:00Z" }))).toBe(
      false
    );
    // Stamped but empty is retired too (the pod's SQL mirror reads IS NULL).
    expect(isOpenQuestion(open({ retiredAt: "" }))).toBe(false);
    expect(isOpenQuestion(open({ optional: true }))).toBe(false);
    expect(isOpenQuestion(open({ label: "   " }))).toBe(false);
    // Answered, and the answer filed its decision: delivered.
    expect(isOpenQuestion(open(DECIDED))).toBe(false);
  });
  it("only a real `true` makes it optional", () => {
    expect(
      isOpenQuestion(open({ optional: "true" as unknown as boolean }))
    ).toBe(true);
  });
  it("an answer with no answeredAt (a relay waiting for the tap) leaves it open", () => {
    expect(isOpenQuestion(open({ answer: { text: "x" } }))).toBe(true);
  });
});

describe("isOpenQuestion: the rows where an owed rule tends to drift", () => {
  const rows: Array<[string, RoomSlot & { outputKey?: string }, boolean]> = [
    ["owed", open(), true],
    ["retired, empty stamp", open({ retiredAt: "" }), false],
    ["retired", open({ retiredAt: "2026-11-18T00:00:00Z" }), false],
    ["optional true", open({ optional: true }), false],
    [
      "optional 'true' string",
      open({ optional: "true" as unknown as boolean }),
      true,
    ],
    ["done", open({ status: "done" }), false],
    ["answered, decision filed", open(DECIDED), false],
    [
      "answered, no decision filed",
      open({ answer: { text: "x", answeredAt: "2026-11-18T11:00Z" } }),
      true,
    ],
    [
      "answered with a refusal",
      open({
        decisionId: "d-1",
        answer: {
          value: { type: "declined" },
          answeredAt: "2026-11-18T11:00Z",
          askSnapshot: { mode: "choose" },
        },
      }),
      true,
    ],
    // A grade addressed to the person names the output it checks.
    [
      "a criterion's grade slot",
      { ...open({ ...DECIDED, kind: "criterion" }), outputKey: "brief" },
      true,
    ],
    ["a failed check's old slot", open({ kind: "criterion" }), false],
    [
      "a form answer",
      open({ ...DECIDED, answer: { askSnapshot: { mode: "form" } } }),
      true,
    ],
    ["the agent's", open({ owner: "agent" }), false],
  ];
  for (const [name, slot, expected] of rows) {
    it(name, () => {
      expect(isOpenQuestion(slot)).toBe(expected);
    });
  }
});

describe("roomQuestions", () => {
  it("open and answered, in slot order; retired, optional, agent work and unanswered agent slots left out", () => {
    const answered: RoomSlot = {
      label: "Keep the run going",
      status: "pending",
      answer: { text: "Yes", answeredAt: "2026-11-18T11:25:50Z" },
    };
    const slots: RoomSlot[] = [
      { label: "Conversations lues" },
      answered,
      open(),
      open({ label: "Retired", retiredAt: "2026-11-18T00:00:00Z" }),
      open({ label: "Optional", optional: true }),
      {
        label: "Optional answered",
        optional: true,
        answer: { answeredAt: "2026-11-18T11:00Z" },
      },
    ];
    expect(roomQuestions(slots)).toEqual([
      { slot: answered, state: "answered" },
      { slot: slots[2], state: "open" },
    ]);
  });
});

const msg = (
  id: string,
  createdAt: string,
  over: Partial<RoomMessageLike> = {}
): RoomMessageLike => ({ id, createdAt, authorIsPerson: false, ...over });

describe("roomTimeline", () => {
  it("a question with its room question message is drawn AT that message, replacing it", () => {
    const slot = open({ owedSince: "2026-11-17T14:00:00Z" });
    const m1 = msg("m1", "2026-11-17T14:05:00Z");
    const q = msg("q", "2026-11-17T14:12:00Z", {
      roomPost: { kind: "question", slotLabel: slot.label },
    });
    const m2 = msg("m2", "2026-11-17T14:20:00Z", { authorIsPerson: true });
    const items = roomTimeline([m1, q, m2], [slot]);
    expect(items.map((i) => i.kind)).toEqual([
      "message",
      "question",
      "message",
    ]);
    expect(items[1]).toEqual({
      kind: "question",
      at: q.createdAt,
      slot,
      state: "open",
      anchorMessageId: "q",
    });
  });

  it("an update post about the slot, or a question about another slot, does not anchor it", () => {
    const slot = open({ owedSince: "2026-11-17T14:30:00Z" });
    const upd = msg("u", "2026-11-17T14:12:00Z", {
      roomPost: { kind: "update", slotLabel: slot.label },
    });
    const other = msg("o", "2026-11-17T14:13:00Z", {
      roomPost: { kind: "question", slotLabel: "Another" },
    });
    const items = roomTimeline([upd, other], [slot]);
    expect(items.map((i) => i.kind)).toEqual([
      "message",
      "message",
      "question",
    ]);
    expect(items[2]).toMatchObject({
      anchorMessageId: null,
      at: slot.owedSince,
    });
  });

  it("after a rename the card is found by slotKey, and by label when it has no key", () => {
    const slot = open({ key: "billing", label: "Payment account" });
    const at = "2026-11-17T14:00:00Z";
    const anchorOf = (roomPost: RoomMessageLike["roomPost"]) =>
      roomTimeline([msg("q", at, { roomPost })], [slot]).find(
        (i) => i.kind === "question"
      );
    expect(
      anchorOf({
        kind: "question",
        slotLabel: "Stripe account",
        slotKey: "billing",
      })
    ).toMatchObject({ anchorMessageId: "q" });
    expect(anchorOf({ kind: "question", slotLabel: slot.label })).toMatchObject(
      { anchorMessageId: "q" }
    );
    expect(
      anchorOf({ kind: "question", slotLabel: slot.label, slotKey: "other" })
    ).toMatchObject({ anchorMessageId: null });
  });

  it("asked twice: the NEWEST question message anchors it, the older stays a message", () => {
    const slot = open();
    const q1 = msg("q1", "2026-11-17T14:00:00Z", {
      roomPost: { kind: "question", slotLabel: slot.label },
    });
    const q2 = msg("q2", "2026-11-17T15:00:00Z", {
      roomPost: { kind: "question", slotLabel: slot.label },
    });
    const items = roomTimeline([q1, q2], [slot]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: "message" });
    expect(items[1]).toMatchObject({ kind: "question", anchorMessageId: "q2" });
  });

  it("no question message: at owedSince, between the messages around it", () => {
    const slot = open({ owedSince: "2026-11-17T14:10:00Z" });
    const items = roomTimeline(
      [msg("a", "2026-11-17T14:05:00Z"), msg("b", "2026-11-17T14:15:00Z")],
      [slot]
    );
    expect(
      items.map((i) => (i.kind === "message" ? i.message.id : "Q"))
    ).toEqual(["a", "Q", "b"]);
  });

  it("no owedSince: after every message, even one later than the input order says", () => {
    const slot = open({ owedSince: null });
    const items = roomTimeline(
      [
        msg("late", "2026-11-18T09:00:00Z"),
        msg("early", "2026-11-17T09:00:00Z"),
      ],
      [slot]
    );
    expect(
      items.map((i) => (i.kind === "message" ? i.message.id : "Q"))
    ).toEqual(["early", "late", "Q"]);
    expect(items[2]!.at).toBe("2026-11-18T09:00:00Z");
  });

  it("equal times: a question before a message; equal messages keep input order", () => {
    const at = "2026-11-17T14:10:00.000Z";
    const slot = open({ owedSince: at });
    const items = roomTimeline([msg("x", at), msg("y", at)], [slot]);
    expect(
      items.map((i) => (i.kind === "message" ? i.message.id : "Q"))
    ).toEqual(["Q", "x", "y"]);
  });

  it("an answered question is drawn too, folded by its state", () => {
    const slot = open({
      owner: undefined,
      owedSince: null,
      answer: { text: "Disqualified", answeredAt: "2026-11-18T11:25:43Z" },
    });
    const [item] = roomTimeline([], [slot]);
    expect(item).toMatchObject({ kind: "question", state: "answered", at: "" });
  });
});

const NOW = new Date("2026-11-18T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const agent = (over: Record<string, unknown> = {}) => ({
  agentUserId: "a1",
  name: "Claude Code",
  displayName: "Claude Code on MacBook",
  agentType: "claude-code",
  computer: { agentUserId: "m1", name: "MacBook", source: "host" },
  reach: "pull",
  servedAt: null,
  nobodyRuns: null,
  ...over,
});
const holder = (over: Record<string, unknown> = {}) => ({
  status: "ok",
  holder: {
    kind: "agent",
    waitKind: "agent_stopped",
    since: ago(60_000),
    agent: agent(),
    runner: null,
    source: { from: "roster" },
    ...over,
  },
});
const runner = (over: Record<string, unknown> = {}) => ({
  harness: "claude-code",
  agentUserId: "a1",
  state: "idle",
  stateSince: ago(30_000),
  lastSeenAt: ago(10_000),
  live: true,
  firstSeenAt: ago(3_600_000),
  ...over,
});
const items = (...r: unknown[]) => ({
  status: "ok",
  total: r.length,
  items: r,
});

describe("agentLineOf", () => {
  it("an unreadable holder is 'unknown', never 'nobody'", () => {
    expect(agentLineOf(undefined, null, NOW)).toEqual({ state: "unknown" });
    expect(
      agentLineOf({ status: "unavailable", reason: "x" }, items(), NOW)
    ).toEqual({ state: "unknown" });
    expect(agentLineOf({ status: "withheld" }, items(), NOW)).toEqual({
      state: "unknown",
    });
  });

  it("the holder says nobody, or names no agent → nobody", () => {
    const nobody = { state: "nobody", name: null, computer: null };
    expect(
      agentLineOf(holder({ kind: "nobody", agent: null }), items(), NOW)
    ).toEqual(nobody);
    expect(agentLineOf(holder({ agent: null }), items(), NOW)).toEqual(nobody);
  });

  it("a bare SessionHolder (no section) reads the same", () => {
    expect(agentLineOf(holder().holder, items(runner()), NOW)).toMatchObject({
      state: "reachable",
    });
  });

  it("the holder's agent_work → working (a pod agent mid-turn)", () => {
    expect(
      agentLineOf(
        holder({ waitKind: "agent_work", agent: agent({ reach: "pod" }) }),
        items(),
        NOW
      )
    ).toEqual({
      state: "working",
      name: "Claude Code",
      computer: "MacBook",
      since: ago(60_000),
    });
  });

  it("a live busy runner → working, since its state", () => {
    expect(
      agentLineOf(holder(), items(runner({ state: "busy" })), NOW)
    ).toMatchObject({ state: "working", since: ago(30_000) });
  });

  it("a live idle runner → reachable; past 150 s it no longer counts live", () => {
    expect(agentLineOf(holder(), items(runner()), NOW)).toEqual({
      state: "reachable",
      name: "Claude Code",
      computer: "MacBook",
      lastSeenAt: ago(10_000),
    });
    const stale = runner({ lastSeenAt: ago(ROOM_RUNNER_LIVE_MS + 1_000) });
    expect(agentLineOf(holder(), items(stale), NOW)).toEqual({
      state: "unreachable",
      name: "Claude Code",
      computer: "MacBook",
      lastSeenAt: ago(ROOM_RUNNER_LIVE_MS + 1_000),
    });
  });

  it("an ENDED runner is not live, even seen a second ago", () => {
    expect(
      agentLineOf(holder(), items(runner({ state: "ended" })), NOW)
    ).toMatchObject({ state: "unreachable" });
  });

  it("another agent's live runner does not make this one reachable", () => {
    expect(
      agentLineOf(holder(), items(runner({ agentUserId: "other" })), NOW)
    ).toMatchObject({ state: "unreachable" });
  });

  it("the holder's own runner counts when the runners list is withheld", () => {
    expect(
      agentLineOf(holder({ runner: runner() }), { status: "withheld" }, NOW)
    ).toMatchObject({ state: "reachable" });
  });

  it("a pod-run or dispatched agent with no runner is reachable (the pod wakes it)", () => {
    for (const reach of ["pod", "dispatch"]) {
      expect(
        agentLineOf(holder({ agent: agent({ reach }) }), items(), NOW)
      ).toMatchObject({ state: "reachable" });
    }
    expect(
      agentLineOf(
        holder({ agent: agent({ reach: "dispatch", nobodyRuns: true }) }),
        items(),
        NOW
      )
    ).toMatchObject({ state: "unreachable" });
  });

  it("a pull agent nothing runs → unreachable, last seen = its newest sighting", () => {
    expect(
      agentLineOf(
        holder({ agent: agent({ servedAt: ago(900_000) }) }),
        items(runner({ lastSeenAt: ago(600_000) })),
        NOW
      )
    ).toEqual({
      state: "unreachable",
      name: "Claude Code",
      computer: "MacBook",
      lastSeenAt: ago(600_000),
    });
  });

  it("names: name, else displayName, else agentType; no computer → null", () => {
    expect(
      agentLineOf(
        holder({
          agent: agent({ name: null, computer: null, reach: "pod" }),
        }),
        items(),
        NOW
      )
    ).toMatchObject({ name: "Claude Code on MacBook", computer: null });
  });
});

describe("deliveryOf", () => {
  const person = msg("p", "2026-11-18T11:00:00Z", { authorIsPerson: true });
  const reachable: AgentLine = {
    state: "reachable",
    name: "x",
    computer: null,
    lastSeenAt: null,
  };
  it("not a person's message → null", () => {
    expect(deliveryOf(msg("a", "2026-11-18T11:00:00Z"), reachable)).toBeNull();
  });
  it("seen by the agent → seen, whoever works it now", () => {
    const seen = { ...person, seenByAgentAt: "2026-11-18T11:01:00Z" };
    expect(
      deliveryOf(seen, { state: "nobody", name: null, computer: null })
    ).toBe("seen");
  });
  it("nobody / unreachable → waiting; reachable, working, unknown → sent", () => {
    expect(
      deliveryOf(person, { state: "nobody", name: null, computer: null })
    ).toBe("waiting");
    expect(
      deliveryOf(person, {
        state: "unreachable",
        name: "x",
        computer: null,
        lastSeenAt: null,
      })
    ).toBe("waiting");
    expect(deliveryOf(person, reachable)).toBe("sent");
    expect(
      deliveryOf(person, {
        state: "working",
        name: "x",
        computer: null,
        since: null,
      })
    ).toBe("sent");
    expect(deliveryOf(person, { state: "unknown" })).toBe("sent");
  });
});

/* ── Room cards (lane L0, orchestration round 15 Dec 2026) ─────────────── */

const SID = "s-orch";

/** A plan proposal's review graph: s1 and s2 are children of SID, s2 waits on s1. */
const planGraph = (over: Record<string, unknown> = {}) =>
  ({
    entities: [],
    relations: [],
    entityCount: 0,
    relationCount: 0,
    facetCount: 0,
    isPlan: true,
    sessions: [
      {
        ref: "s2",
        title: null,
        displayTitle: "Write the tests",
        goal: "Write the tests for the door",
      },
      {
        ref: "$op1",
        title: "Build the door",
        displayTitle: "Build the door",
        goal: "Build the door",
      },
    ],
    links: [
      { type: "spawned_from", fromRef: "$op1", toSessionId: SID },
      { type: "spawned_from", fromRef: "s2", toSessionId: SID },
      { type: "blocked_by", fromRef: "s2", toRef: "$op1" },
    ],
    ...over,
  }) as unknown as ProposalReviewGraph;

const kinds = (cards: { items: RoomCardItem[] }) =>
  cards.items.map((i) => i.kind);

describe("roomCards: plan", () => {
  it("a pending proposal that creates children of this session is a plan, steps in run order, titled by displayTitle", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        proposals: items({
          id: "p1",
          title: "Start 2 sessions",
          proposalType: "composite",
          createdAt: "2026-11-18T10:00:00Z",
          graph: planGraph(),
        }),
      },
      NOW
    );
    expect(kinds(cards)).toEqual(["plan"]);
    expect(cards.items[0]).toEqual({
      kind: "plan",
      at: "2026-11-18T10:00:00Z",
      plan: {
        proposalId: "p1",
        title: "Start 2 sessions",
        state: "pending",
        decidedAt: null,
        steps: [
          {
            ref: "$op1",
            title: "Build the door",
            goal: "Build the door",
            after: [],
            order: 1,
          },
          {
            ref: "s2",
            title: "Write the tests",
            goal: "Write the tests for the door",
            after: ["$op1"],
            order: 2,
          },
        ],
      },
    });
    expect(cards.unavailable).toEqual([]);
  });

  it("a step nested under another step of the plan belongs to it", () => {
    const graph = planGraph({
      sessions: [
        { ref: "s1", title: null, displayTitle: "Root", goal: "Root" },
        { ref: "s3", title: null, displayTitle: "Nested", goal: "Nested" },
      ],
      links: [
        { type: "spawned_from", fromRef: "s1", toSessionId: SID },
        { type: "spawned_from", fromRef: "s3", toRef: "s1" },
      ],
    });
    const [item] = roomCards(
      { sessionId: SID, proposals: [{ id: "p1", graph }] },
      NOW
    ).items;
    if (item?.kind !== "plan") throw new Error("not a plan");
    expect(item.plan.steps.map((s) => [s.ref, s.title, s.order])).toEqual([
      ["s1", "Root", 1],
      ["s3", "Nested", 1],
    ]);
  });

  it("sessions that are not children of THIS session make no plan: a proposal card", () => {
    const graph = planGraph({
      links: [
        { type: "spawned_from", fromRef: "s2", toSessionId: "someone-else" },
      ],
    });
    const cards = roomCards(
      { sessionId: SID, proposals: [{ id: "p1", title: "Start", graph }] },
      NOW
    );
    expect(kinds(cards)).toEqual(["proposal"]);
  });

  it("a wait cycle between steps does not loop", () => {
    const graph = planGraph({
      links: [
        { type: "spawned_from", fromRef: "$op1", toSessionId: SID },
        { type: "spawned_from", fromRef: "s2", toSessionId: SID },
        { type: "blocked_by", fromRef: "s2", toRef: "$op1" },
        { type: "blocked_by", fromRef: "$op1", toRef: "s2" },
      ],
    });
    const [item] = roomCards(
      { sessionId: SID, proposals: [{ id: "p1", graph }] },
      NOW
    ).items;
    if (item?.kind !== "plan") throw new Error("not a plan");
    expect(item.plan.steps).toHaveLength(2);
  });
});

describe("roomCards: proposal", () => {
  it("a proposal with no plan is a proposal card, pending or decided, at the time it was filed", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        proposals: [
          {
            id: "p1",
            title: "Update the brief",
            proposalType: "update_document",
            createdAt: "2026-11-18T09:00:00Z",
          },
          {
            id: "p2",
            title: "Old",
            status: "approved",
            createdAt: "2026-11-17T09:00:00Z",
            decidedAt: "2026-11-19T10:00:00Z",
          },
          { id: "p3", title: "Pending", status: "pending" },
        ],
      },
      NOW
    );
    expect(cards.items).toEqual([
      {
        kind: "proposal",
        at: "2026-11-18T09:00:00Z",
        proposal: {
          proposalId: "p1",
          title: "Update the brief",
          proposalType: "update_document",
          state: "pending",
          decidedAt: null,
        },
      },
      {
        kind: "proposal",
        at: "2026-11-17T09:00:00Z",
        proposal: {
          proposalId: "p2",
          title: "Old",
          proposalType: null,
          state: "approved",
          decidedAt: "2026-11-19T10:00:00Z",
        },
      },
      {
        kind: "proposal",
        at: "",
        proposal: {
          proposalId: "p3",
          title: "Pending",
          proposalType: null,
          state: "pending",
          decidedAt: null,
        },
      },
    ]);
  });

  it("each status has its card state; a receipt and an unknown word draw none", () => {
    const statuses = [
      "approval_failed",
      "rejected",
      "withdrawn",
      "expired",
      "auto_approved",
      "reverted",
      "something_else",
    ];
    const cards = roomCards(
      {
        sessionId: SID,
        proposals: statuses.map((status) => ({ id: status, status })),
      },
      NOW
    );
    expect(
      cards.items.map((i) =>
        i.kind === "proposal"
          ? [i.proposal.proposalId, i.proposal.state]
          : [i.kind]
      )
    ).toEqual([
      ["approval_failed", "pending"],
      ["rejected", "rejected"],
      ["withdrawn", "withdrawn"],
      ["expired", "expired"],
    ]);
  });

  it("a decided plan keeps its plan card, with its state", () => {
    const [item] = roomCards(
      {
        sessionId: SID,
        proposals: [{ id: "p1", status: "rejected", graph: planGraph() }],
      },
      NOW
    ).items;
    expect(item).toMatchObject({
      kind: "plan",
      plan: { proposalId: "p1", state: "rejected", decidedAt: null },
    });
  });
});

describe("roomCards: child", () => {
  it("a child with its holder, role, last line, open question and a second run", () => {
    const old = runner({
      firstSeenAt: ago(7_200_000),
      lastSeenAt: ago(3_600_000),
      state: "ended",
    });
    const now = runner({ firstSeenAt: ago(600_000), state: "busy" });
    // A choose whose prompt differs from its label: the card's heading is
    // askCardView's (the label, prefix stripped), never the prompt.
    const asked = open({
      label: "Decide: which port",
      why: "The door needs one",
      ask: {
        mode: "choose",
        prompt: "Which port should it use?",
        options: [{ label: "4000" }, { label: "4040" }],
      },
    });
    const cards = roomCards(
      {
        sessionId: SID,
        children: items({
          id: "c1",
          title: "Build the door",
          status: "active",
          statusLabel: "Working",
          createdAt: "2026-11-18T10:05:00Z",
          holder: holder({
            runner: {
              ...now,
              tookOver: {
                epoch: 2,
                from: { computer: "devbox", lastSeenAt: ago(3_600_000) },
              },
            },
          }),
          runners: items(old, now),
          handedRole: { a1: "builder" },
          lastMessage: {
            text: "Tests pass",
            at: ago(60_000),
            author: "Claude Code",
          },
          slots: [
            asked,
            open({ label: "Second" }),
            open({
              label: "Answered",
              owner: undefined,
              answer: { text: "x", answeredAt: ago(1) },
            }),
          ],
        }),
      },
      NOW
    );
    const askSlot = askCardSlotOf(asked as AskCardSlotSource);
    const heading = askCardView(askSlot, { now: NOW }).heading;
    // The label with its "Decide:" prefix stripped, never the choose's prompt.
    expect(heading).toBe("which port");
    expect(cards.items).toEqual([
      {
        kind: "child",
        at: "2026-11-18T10:05:00Z",
        child: {
          sessionId: "c1",
          title: "Build the door",
          status: "active",
          statusLabel: "Working",
          agent: {
            state: "working",
            name: "Claude Code",
            computer: "MacBook",
            since: now.stateSince,
          },
          agentUserId: "a1",
          role: { slug: "builder", label: null },
          computer: "MacBook",
          lastLine: {
            text: "Tests pass",
            at: ago(60_000),
            author: "Claude Code",
          },
          question: { slot: askSlot, heading },
          openQuestions: 2,
          run: { n: 2, of: 2 },
          tookOverFrom: { computer: "devbox", lastSeenAt: ago(3_600_000) },
        },
      },
    ]);
  });

  it("a bare child: unknown agent, no role, no last line, no question, no run count", () => {
    const [item] = roomCards(
      {
        sessionId: SID,
        children: [
          {
            id: "c2",
            handedRole: { someoneElse: "builder" },
            lastMessage: { text: "  " },
            runners: items(runner()),
            slots: { status: "unavailable", reason: "x" },
          },
        ],
      },
      NOW
    ).items;
    expect(item).toEqual({
      kind: "child",
      at: "",
      child: {
        sessionId: "c2",
        title: null,
        status: null,
        statusLabel: null,
        agent: { state: "unknown" },
        agentUserId: null,
        role: null,
        computer: null,
        lastLine: null,
        question: null,
        openQuestions: null,
        run: null,
        tookOverFrom: null,
      },
    });
  });

  it("slots read with nothing open: 0 open questions, not unknown", () => {
    const [item] = roomCards(
      { sessionId: SID, children: [{ id: "c4", slots: items() }] },
      NOW
    ).items;
    if (item?.kind !== "child") throw new Error("not a child");
    expect([item.child.question, item.child.openQuestions]).toEqual([null, 0]);
  });

  it("the run n of m counts the LIVE run, not the newest", () => {
    const first = runner({ firstSeenAt: ago(7_200_000) });
    const second = runner({
      firstSeenAt: ago(600_000),
      lastSeenAt: ago(ROOM_RUNNER_LIVE_MS + 5_000),
    });
    const [item] = roomCards(
      {
        sessionId: SID,
        children: [{ id: "c3", holder: holder(), runners: [second, first] }],
      },
      NOW
    ).items;
    if (item?.kind !== "child") throw new Error("not a child");
    expect(item.child.run).toEqual({ n: 1, of: 2 });
  });
});

describe("roomCards: result (from projectSessionOutcomes)", () => {
  const outcomesOf = (
    expectedOutputs: unknown[],
    criteria: Parameters<typeof projectSessionOutcomes>[0]["criteria"] = [],
    evaluations: Parameters<
      typeof projectSessionOutcomes
    >[0]["evaluations"] = []
  ) =>
    projectSessionOutcomes({
      expectedOutputs,
      criteria,
      evaluations,
      sessionTerminal: false,
    }).outcomes;
  const pr = {
    key: "pull-request",
    label: "Backend PR",
    kind: "pull_request",
    status: "pending",
  };
  const unit = {
    key: "pull-request",
    label: "backend#482",
    url: "https://github.com/o/r/pull/482",
    state: "claimed",
    changeState: { status: "ok", label: "Checks passing", state: "open" },
  };
  const checked = [
    {
      key: "tests-pass",
      statement: "Tests pass",
      check: { kind: "judge" as const },
      outputKey: "pull-request",
    },
  ];

  it("an outcome its required check proved is a met result, timed by that verdict, with its PR and its review pointer", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        outcomes: outcomesOf(
          [{ ...pr, status: "done", satisfiedByEvidence: { kind: "pr" } }],
          checked,
          [
            {
              criterionKey: "tests-pass",
              verdict: "pass",
              evaluatorKind: "judge",
              createdAt: "2026-11-18T11:00:00.000Z",
            },
          ]
        ),
        workUnits: items(unit),
      },
      NOW
    );
    expect(cards.items).toEqual([
      {
        kind: "result",
        at: "2026-11-18T11:00:00.000Z",
        result: {
          key: "pull-request",
          label: "Backend PR",
          kind: "pull_request",
          owner: "agent",
          state: "met",
          metBy: "verdict",
          workUnit: {
            url: unit.url,
            label: "backend#482",
            changeLabel: "Checks passing",
          },
          review: { sessionId: SID, outputKey: "pull-request" },
        },
      },
    ]);
  });

  it("a claimed outcome is a claimed result, untimed, with no metBy", () => {
    const cards = roomCards(
      { sessionId: SID, outcomes: outcomesOf([{ ...pr, claimedDone: true }]) },
      NOW
    );
    expect(cards.items).toEqual([
      {
        kind: "result",
        at: "",
        result: expect.objectContaining({
          state: "claimed",
          metBy: null,
          workUnit: null,
        }),
      },
    ]);
  });

  it("the person's own deliverable, attested, is a result too", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        outcomes: outcomesOf([
          {
            key: "api-key",
            label: "API key minted",
            kind: "action",
            owner: "human",
            status: "done",
            attestedBy: "u1",
            attestedAt: "2026-11-18T09:00:00Z",
          },
        ]),
      },
      NOW
    );
    expect(cards.items[0]).toMatchObject({
      kind: "result",
      result: { owner: "human", state: "met", metBy: "attestation" },
    });
  });

  it("not a result: still owed, retired, a failing required check, met by the person's answer, a criterion alone", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        outcomes: [
          ...outcomesOf([pr]),
          ...outcomesOf([
            { ...pr, status: "done", retiredAt: "2026-11-18T00:00:00Z" },
          ]),
          ...outcomesOf([{ ...pr, status: "done" }], checked, [
            {
              criterionKey: "tests-pass",
              verdict: "fail",
              evaluatorKind: "judge",
              createdAt: "2026-11-18T11:00:00.000Z",
            },
          ]),
          ...outcomesOf([
            {
              key: "pick",
              label: "Pick a plan",
              kind: "decision",
              decisionId: "d-1",
              answer: {
                text: "B",
                answeredAt: "2026-11-18T10:00:00Z",
                askSnapshot: { mode: "choose" },
              },
            },
          ]),
          ...outcomesOf(
            [],
            [
              {
                key: "lint",
                statement: "Lint passes",
                check: { kind: "judge" as const },
              },
            ],
            [
              {
                criterionKey: "lint",
                verdict: "pass",
                evaluatorKind: "judge",
                createdAt: "2026-11-18T11:00:00.000Z",
              },
            ]
          ),
        ],
      },
      NOW
    );
    expect(cards.items).toEqual([]);
  });
});

describe("roomCards: sections", () => {
  const done = () =>
    projectSessionOutcomes({
      expectedOutputs: [
        { key: "k", label: "Out", kind: "document", status: "done" },
      ],
      sessionTerminal: false,
    }).outcomes;

  it("a failed section is listed in unavailable and draws no card; an absent one is not a failure", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        proposals: { status: "unavailable", reason: "proposals read failed" },
        children: "garbage" as unknown as [],
        outcomes: done(),
      },
      NOW
    );
    expect(cards.unavailable).toEqual([
      { section: "proposals", reason: "proposals read failed" },
      { section: "children", reason: "unreadable" },
    ]);
    expect(kinds(cards)).toEqual(["result"]);
  });

  it("card order: plans, children, results, then other proposals", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        proposals: [
          { id: "p0", title: "Other" },
          { id: "p1", graph: planGraph() },
        ],
        children: [{ id: "c1" }],
        outcomes: done(),
      },
      NOW
    );
    expect(kinds(cards)).toEqual(["plan", "child", "result", "proposal"]);
  });
});

describe("handedRoleOf", () => {
  it("reads a bare slug or {slug, label} for the agent; nothing for another agent or no agent", () => {
    expect(handedRoleOf({ a1: "builder" }, "a1")).toEqual({
      slug: "builder",
      label: null,
    });
    expect(
      handedRoleOf({ a1: { slug: "reviewer", label: "Reviewer" } }, "a1")
    ).toEqual({ slug: "reviewer", label: "Reviewer" });
    expect(handedRoleOf({ a1: "builder" }, "a2")).toBeNull();
    expect(handedRoleOf({ a1: "builder" }, null)).toBeNull();
    expect(handedRoleOf(null, "a1")).toBeNull();
    expect(handedRoleOf({ a1: { label: "No slug" } }, "a1")).toBeNull();
  });
});

describe("roomTimeline with cards", () => {
  const proposalCard = (at: string): RoomCardItem => ({
    kind: "proposal",
    at,
    proposal: { proposalId: "p", title: null, proposalType: null },
  });

  it("a timed card is drawn at its time, between the messages around it", () => {
    const items = roomTimeline(
      [msg("a", "2026-11-17T14:05:00Z"), msg("b", "2026-11-17T14:15:00Z")],
      [],
      [proposalCard("2026-11-17T14:10:00Z")]
    );
    expect(
      items.map((i) => (i.kind === "message" ? i.message.id : i.kind))
    ).toEqual(["a", "proposal", "b"]);
  });

  it("an untimed card is drawn after every message, at the last message's time", () => {
    const items = roomTimeline(
      [
        msg("late", "2026-11-18T09:00:00Z"),
        msg("early", "2026-11-17T09:00:00Z"),
      ],
      [],
      [proposalCard("")]
    );
    expect(
      items.map((i) => (i.kind === "message" ? i.message.id : i.kind))
    ).toEqual(["early", "late", "proposal"]);
    expect(items[2]!.at).toBe("2026-11-18T09:00:00Z");
  });

  it("equal times: a question, then a message, then a card", () => {
    const at = "2026-11-17T14:10:00.000Z";
    const items = roomTimeline(
      [msg("x", at)],
      [open({ owedSince: at })],
      [proposalCard(at)]
    );
    expect(items.map((i) => i.kind)).toEqual([
      "question",
      "message",
      "proposal",
    ]);
  });

  it("the cards of roomCards interleave by their own times", () => {
    const cards = roomCards(
      {
        sessionId: SID,
        proposals: [
          { id: "p1", createdAt: "2026-11-17T14:10:00Z", graph: planGraph() },
        ],
      },
      NOW
    );
    const items = roomTimeline(
      [msg("a", "2026-11-17T14:05:00Z"), msg("b", "2026-11-17T14:15:00Z")],
      [],
      cards.items
    );
    expect(
      items.map((i) => (i.kind === "message" ? i.message.id : i.kind))
    ).toEqual(["a", "plan", "b"]);
  });
});
