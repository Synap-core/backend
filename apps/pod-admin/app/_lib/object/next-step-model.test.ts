import { describe, expect, it } from "vitest";
import { objectNextOf } from "@synap-core/types/units";
import {
  resolveProcessHealthLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { declineOptionOf, nextStepOf } from "./next-step-model";

const ID = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const PROPOSAL = "33333333-3333-4333-8333-333333333333";
const rule = { kind: "automation", id: ID };
const thing = { kind: "entity", id: ID };

describe("nextStepOf — the mark and the one act pod admin offers", () => {
  it("a step only a person takes is a move in place, from the status the page read (founder review e870b7f6)", () => {
    const next = objectNextOf("entity", {
      nextMove: {
        kind: "step",
        actor: "user",
        label: "Your move: Approved",
        reason: "r",
        to: "approved",
        personOnly: true,
      },
    });
    const design = {
      ...thing,
      profileSlug: "ui-design",
      status: "in-review",
    };
    for (const where of ["itsPage", "row"] as const) {
      expect(nextStepOf(design, next, where)?.act).toEqual({
        kind: "move",
        entityId: ID,
        profileSlug: "ui-design",
        from: "in-review",
        to: "approved",
      });
    }
    // Without the status it was read in, nothing is moved blind.
    expect(nextStepOf(thing, next, "itsPage")?.act).toBeNull();
  });

  it("nothing next draws nothing; not read draws an unmeasured mark, no act", () => {
    expect(nextStepOf(rule, null, "row")).toBeNull();
    const unread = nextStepOf(rule, undefined, "row");
    expect(unread).toMatchObject({ measured: false, act: null, line: null });
    expect(unread?.pill.label).toBe(resolveStatusLabel("unmeasured"));
  });

  it("a move the status read could not make is unmeasured, never your turn", () => {
    const unknown = objectNextOf("entity", {
      nextMove: {
        kind: "unknown",
        actor: "none",
        label: "Next move unknown",
        reason: "r",
      },
    });
    const step = nextStepOf(thing, unknown, "itsPage");
    expect(step).toMatchObject({ measured: false, act: null });
    expect(step?.pill.label).not.toBe(resolveStatusLabel("needs_you"));
  });

  it("a draft is turned on in a row; on its own page the header holds Turn on", () => {
    const next = { action: "turn_on" as const, reason: "draft" };
    expect(nextStepOf(rule, next, "row")?.act).toEqual({
      kind: "turn_on",
      objectKind: "automation",
      id: ID,
    });
    expect(nextStepOf(rule, next, "row")?.pill.label).toBe(
      resolveProcessHealthLabel({ reason: "draft" })
    );
    expect(nextStepOf(rule, next, "itsPage")?.act).toBeNull();
  });

  it("a request to decide opens its review", () => {
    const next = {
      action: "review" as const,
      reason: "pending_proposal",
      proposalId: PROPOSAL,
    };
    expect(nextStepOf(thing, next, "itsPage")?.act).toEqual({
      kind: "review",
      proposalId: PROPOSAL,
    });
  });

  it("work owed in a session is one door to that session's page", () => {
    const next = {
      action: "answer" as const,
      reason: "owed_slot",
      sessionId: SESSION,
      label: "Answer: which plan?",
    };
    for (const where of ["row", "itsPage"] as const) {
      expect(nextStepOf(thing, next, where)?.act).toEqual({
        kind: "open",
        objectKind: "session",
        id: SESSION,
      });
    }
    expect(nextStepOf(thing, next, "row")).toMatchObject({
      line: "Answer: which plan?",
      measured: true,
    });
  });

  it("on its own page the line drops its \"Next: \" lead (the block is titled Next step); a row keeps it", () => {
    const next = objectNextOf("entity", {
      nextMove: {
        kind: "step",
        actor: "user",
        label: "Next: In progress",
        reason: "r",
        to: "in-progress",
      },
    });
    expect(nextStepOf(thing, next, "itsPage")?.line).toBe("In progress");
    expect(nextStepOf(thing, next, "row")?.line).toBe("Next: In progress");
  });

  it("any other step opens the object's page from a row, and is no act on that page", () => {
    const next = { action: "see_failure" as const, reason: "latest_failed" };
    expect(nextStepOf(rule, next, "row")?.act).toEqual({
      kind: "open",
      objectKind: "automation",
      id: ID,
    });
    expect(nextStepOf(rule, next, "itsPage")?.act).toBeNull();
    expect(nextStepOf(rule, next, "row")?.pill.kind).toBe("down");
  });
});

describe("declineOptionOf — the person's no beside a person-only yes", () => {
  // The decision kind's declared lifecycle (ensure-system-lifecycles.ts).
  const decision = [
    { key: "proposed", category: "open", humanOnly: false },
    { key: "accepted", category: "done", humanOnly: true },
    { key: "superseded", category: "lost", humanOnly: false },
    { key: "rejected", category: "lost", humanOnly: true },
  ];

  it("a proposed decision's Accept carries Reject, never the agents' Superseded", () => {
    expect(declineOptionOf("decision", decision, "accepted")).toBe("rejected");
  });

  it("another kind with the same person-only pair (an app: live / retired) gets no second button in this slice", () => {
    const app = [
      { key: "draft", category: "open" },
      { key: "live", category: "done", humanOnly: true },
      { key: "retired", category: "lost", humanOnly: true },
    ];
    expect(declineOptionOf("app", app, "live")).toBeNull();
    expect(declineOptionOf("decision", app, "live")).toBe("retired");
  });

  it("no person-only done, or no person-only way out: the move stays the one act", () => {
    expect(declineOptionOf("decision", decision, "superseded")).toBeNull();
    expect(
      declineOptionOf(
        "decision",
        [
          { key: "draft", category: "open" },
          { key: "live", category: "done", humanOnly: true },
          { key: "retired", category: "lost" },
        ],
        "live"
      )
    ).toBeNull();
    expect(
      declineOptionOf(
        "decision",
        [
          { key: "todo", category: "open" },
          { key: "done", category: "done" },
          { key: "cancelled", category: "lost", humanOnly: true },
        ],
        "done"
      )
    ).toBeNull();
  });
});
