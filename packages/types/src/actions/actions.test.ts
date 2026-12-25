/**
 * Block actions (`./index.ts`): what a block offers is derived from its read
 * alone, the input is checked by the action's own rule, and what came of it
 * is the door's word, never an optimistic yes. The seam: a frame's lean read
 * (`askSlotAnswer`, the `sessions.ask` frame read) draws the same card and
 * the same action as the whole session read pod admin draws from.
 */
import { describe, expect, it } from "vitest";
import {
  BLOCK_ACTIONS,
  BLOCK_ACTION_REFUSED,
  BLOCK_ACTION_RESULTS,
  BLOCK_ACTION_SLUGS,
  blockActPayload,
  blockActionAnswer,
  blockActionErrorResult,
  blockActionResult,
  blockActions,
  pickBlockActionInput,
  type BlockActionResult,
} from "./index.js";
import {
  ASK_CHANGED_PREFIX,
  SLOT_MOVED_ON_PHRASES,
  askEmbedRead,
  askFingerprint,
  askSlotAnswer,
  type EmbedAskRead,
} from "../ask/index.js";
import { CELL_BRIDGE_WRITE_OPS } from "../cell-bridge/index.js";
import type { RoomChildCard } from "../session-room/index.js";
import {
  proposalEmbedRead,
  proposalRevisionOf,
  type EmbedProposalRead,
  type ProposalCardAnswer,
} from "../proposals/card.js";

const SESSION = "11111111-1111-4111-8111-111111111111";
const ASK = { mode: "confirm", prompt: "Spend 2k on ads?" } as const;

/** A session as the viewer's own read returns it: one owed question. */
function session(over: Record<string, unknown> = {}) {
  return {
    title: "Ship billing",
    status: "active",
    viewerRole: "owner",
    participants: [
      { id: "agent-1", name: "Researcher" },
      { id: "agent-2", name: "Writer" },
    ],
    expectedOutputs: [
      // A delivered slot with the SAME label: the key of the owed one is
      // derived from the whole list (`budget-2`), never from itself alone.
      { label: "Budget", kind: "document", owner: "agent", status: "done" },
      {
        label: "Budget",
        kind: "document",
        owner: "human",
        blockedReason: "decision",
        why: "The ads budget is yours.",
        owedSince: "2026-12-01T09:00:00.000Z",
        askedBy: "agent-1",
        ask: ASK,
      },
      { label: "Copy", kind: "document" },
    ],
    ...over,
  };
}

const readOf = (data: unknown, slot = "Budget") =>
  askEmbedRead(
    { isLoading: false, error: null, data, dataUpdatedAt: 5 },
    { sessionId: SESSION, slot }
  );

const open = (read: EmbedAskRead) => {
  if (read.state !== "open") throw new Error(`not open: ${read.state}`);
  return read;
};

describe("the icon actions: the picker's choice, one rule each", () => {
  it("each names its ONE door and takes one icon: text, or null for the initials, never nothing", () => {
    expect(BLOCK_ACTIONS["set-project-icon"].door).toBe("projects.update");
    expect(BLOCK_ACTIONS["set-space-icon"].door).toBe(
      "workspaces.setIdentityIcon"
    );
    for (const action of ["set-project-icon", "set-space-icon"] as const) {
      expect(pickBlockActionInput(action, { icon: "glyph:rocket" })).toEqual({
        ok: true,
        action,
        input: { icon: "glyph:rocket" },
      });
      expect(pickBlockActionInput(action, { icon: null })).toEqual({
        ok: true,
        action,
        input: { icon: null },
      });
      expect(pickBlockActionInput(action, {})).toEqual({
        ok: false,
        error: `"${action}" needs icon.`,
      });
      expect(pickBlockActionInput(action, { icon: 3 })).toMatchObject({
        ok: false,
      });
      // A field outside the rule is dropped, never sent to the door.
      expect(
        pickBlockActionInput(action, { icon: "🚀", color: "red" })
      ).toEqual({ ok: true, action, input: { icon: "🚀" } });
    }
  });
});

describe("the action table", () => {
  it("is one door per action, with an input of the bridge's field rules", () => {
    expect(BLOCK_ACTION_SLUGS).toEqual([
      "answer-ask",
      "set-project-icon",
      "set-space-icon",
      "approve-proposal",
      "reject-proposal",
      "stop-session",
      // Frame contract 50: an act ask's "I did this", the room's actions.
      "attest-ask",
      "react-to-message",
      "pin-message",
      "unpin-message",
      "edit-message",
      "delete-message",
      "start-thread",
      "answer-route-choice",
      "settle-relayed-answer",
      "trigger-automation",
      "add-room-member",
      "remove-room-member",
      "bind-room",
    ]);
    expect(BLOCK_ACTIONS["answer-ask"].door).toBe("focusSessions.answerOutput");
    expect(BLOCK_ACTION_RESULTS).toEqual([
      "applied",
      "proposed",
      "denied",
      "stale",
      "failed",
    ]);
    // The act op carries the action, never the door: the host maps it.
    expect(Object.keys(CELL_BRIDGE_WRITE_OPS.act)).not.toContain("door");
  });
});

describe("blockActions: what a block offers, from its read alone", () => {
  it("an open question the viewer owns: answer-ask on its session, bound to the slot's key, with the fingerprint of the ask shown", () => {
    const read = readOf(session());
    expect(blockActions({ kind: "ask", read })).toEqual([
      {
        action: "answer-ask",
        subject: { kind: "session", id: SESSION },
        door: "focusSessions.answerOutput",
        input: BLOCK_ACTIONS["answer-ask"].input,
        bound: { slot: "budget-2" },
        confirm: false,
        destructive: false,
        canAct: true,
        fingerprint: askFingerprint(ASK),
      },
    ]);
  });

  it("a member reads it: the action is drawn as one they cannot take (the server refuses it too)", () => {
    const [action] = blockActions({
      kind: "ask",
      read: readOf(session({ viewerRole: "member" })),
    });
    expect(action!.canAct).toBe(false);
  });

  it("a read-only host (a public page) offers no act, whoever reads", () => {
    const [action] = blockActions(
      { kind: "ask", read: readOf(session()) },
      { readOnly: true }
    );
    expect(action!.canAct).toBe(false);
  });

  it("a decision slot stored without an ask is fingerprinted as the confirm the door compares", () => {
    const s = session();
    const owed = s.expectedOutputs[1] as Record<string, unknown>;
    delete owed.ask;
    const [action] = blockActions({ kind: "ask", read: readOf(s) });
    expect(action!.fingerprint).toBe(askFingerprint({ mode: "confirm" }));
    expect(action!.fingerprint).not.toBe(askFingerprint(null));
  });

  it('an open act ask also offers attest-ask ("I did this"), bound to the same slot and ask; a confirm ask does not', () => {
    const ACT = { mode: "act", steps: ["Open the bank page", "Pay"] } as const;
    const s = session();
    (s.expectedOutputs[1] as Record<string, unknown>).ask = ACT;
    const actions = blockActions({ kind: "ask", read: readOf(s) });
    expect(actions.map((a) => a.action)).toEqual(["answer-ask", "attest-ask"]);
    expect(actions[1]).toMatchObject({
      door: "focusSessions.attestOutput",
      subject: { kind: "session", id: SESSION },
      bound: { slot: "budget-2" },
      canAct: true,
      fingerprint: askFingerprint(ACT),
    });
    expect(
      blockActions({ kind: "ask", read: readOf(session()) }).map(
        (a) => a.action
      )
    ).toEqual(["answer-ask"]);
  });

  it("nothing to do in any other state: loading, failed, hidden, answered, elsewhere", () => {
    // An answer hands the slot back to the agent (`stampAnswered`).
    const answered = session();
    Object.assign(answered.expectedOutputs[1]!, {
      owner: "agent",
      answer: { text: "Yes" },
    });
    const states: EmbedAskRead[] = [
      { state: "loading" },
      { state: "failed", retrying: false },
      { state: "hidden" },
      { state: "closed" },
      { state: "elsewhere" },
      readOf(answered, "budget-2"),
    ];
    expect(states.at(-1)!.state).toBe("answered");
    for (const read of states)
      expect(blockActions({ kind: "ask", read }), read.state).toEqual([]);
  });

  it("the act payload: the read's slot wins over one the frame sent", () => {
    const [action] = blockActions({ kind: "ask", read: readOf(session()) });
    expect(
      blockActPayload(action!, {
        slot: "copy",
        value: { type: "confirm", confirmed: true },
      })
    ).toEqual({
      action: "answer-ask",
      subjectId: SESSION,
      input: { slot: "budget-2", value: { type: "confirm", confirmed: true } },
      fingerprint: askFingerprint(ASK),
    });
  });
});

describe("pickBlockActionInput: the action's own rule", () => {
  it("keeps the action's fields and drops the rest (a door, a session, a lens)", () => {
    expect(
      pickBlockActionInput("answer-ask", {
        slot: "budget-2",
        value: { type: "confirm", confirmed: true },
        door: "entities.delete",
        sessionId: SESSION,
        requireOpen: false,
        workspaceId: SESSION,
      })
    ).toEqual({
      ok: true,
      action: "answer-ask",
      input: { slot: "budget-2", value: { type: "confirm", confirmed: true } },
    });
  });

  it("an action outside the table, a missing slot, or no answer at all is refused", () => {
    expect(pickBlockActionInput("grade-criterion", { slot: "x" })).toEqual({
      ok: false,
      error: '"grade-criterion" is not an action a block offers.',
    });
    expect(pickBlockActionInput("toString", {}).ok).toBe(false);
    expect(pickBlockActionInput("answer-ask", { text: "yes" })).toEqual({
      ok: false,
      error: '"answer-ask" needs slot.',
    });
    expect(pickBlockActionInput("answer-ask", { slot: "budget-2" })).toEqual({
      ok: false,
      error: '"answer-ask" needs text or value.',
    });
  });

  it("keeps the ask's version as a positive integer, refuses anything else", () => {
    const answer = (askVersion: unknown) =>
      pickBlockActionInput("answer-ask", {
        slot: "s",
        text: "x",
        askVersion,
      });
    expect(answer(2)).toMatchObject({ ok: true, input: { askVersion: 2 } });
    for (const bad of [0, 1.5, "2", null]) {
      expect(answer(bad)).toEqual({
        ok: false,
        error: "askVersion must be a positive integer.",
      });
    }
  });

  it("an answer's words may be longer than a title", () => {
    const text = "y".repeat(1500);
    expect(pickBlockActionInput("answer-ask", { slot: "s", text })).toEqual({
      ok: true,
      action: "answer-ask",
      input: { slot: "s", text },
    });
  });
});

describe("what came of it: the door's word, never an optimistic yes", () => {
  it("a thrown refusal: moved on is stale, refused is denied, anything else failed", () => {
    const cases: Array<[unknown, BlockActionResult]> = [
      // Answered meanwhile (the door's `requireOpen`, `not_open`).
      [{ data: { code: "CONFLICT" }, message: "no longer open" }, "stale"],
      // The agent re-asked (`ask_changed:`).
      [
        {
          data: { code: "CONFLICT" },
          message: `${ASK_CHANGED_PREFIX} the question changed`,
        },
        "stale",
      ],
      [
        {
          data: { code: "BAD_REQUEST" },
          message: `"Budget" ${SLOT_MOVED_ON_PHRASES.alreadyDone}`,
        },
        "stale",
      ],
      // An agent key, a non-owner, a bad answer.
      [
        {
          data: { code: "FORBIDDEN" },
          message: "Only the person can answer — an agent key cannot.",
        },
        "denied",
      ],
      [{ data: { code: "NOT_FOUND" }, message: "not found" }, "denied"],
      [{ data: { code: "BAD_REQUEST" }, message: "ask_invalid: no" }, "denied"],
      // Signed out, the pod down, a bug: retry, never "refused".
      [{ data: { code: "UNAUTHORIZED" }, message: "sign in" }, "failed"],
      [{ data: { code: "INTERNAL_SERVER_ERROR" } }, "failed"],
      [new TypeError("Failed to fetch"), "failed"],
      [undefined, "failed"],
    ];
    for (const [err, result] of cases)
      expect(blockActionErrorResult(err), JSON.stringify(err)).toBe(result);
  });

  it("the host's answer carries the result; the frame reads it back, and only an approved answer is applied", () => {
    for (const result of BLOCK_ACTION_RESULTS)
      expect(blockActionResult(blockActionAnswer(result))).toBe(result);
    expect(blockActionAnswer("stale", { error: "moved on" })).toEqual({
      status: "denied",
      data: { result: "stale" },
      error: "moved on",
    });
    expect(blockActionAnswer("denied")).toEqual({
      status: "denied",
      data: { result: "denied" },
      error: BLOCK_ACTION_REFUSED,
    });
    // A result that disagrees with the status is never believed.
    expect(
      blockActionResult({ status: "denied", data: { result: "applied" } })
    ).toBe("denied");
    expect(
      blockActionResult({ status: "approved", data: { result: "stale" } })
    ).toBe("applied");
    // A host refusal before any door (review, the in-flight cap) carries none.
    expect(blockActionResult({ status: "denied" })).toBe("denied");
  });
});

describe("the seam: the frame's lean read draws what the whole session read draws", () => {
  const strip = (read: EmbedAskRead) => {
    const o = open(read);
    const { key: _sk, ...stored } = o.stored;
    const { key: _ok, ...source } = o.source as Record<string, unknown>;
    return { ...o, stored, source };
  };

  it("the same open card and the same action, by label or by key", () => {
    const whole = readOf(session());
    for (const ref of ["Budget", "budget-2"]) {
      const lean = askSlotAnswer(session(), ref);
      expect(lean).not.toBeNull();
      // One slot, the asker only: nothing else of the session crosses.
      expect(lean!.expectedOutputs).toHaveLength(1);
      expect(lean!.participants).toEqual([
        { id: "agent-1", name: "Researcher" },
      ]);
      const read = readOf(lean, ref);
      expect(open(read).key).toBe(open(whole).key);
      expect(strip(read)).toEqual(strip(whole));
      expect(blockActions({ kind: "ask", read })).toEqual(
        blockActions({ kind: "ask", read: whole })
      );
    }
  });

  it("a member reads the same card a member reads on the session page", () => {
    const lean = askSlotAnswer(session({ viewerRole: "member" }), "Budget");
    expect(open(readOf(lean)).canAnswer).toBe(false);
  });

  it("an answered question reads answered through it", () => {
    const s = session();
    Object.assign(s.expectedOutputs[1]!, {
      owner: "agent",
      answer: { text: "Yes" },
    });
    const read = readOf(askSlotAnswer(s, "budget-2"), "budget-2");
    expect(read).toEqual({ state: "answered", answer: "Yes", attested: false });
    expect(read).toEqual(readOf(s, "budget-2"));
  });

  it("no slot, two owed slots of one label, or no session: null (the door's error), never an empty question", () => {
    expect(askSlotAnswer(session(), "Launch date")).toBeNull();
    const twice = session();
    twice.expectedOutputs[0] = { ...twice.expectedOutputs[1]! };
    expect(askSlotAnswer(twice, "Budget")).toBeNull();
    expect(askSlotAnswer(null, "Budget")).toBeNull();
  });
});

describe("the proposal card's actions: approve and reject in place (frame contract 36)", () => {
  const PROPOSAL = "22222222-2222-4222-8222-222222222222";
  const answer = (
    over: Partial<ProposalCardAnswer> = {}
  ): ProposalCardAnswer => ({
    id: PROPOSAL,
    status: "pending",
    heading: 'Update Decision "Pricing"',
    title: 'Update "Pricing"',
    askedBy: "Claude Code",
    askedByRole: "agent",
    createdAt: null,
    revision: 3,
    decidedBy: null,
    decidedAt: null,
    viewerCanReview: true,
    viewerCanReviewReason: null,
    needsInput: false,
    pageOnly: null,
    ...over,
  });
  const card = (over: Partial<ProposalCardAnswer> = {}) =>
    proposalEmbedRead({ isLoading: false, error: null, data: answer(over) });

  it("each names the ONE door every surface approves and rejects through", () => {
    expect(BLOCK_ACTIONS["approve-proposal"]).toMatchObject({
      door: "proposals.approve",
      subjectKind: "proposal",
      input: {},
    });
    expect(BLOCK_ACTIONS["reject-proposal"]).toMatchObject({
      door: "proposals.reject",
      subjectKind: "proposal",
      input: { reason: "text" },
    });
  });

  it("an open request: approve and reject on it, bound to the revision the card shows", () => {
    const actions = blockActions({ kind: "proposal", read: card() });
    expect(actions.map((a) => a.action)).toEqual([
      "approve-proposal",
      "reject-proposal",
    ]);
    for (const a of actions) {
      expect(a.subject).toEqual({ kind: "proposal", id: PROPOSAL });
      expect(a.canAct).toBe(true);
      expect(proposalRevisionOf(a.fingerprint)).toBe(3);
      expect(a.bound).toEqual({});
    }
    // The payload: the action, the request, what the person gave, the revision.
    expect(blockActPayload(actions[1]!, { reason: "Not now" })).toEqual({
      action: "reject-proposal",
      subjectId: PROPOSAL,
      input: { reason: "Not now" },
      fingerprint: "3",
    });
  });

  it("a viewer the pod says may not decide it, or a read-only host: drawn, not theirs to act", () => {
    for (const a of blockActions({
      kind: "proposal",
      read: card({ viewerCanReview: false }),
    }))
      expect(a.canAct).toBe(false);
    for (const a of blockActions(
      { kind: "proposal", read: card() },
      { readOnly: true }
    ))
      expect(a.canAct).toBe(false);
  });

  it("nothing to do on a request that is decided, needs its page, hidden, failed or loading", () => {
    const reads: EmbedProposalRead[] = [
      card({ status: "approved" }),
      card({ status: "rejected" }),
      card({ needsInput: true }),
      card({ pageOnly: "executable_skill" }),
      card({ pageOnly: "acts_on_its_own" }),
      { state: "hidden" },
      { state: "failed", retrying: false },
      { state: "loading" },
    ];
    for (const read of reads)
      expect(blockActions({ kind: "proposal", read })).toEqual([]);
  });

  it("approve takes no input; reject keeps only its reason", () => {
    expect(
      pickBlockActionInput("approve-proposal", { proposalId: "x", door: "y" })
    ).toEqual({ ok: true, action: "approve-proposal", input: {} });
    expect(
      pickBlockActionInput("reject-proposal", {
        reason: "Wrong client",
        status: "approved",
      })
    ).toEqual({
      ok: true,
      action: "reject-proposal",
      input: { reason: "Wrong client" },
    });
    expect(pickBlockActionInput("reject-proposal", {})).toEqual({
      ok: true,
      action: "reject-proposal",
      input: {},
    });
    expect(pickBlockActionInput("reject-proposal", { reason: "" }).ok).toBe(
      false
    );
  });

  it("a refusal's code rides a denial only (frame contract 36)", () => {
    expect(
      blockActionAnswer("denied", {
        error: "Not authorized",
        code: "FORBIDDEN",
      })
    ).toEqual({
      status: "denied",
      data: { result: "denied" },
      error: "Not authorized",
      code: "FORBIDDEN",
    });
    expect(blockActionAnswer("applied", { code: "FORBIDDEN" })).toEqual({
      status: "approved",
      data: { result: "applied" },
    });
  });
});

describe("a child card's Stop (frame contract 49)", () => {
  const CHILD = "55555555-5555-4555-8555-555555555555";
  const child = (over: Partial<RoomChildCard> = {}): RoomChildCard => ({
    sessionId: CHILD,
    title: "Build the door",
    status: "active",
    statusLabel: "Active",
    agent: {
      state: "working",
      name: "Claude Code",
      computer: "MacBook",
      since: null,
    },
    agentUserId: "agent-1",
    role: null,
    computer: "MacBook",
    lastLine: null,
    question: null,
    openQuestions: 0,
    run: null,
    tookOverFrom: null,
    ...over,
  });

  it("names the child-run door: the agent comes off, its run ends now", () => {
    expect(BLOCK_ACTIONS["stop-session"]).toMatchObject({
      door: "focusSessions.detachAgent",
      subjectKind: "session",
      input: { agentId: "string!" },
      confirm: true,
      destructive: true,
    });
  });

  it("a child an agent holds: Stop, bound to the agent the card shows", () => {
    const [stop, ...rest] = blockActions({ kind: "child", read: child() });
    expect(rest).toEqual([]);
    expect(stop).toMatchObject({
      action: "stop-session",
      subject: { kind: "session", id: CHILD },
      bound: { agentId: "agent-1" },
      fingerprint: "agent-1",
      canAct: true,
    });
    // The person never re-targets it: the read's agent wins over the input.
    expect(blockActPayload(stop!, { agentId: "someone-else" })).toEqual({
      action: "stop-session",
      subjectId: CHILD,
      input: { agentId: "agent-1" },
      fingerprint: "agent-1",
    });
  });

  it("nothing to stop: no agent holds it, or it ended", () => {
    expect(
      blockActions({ kind: "child", read: child({ agentUserId: null }) })
    ).toEqual([]);
    for (const status of ["closed", "cancelled", "failed"])
      expect(blockActions({ kind: "child", read: child({ status }) })).toEqual(
        []
      );
  });

  it("a read-only host draws it, not the viewer's to press", () => {
    const [stop] = blockActions(
      { kind: "child", read: child() },
      { readOnly: true }
    );
    expect(stop?.canAct).toBe(false);
  });

  it("its input is the agent alone", () => {
    expect(
      pickBlockActionInput("stop-session", {
        agentId: "agent-1",
        removeAs: "take_over",
      })
    ).toEqual({
      ok: true,
      action: "stop-session",
      input: { agentId: "agent-1" },
    });
    expect(pickBlockActionInput("stop-session", {}).ok).toBe(false);
  });
});
