/**
 * The one-flow trail: its order, its count, and where each step's page is.
 * Each row rules out a wrong outcome: a step missing from the trail, a trail
 * that still counts `defaults`, a step numbered by its place in the pod's
 * list rather than on the trail.
 */
import { describe, expect, it } from "vitest";
import { START_STEP_IDS } from "@synap-core/types/onboarding/start";
import {
  STEPS_WITH_PAGE,
  startStepHref,
  startStepNumber,
  stepCountsOf,
  type StartState,
} from "./start-model";

describe("the one-flow trail", () => {
  it("runs intent, tools, projects, ai, access: five pages, done is none", () => {
    expect(STEPS_WITH_PAGE).toEqual([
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
    ["start:tools", 2, "/start/tools"],
    ["start:projects", 3, "/start/projects"],
    ["start:ai", 4, "/start/ai"],
    ["start:access", 5, "/start/access"],
  ] as const)("%s is step %i of 5 at %s", (step, n, href) => {
    expect(startStepNumber(step)).toEqual({ n, of: 5 });
    expect(startStepHref(step)).toBe(href);
  });

  it.each([
    ["start:apps", "/start/apps"],
    ["start:defaults", "/start/defaults"],
  ] as const)(
    "%s is off the trail: it reads as the last step, its page stays",
    (step, href) => {
      expect(startStepNumber(step)).toEqual({ n: 5, of: 5 });
      expect(startStepHref(step)).toBe(href);
    }
  );
});

describe("stepCountsOf", () => {
  // The REAL `onboarding.startState` shape: the counts sit under `facts`.
  const state = (facts: StartState["facts"]): StartState => ({
    due: true,
    journey: null,
    next: "start:tools",
    cloud: null,
    facts,
  });

  it("reads the counts the router nests under facts", () => {
    expect(
      stepCountsOf(
        state({
          toolsInstalled: 3,
          projectsCount: 2,
          waysIn: 1,
          agentsConnected: 4,
        })
      )
    ).toEqual({ toolsInstalled: 3, projectsCount: 2, agentsConnected: 4 });
  });

  it("keeps 0 (an empty pod) apart from null (a failed read)", () => {
    expect(
      stepCountsOf(
        state({
          toolsInstalled: 0,
          projectsCount: null,
          waysIn: 0,
          agentsConnected: 0,
        })
      )
    ).toEqual({ toolsInstalled: 0, projectsCount: null, agentsConnected: 0 });
  });

  it("is null when the pod sends no facts", () => {
    expect(stepCountsOf(state(null))).toEqual({
      toolsInstalled: null,
      projectsCount: null,
      agentsConnected: null,
    });
  });
});
