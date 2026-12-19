/**
 * A parent automation run's error, written and read by ONE rule
 * (`child-failure.ts`): every sentence the writer makes reads back to the
 * child's own error, and no other error is mistaken for one.
 */
import { describe, expect, it } from "vitest";
import {
  childBudgetStopMessage,
  childFailureMessage,
  readChildFailure,
} from "./child-failure.js";

describe("readChildFailure reads back what the parent settle wrote", () => {
  it("a child that failed with an error: its error is the cause", () => {
    const message = childFailureMessage(
      1,
      1,
      "  The agent could not open https://example.test: 403\nretry later "
    );
    expect(message).toBe(
      "1 of 1 playbook run this run started failed. First failure: The agent could not open https://example.test: 403\nretry later"
    );
    expect(readChildFailure(message)).toEqual({
      kind: "failed",
      failed: 1,
      total: 1,
      cause: "The agent could not open https://example.test: 403\nretry later",
    });
  });

  it("a child that left no error: no cause, never the count as a reason", () => {
    expect(readChildFailure(childFailureMessage(2, 3, null))).toEqual({
      kind: "failed",
      failed: 2,
      total: 3,
      cause: null,
    });
    expect(readChildFailure(childFailureMessage(1, 1, "   "))?.cause).toBe(
      null
    );
  });

  it("a budget stop reads as one, with its cause", () => {
    expect(
      readChildFailure(childBudgetStopMessage(1, 2, "Spent its 12 turns"))
    ).toEqual({
      kind: "budget",
      failed: 1,
      total: 2,
      cause: "Spent its 12 turns",
    });
    expect(readChildFailure(childBudgetStopMessage(1, 1, null))?.cause).toBe(
      null
    );
  });

  it("the run's own error is not a child failure", () => {
    expect(readChildFailure("Webhook answered 500")).toBeNull();
    expect(readChildFailure(null)).toBeNull();
    expect(readChildFailure("")).toBeNull();
  });
});
