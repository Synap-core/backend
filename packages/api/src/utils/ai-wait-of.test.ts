/**
 * `aiWaitOf`: THE payer or service split of an AI wait, shared by the check
 * gate whose judge could not run (`judgeOutOf`) and the run whose AI turn was
 * refused (`holdRunOnAi`). Pure.
 *
 * The parity table is DERIVED from every code the classification knows
 * (`AI_FAILURE_CODES` plus the IS-only codes, read off `resolveAiFailureState`)
 * and checked against the reading the check gate made before the split was
 * shared: `resolveAiAvailability({ failureCode }).actor`. A code added to
 * either union joins the check by existing.
 */
import { describe, expect, it } from "vitest";
import {
  AI_FAILURE_CODES,
  resolveAiAvailability,
} from "@synap-core/types/ai-availability";
import { aiWaitOf } from "./ai-failure.js";

const IS_ONLY = ["insufficient_credit", "auth", "rate_limit", "provider_error"];
const ALL = [...AI_FAILURE_CODES, ...IS_ONLY];

/** The check gate's reading before the split was shared (stage-gate.ts). */
function before(codes: readonly string[]): "payer" | "service" | undefined {
  const actors = codes.map(
    (c) => resolveAiAvailability({ failureCode: c }).actor
  );
  if (actors.length === 0 || actors.some((a) => a === null)) return undefined;
  return actors.every((a) => a === "payer") ? "payer" : "service";
}

describe("aiWaitOf", () => {
  it("names who ends each availability refusal; a transient or unknown code ends no wait", () => {
    expect(aiWaitOf(["credits_empty"])).toBe("payer");
    expect(aiWaitOf(["access_suspended"])).toBe("payer");
    expect(aiWaitOf(["not_entitled"])).toBe("payer");
    expect(aiWaitOf(["llm_budget_exceeded"])).toBe("service");
    expect(aiWaitOf(["circuit_open"])).toBe("service");
    expect(aiWaitOf(["insufficient_credit"])).toBe("service");
    expect(aiWaitOf(["rate_limit"])).toBeUndefined();
    expect(aiWaitOf(["timeout"])).toBeUndefined();
    expect(aiWaitOf(["a_code_from_a_newer_is"])).toBeUndefined();
    expect(aiWaitOf([undefined])).toBeUndefined();
    expect(aiWaitOf([])).toBeUndefined();
  });

  it("several refusals: payer only when every one is a payer's; any transient one ends no wait", () => {
    expect(aiWaitOf(["credits_empty", "access_suspended"])).toBe("payer");
    expect(aiWaitOf(["credits_empty", "llm_budget_exceeded"])).toBe("service");
    expect(aiWaitOf(["credits_empty", "timeout"])).toBeUndefined();
  });

  it("reads every classified code exactly as the check gate did before the split was shared", () => {
    // Non-vacuity: the derived set holds every class of answer.
    expect(ALL.length).toBeGreaterThan(20);
    const answers = new Set(ALL.map((c) => String(aiWaitOf([c]))));
    expect(answers).toEqual(new Set(["payer", "service", "undefined"]));
    for (const c of ALL) expect([c, aiWaitOf([c])]).toEqual([c, before([c])]);
    for (const a of ALL)
      for (const b of ALL)
        expect([a, b, aiWaitOf([a, b])]).toEqual([a, b, before([a, b])]);
  });
});
