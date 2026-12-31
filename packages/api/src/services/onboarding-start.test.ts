/**
 * A pod whose templates declare no start cannot ask the first question: setup
 * goes on to the next step, it does not stop on an empty page.
 */
import { describe, expect, it } from "vitest";
import {
  deriveStartSteps,
  nextStartStep,
} from "@synap-core/types/onboarding/start";
import { startValuesForSteps } from "./onboarding-start.js";

const nextWith = (startsOffered: number) =>
  nextStartStep(
    deriveStartSteps({
      values: startValuesForSteps(null, startsOffered),
      waysIn: 0,
      toolsInstalled: 0,
      projectsCount: 0,
      spacesCount: 0,
      agentsConnected: 0,
      journeyStatus: null,
    })
  );

describe("startValuesForSteps", () => {
  it("no start to pick: the question is passed, the next step is due", () => {
    expect(nextWith(0)).toBe("start:tools");
  });

  it("with starts, the question waits for an answer", () => {
    expect(nextWith(3)).toBe("start:intent");
  });

  it("a recorded choice is kept, and the apps step is passed", () => {
    const intent = { slug: "crm", source: "here" as const, at: "2026-01-01" };
    expect(startValuesForSteps({ v: 1, intent }, 0)).toEqual({
      v: 1,
      intent,
      apps: { at: intent.at },
    });
  });
});
