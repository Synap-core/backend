/**
 * `/start/ai`'s reading of the pod's count. Each row rules out a wrong
 * outcome: a failed count read as "connected" or as "none", a zero treated as
 * connected, a forced Continue before any AI is connected.
 */
import { describe, expect, it } from "vitest";
import { aiConnectionOf, aiStepAction } from "./ai-model";

describe("aiConnectionOf", () => {
  it("a count above zero is connected, with its count", () => {
    expect(aiConnectionOf(2)).toEqual({ kind: "connected", count: 2 });
  });

  it("zero is none; a failed count (null) is unmeasured, never none", () => {
    expect(aiConnectionOf(0)).toEqual({ kind: "none" });
    expect(aiConnectionOf(null)).toEqual({ kind: "unmeasured" });
  });
});

describe("aiStepAction", () => {
  it("continues only when an AI is connected; skips when none or unmeasured", () => {
    expect(aiStepAction(1)).toBe("continue");
    expect(aiStepAction(0)).toBe("skip");
    expect(aiStepAction(null)).toBe("skip");
  });
});
