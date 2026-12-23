import { describe, expect, it } from "vitest";
import { askEnvelopeProblems } from "./envelope.js";
import { ASK_COPY, askNextTimeView, type Ask } from "./index.js";

/**
 * An act says how it could be automated next time (plan aad5dabc, S6), checked
 * through the envelope every question door parses.
 */
const PROPOSAL = "6f1c2c1e-0000-4000-8000-0000000000aa";
const envelope = (nextTime: unknown) => ({
  question: "Apply the pod update",
  why: "Only you hold the server's sign-in.",
  unblocks: "The deploy of the pricing page",
  ask: {
    mode: "act",
    steps: ["Open Updates", "Press Update"],
    stakes: "routine",
    lookedAt: [{ kind: "document", id: "d-1" }],
    nextTime,
  },
});
const file = (nextTime: unknown) => askEnvelopeProblems(envelope(nextTime));

describe("nextTime on an act ask", () => {
  it("the envelope keeps the line, trimmed, and the proposal it points at", () => {
    const filed = file({
      line: " A rule that updates at night ",
      proposalId: PROPOSAL,
    });
    expect(filed.ok && filed.envelope.ask).toMatchObject({
      nextTime: { line: "A rule that updates at night", proposalId: PROPOSAL },
    });
  });

  it("is optional", () => {
    expect(file(undefined).ok).toBe(true);
  });

  it.each([
    ["an empty line", { line: "  " }],
    ["no line", { proposalId: PROPOSAL }],
    ["a line over 200 characters", { line: "x".repeat(201) }],
    ["a proposal id that is not one", { line: "A rule", proposalId: "soon" }],
    ["a key it does not know", { line: "A rule", automation: {} }],
  ])("refuses %s, naming the field", (_what, nextTime) => {
    const refused = file(nextTime);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.refusals[0]?.message).toContain(
      "ask.nextTime"
    );
  });
});

describe("askNextTimeView", () => {
  const act = (nextTime?: object) => ({ mode: "act", nextTime }) as Ask;

  it("one line; the door only when a proposal is attached", () => {
    expect(askNextTimeView(act({ line: "A rule at night" }))).toEqual({
      line: "Next time: A rule at night",
      door: null,
    });
    expect(
      askNextTimeView(act({ line: "A rule at night", proposalId: PROPOSAL }))
        ?.door
    ).toEqual({
      action: {
        kind: "door",
        door: "proposal:review",
        label: ASK_COPY.automateNextTime,
      },
      proposalId: PROPOSAL,
    });
  });

  it("nothing when the act says nothing, or the ask is not an act", () => {
    expect(askNextTimeView(act())).toBeNull();
    expect(askNextTimeView({ mode: "confirm" })).toBeNull();
    expect(askNextTimeView(null)).toBeNull();
  });
});
