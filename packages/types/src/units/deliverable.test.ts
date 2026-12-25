import { describe, it, expect } from "vitest";
import {
  newestOwedFirst,
  deliverableOwedBy,
  isDecidedByAnswer,
  isDeliverableDelivered,
  isDeliverableOutstanding,
  resolveDeliverableState,
  slotStatusOf,
  tallyDeliverables,
  type DeliverableFacts,
} from "./deliverable.js";

const RETIRED = "2026-09-05T00:00:00.000Z";

/**
 * Every row names the rule it RULES OUT. The candidates are the rules this one
 * replaced or nearly became:
 *   A. `owner === "agent"` for the session's side (drops the pre-`owner` corpus)
 *   B1. retirement checked on the human branch only (a retired AGENT slot
 *      then still reads owed by the session — "working")
 *   B2. retirement checked on the agent branch only (a retired HUMAN slot
 *      then still reads "needs you")
 *   I. `!retiredAt` as "not retired" (a stamped-but-empty `""` reads owed,
 *      while the pod's SQL — `retiredAt IS NULL` — reads it retired)
 *   C. `status === "pending"` as "outstanding" (an unknown status reads done)
 *   D. owner checked before done (a delivered human slot reads "needs you")
 *   E. owner checked before the agent's claim (R6's first draft: a claimed
 *      human slot reads "needs you" when the act asked is a judgement)
 *   F. "delegated ⇒ working" (a slot handed BACK reads as moving)
 *   G. "returned" checked before the owner (a returned slot the person now
 *      owns reads "blocked" — waiting on X — when it is waiting on YOU)
 *   H. "the session's ⇒ working" whatever the session (a closed session's
 *      undelivered slot reads as being worked)
 */
const FIXTURES: Array<{
  name: string;
  slot: DeliverableFacts;
  terminal: boolean;
  owedBy: "you" | "session" | null;
  state: string;
  rulesOut: string;
}> = [
  {
    name: "absent owner, pending",
    slot: {},
    terminal: false,
    owedBy: "session",
    state: "working",
    rulesOut: "A",
  },
  {
    name: "human, pending",
    slot: { owner: "human" },
    terminal: false,
    owedBy: "you",
    state: "needs_you",
    rulesOut: "—",
  },
  {
    name: "human, retired",
    slot: { owner: "human", retiredAt: RETIRED },
    terminal: true,
    owedBy: null,
    state: "done",
    rulesOut: "B2",
  },
  {
    name: "agent, retired",
    slot: { owner: "agent", retiredAt: RETIRED },
    terminal: false,
    owedBy: null,
    state: "done",
    rulesOut: "B1",
  },
  {
    name: "human, retired with an empty stamp",
    slot: { owner: "human", retiredAt: "" },
    terminal: false,
    owedBy: null,
    state: "done",
    rulesOut: "I",
  },
  {
    name: "unknown status",
    slot: { status: "archived", owner: "human" },
    terminal: false,
    owedBy: "you",
    state: "needs_you",
    rulesOut: "C",
  },
  {
    name: "human, done",
    slot: { owner: "human", status: "done" },
    terminal: false,
    owedBy: null,
    state: "done",
    rulesOut: "D",
  },
  {
    name: "human, claimed done",
    slot: { owner: "human", claimedDone: true },
    terminal: false,
    owedBy: "you",
    state: "needs_review",
    rulesOut: "E",
  },
  {
    name: "agent, returned",
    slot: { owner: "agent", returnedReason: "no access" },
    terminal: false,
    owedBy: "session",
    state: "blocked",
    rulesOut: "F",
  },
  {
    name: "human, returned",
    slot: { owner: "human", returnedReason: "no access" },
    terminal: false,
    owedBy: "you",
    state: "needs_you",
    rulesOut: "G",
  },
  {
    name: "agent, session closed",
    slot: { owner: "agent" },
    terminal: true,
    owedBy: "session",
    state: "not_started",
    rulesOut: "H",
  },
];

describe("deliverable state — the discriminating table", () => {
  for (const f of FIXTURES) {
    it(`${f.name} → ${f.owedBy ?? "nobody"} / ${f.state} (rules out ${f.rulesOut})`, () => {
      expect(deliverableOwedBy(f.slot)).toBe(f.owedBy);
      expect(
        resolveDeliverableState(f.slot, { sessionTerminal: f.terminal }).state
      ).toBe(f.state);
    });
  }

  it("a done slot on a terminal session reads done — never needs_you, whoever owned it", () => {
    for (const owner of ["human", "agent", undefined]) {
      const view = resolveDeliverableState(
        { status: "done", ...(owner ? { owner } : {}) },
        { sessionTerminal: true }
      );
      expect(view.state, `owner=${owner}`).toBe("done");
    }
  });

  it("returns a tone and a glyph, never a colour", () => {
    const view = resolveDeliverableState(
      { owner: "human" },
      { sessionTerminal: false }
    );
    expect(view).toMatchObject({ tone: "primary", glyph: "person" });
  });

  it("outstanding and owed-by partition: retired and done are owed by nobody, symmetrically", () => {
    expect(isDeliverableOutstanding({ retiredAt: RETIRED })).toBe(false);
    for (const owner of ["human", "agent", undefined]) {
      expect(deliverableOwedBy({ owner, retiredAt: RETIRED })).toBeNull();
      expect(deliverableOwedBy({ owner, status: "done" })).toBeNull();
    }
  });
});

/**
 * OPTIONAL slots (`optional: true`, declared at birth). Each row names the
 * rival it rules out:
 *   O1. optional ignored — the unfilled slot reads owed ("needs you" / "working")
 *   O2. optional folded into "done" — the unfilled slot reads delivered
 *   O3. optional checked before `done` — a FILLED optional slot loses its mark
 *   O4. `!optional` / truthy test — a non-`true` value (`"false"`) lets go
 */
describe("optional slots — owed by nobody, still produced when filled", () => {
  it("an unfilled optional HUMAN slot is owed by nobody and reads not_started (O1, O2)", () => {
    const slot = { owner: "human", optional: true };
    expect(isDeliverableOutstanding(slot)).toBe(false);
    expect(deliverableOwedBy(slot)).toBeNull();
    expect(
      resolveDeliverableState(slot, { sessionTerminal: false }).state
    ).toBe("not_started");
  });

  it("an unfilled optional AGENT slot is not 'working' either (O1)", () => {
    expect(deliverableOwedBy({ optional: true })).toBeNull();
    expect(
      resolveDeliverableState({ optional: true }, { sessionTerminal: false })
        .state
    ).toBe("not_started");
  });

  it("a FILLED optional slot reads done and counts as produced (O3)", () => {
    const slot = { optional: true, status: "done" };
    expect(
      resolveDeliverableState(slot, { sessionTerminal: false }).state
    ).toBe("done");
    expect(tallyDeliverables([slot, { optional: true }, {}])).toEqual({
      done: 1,
      total: 2,
      owedByYou: 0,
    });
  });

  it("only a real `true` lets go — anything else is still owed (O4)", () => {
    expect(
      deliverableOwedBy({
        owner: "human",
        optional: "false" as unknown as boolean,
      })
    ).toBe("you");
    expect(deliverableOwedBy({ owner: "human", optional: false })).toBe("you");
  });
});

describe("tallyDeliverables", () => {
  it("counts done, done+owed, and the person's owed — a retired slot is in no count", () => {
    expect(
      tallyDeliverables([
        { status: "done" },
        { status: "done", owner: "human" },
        { owner: "human" },
        { owner: "human", retiredAt: RETIRED },
        { owner: "agent" },
        {},
      ])
    ).toEqual({ done: 2, total: 5, owedByYou: 1 });
  });

  it("nothing declared is zero of zero, not a failure", () => {
    expect(tallyDeliverables([])).toEqual({ done: 0, total: 0, owedByYou: 0 });
  });
});

/**
 * Delivered = `done` OR decided by the person's answer (`isDecidedByAnswer`).
 * The floor every owed reader shares, so a decided slot is owed by nobody,
 * counts as done, and reads done. Rival ruled out: "delivered ⇔ status done"
 * (an answered decision then sits in the agent's open work forever).
 */
describe("a decision the person answered is delivered", () => {
  const ANSWER = { text: "EU", askSnapshot: { mode: "choose" } };
  const decided: DeliverableFacts = {
    kind: "decision",
    decisionId: "d-1",
    answer: ANSWER,
  };

  it("is decided only with a decision AND a confirm/choose answer, never a grade", () => {
    expect(isDecidedByAnswer(decided)).toBe(true);
    expect(
      isDecidedByAnswer({
        ...decided,
        answer: { askSnapshot: { mode: "confirm" } },
      })
    ).toBe(true);
    expect(isDecidedByAnswer({ ...decided, decisionId: undefined })).toBe(
      false
    );
    expect(isDecidedByAnswer({ ...decided, decisionId: "" })).toBe(false);
    expect(isDecidedByAnswer({ ...decided, answer: undefined })).toBe(false);
    expect(isDecidedByAnswer({ ...decided, answer: { text: "EU" } })).toBe(
      false
    );
    expect(
      isDecidedByAnswer({
        ...decided,
        answer: { askSnapshot: { mode: "act" } },
      })
    ).toBe(false);
    expect(isDecidedByAnswer({ ...decided, kind: "criterion" })).toBe(false);
    expect(isDecidedByAnswer({ ...decided, criterionKey: "c1" })).toBe(false);
  });

  it("is delivered, owed by nobody, done in the tally and the state", () => {
    expect(isDeliverableDelivered(decided)).toBe(true);
    expect(isDeliverableOutstanding(decided)).toBe(false);
    expect(deliverableOwedBy({ ...decided, owner: "human" })).toBeNull();
    expect(tallyDeliverables([decided, { kind: "doc" }])).toEqual({
      done: 1,
      total: 2,
      owedByYou: 0,
    });
    expect(
      resolveDeliverableState(
        { ...decided, claimedDone: true },
        { sessionTerminal: false }
      ).state
    ).toBe("done");
  });

  it("an open ask on a decision (no answer yet) is still the person's", () => {
    const asked = { kind: "decision", decisionId: "d-1", owner: "human" };
    expect(isDeliverableOutstanding(asked)).toBe(true);
    expect(deliverableOwedBy(asked)).toBe("you");
  });
});

/**
 * A REFUSAL (`answer.value.type === "declined"`) never reads as decided: the
 * person said no, which decides nothing. The discriminating input is a
 * refused decision that ALREADY carries a `decisionId` (an ask opened for a
 * decision has one before anyone answers) and a confirm/choose snapshot —
 * every other clause of `isDecidedByAnswer` says "decided" on it. Rival ruled
 * out: "a decisionId + a confirm/choose answer is a decision".
 */
describe("a refused ask is never decided, never delivered", () => {
  const REFUSED = {
    text: "Refused: not this quarter",
    value: { type: "declined", reason: "not this quarter" },
    askSnapshot: { mode: "choose", chosenKey: null },
  };
  const refused: DeliverableFacts = {
    kind: "decision",
    decisionId: "d-1",
    answer: REFUSED,
  };

  it("is not decided, not delivered, still outstanding (the agent's)", () => {
    expect(isDecidedByAnswer(refused)).toBe(false);
    expect(
      isDecidedByAnswer({
        ...refused,
        answer: { ...REFUSED, askSnapshot: { mode: "confirm" } },
      })
    ).toBe(false);
    expect(isDeliverableDelivered(refused)).toBe(false);
    expect(isDeliverableOutstanding(refused)).toBe(true);
    expect(deliverableOwedBy(refused)).toBe("session");
    expect(tallyDeliverables([refused])).toEqual({
      done: 0,
      total: 1,
      owedByYou: 0,
    });
  });

  it("reads blocked on the refusal, on an open session and a finished one", () => {
    for (const sessionTerminal of [false, true]) {
      const view = resolveDeliverableState(refused, { sessionTerminal });
      expect(view.state).toBe("blocked");
    }
  });

  it("the same answer with a real pick is still a decision (no over-reach)", () => {
    expect(
      isDecidedByAnswer({
        ...refused,
        answer: { ...REFUSED, value: { type: "chip" } },
      })
    ).toBe(true);
  });
});

describe("newestOwedFirst", () => {
  it("orders by owedSince, newest first; none last; ties keep their order", () => {
    const slots = [
      { k: "a", owedSince: "2026-11-01T00:00:00Z" },
      { k: "b", owedSince: null },
      { k: "c", owedSince: "2026-11-10T00:00:00Z" },
      { k: "d", owedSince: "2026-11-01T00:00:00Z" },
    ];
    expect([...slots].sort(newestOwedFirst).map((s) => s.k)).toEqual([
      "c",
      "a",
      "d",
      "b",
    ]);
  });
});

/**
 * W5 review (item 9): the readers that count and mark a slot read a declared
 * grade in its session's list, like needs-you does. A grade waiting on its
 * output is outstanding but not yet the person's; once the output is claimed
 * it is.
 */
describe("a failed check's old slot owes nothing itself (decision 472bad3b)", () => {
  const old = {
    kind: "criterion",
    label: "Check: tests pass",
    owner: "human",
    criterionKey: "tests-pass",
  };

  it("owed by nobody, and never read as done: its criterion is the debt", () => {
    expect(deliverableOwedBy(old)).toBeNull();
    expect(isDeliverableOutstanding(old)).toBe(false);
    expect(slotStatusOf(old, [old])).toBe("pending");
    expect(tallyDeliverables([old])).toEqual({
      done: 0,
      total: 0,
      owedByYou: 0,
    });
    for (const sessionTerminal of [false, true])
      expect(resolveDeliverableState(old, { sessionTerminal }).state).toBe(
        "unmeasured"
      );
    // Graded, it is done like any slot.
    expect(
      resolveDeliverableState(
        { ...old, status: "done" },
        { sessionTerminal: false }
      ).state
    ).toBe("done");
  });

  it("the person's own ask of another kind stays theirs", () => {
    expect(deliverableOwedBy({ ...old, kind: "decision" })).toBe("you");
    expect(deliverableOwedBy({ ...old, outputKey: "tests" })).toBe("you");
    expect(deliverableOwedBy({ ...old, askedBy: "agent-1" })).toBe("you");
  });
});

describe("a declared grade read in its session's list", () => {
  const grade = {
    kind: "criterion",
    label: "Check: the copy reads well",
    owner: "human",
    outputKey: "landing-copy",
  };
  const copy = { key: "landing-copy", label: "Landing copy" };
  const waiting = [grade, copy];
  const due = [grade, { ...copy, claimedDone: true }];

  it("tallyDeliverables: outstanding, owed by you only once the output is made", () => {
    expect(tallyDeliverables(waiting)).toEqual({
      done: 0,
      total: 2,
      owedByYou: 0,
    });
    expect(tallyDeliverables(due).owedByYou).toBe(1);
  });

  it("slotStatusOf: pending while it waits, owed once due; alone it reads owed", () => {
    expect(slotStatusOf(grade, waiting)).toBe("pending");
    expect(slotStatusOf(grade, due)).toBe("owed");
    expect(slotStatusOf(grade)).toBe("owed");
  });

  it("resolveDeliverableState: the agent's work while it waits, the person's once due", () => {
    expect(
      resolveDeliverableState(grade, {
        sessionTerminal: false,
        outputs: waiting,
      }).state
    ).toBe("working");
    expect(
      resolveDeliverableState(grade, { sessionTerminal: false, outputs: due })
        .state
    ).toBe("needs_you");
  });
});
