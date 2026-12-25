import { describe, expect, it } from "vitest";
import { buildRequestFromProposal, gateAnswerCovers } from "../index.js";

const reopens = { from: "paid", to: "overdue", label: "Paid → Overdue" };
const refusalReopens = { from: "paid", to: "draft", label: "Paid → Draft" };

const read = (data: Record<string, unknown>) =>
  buildRequestFromProposal({
    id: "p-1",
    targetType: "focus_session",
    targetId: "s-1",
    proposalType: "playbook.stage_gate",
    data: { changeType: "stage_gate", targetName: "Chase for INV-7", ...data },
  } as never);

describe("a step's request says what each answer reopens", () => {
  it("derives the words from the stored moves, whatever text is stored", () => {
    const request = read({
      reopens,
      refusalReopens,
      reasoning: "Only sends a reminder.",
    });
    expect(request.targetName).toBe(
      "Chase for INV-7 (also reopens it: Paid → Overdue)"
    );
    expect(request.reasoning).toBe(
      "Your yes also reopens it: Paid → Overdue. A no reopens it: Paid → Draft. Only sends a reminder."
    );
  });

  it("says nothing when no answer reopens anything", () => {
    const request = read({});
    expect(request.targetName).toBe("Chase for INV-7");
    expect(request.reasoning).toBeUndefined();
  });

  it("an answer covers the move its request named, and no other", () => {
    expect(gateAnswerCovers(reopens, "paid", "overdue")).toBe(true);
    expect(gateAnswerCovers(reopens, "void", "overdue")).toBe(false);
    expect(gateAnswerCovers(reopens, "paid", "draft")).toBe(false);
    expect(gateAnswerCovers(null, "paid", "overdue")).toBe(false);
  });
});
