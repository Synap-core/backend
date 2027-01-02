/**
 * The one-flow trail: its order, its count, and where a step's page is.
 * Each row rules out a wrong outcome: a step missing from the trail, a step
 * numbered by its place in the pod's list rather than on the trail.
 */
import { describe, expect, it } from "vitest";
import { START_STEP_IDS } from "@synap-core/types/onboarding/start";
import { TRAIL_STEPS, startStepHref, startStepNumber } from "./start-model";

describe("the one-flow trail", () => {
  it("runs intent, tools, projects, ai, access: five steps, done is none", () => {
    expect(TRAIL_STEPS).toEqual([
      "start:intent",
      "start:tools",
      "start:projects",
      "start:ai",
      "start:access",
    ]);
    expect(START_STEP_IDS.at(-1)).toBe("start:done");
  });

  it.each([
    ["start:intent", 1, "/start"],
    ["start:ai", 4, "/start/ai"],
    ["start:access", 5, "/start/access"],
  ] as const)("%s is step %i of 5 at %s", (step, n, href) => {
    expect(startStepNumber(step)).toEqual({ n, of: 5 });
    expect(startStepHref(step)).toBe(href);
  });
});
