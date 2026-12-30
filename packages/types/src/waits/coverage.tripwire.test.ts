/**
 * Tripwire: every transition subject type and every open thing kind has a
 * coverage entry. Tried to defeat: a fake subject type, a fake class and a
 * removed entry each fail the pure check.
 */
import { describe, expect, it } from "vitest";
import { TRANSITION_SUBJECT_TYPES } from "../lifecycle/index.js";
import {
  OPEN_THING_KINDS,
  WAIT_COVERAGE,
  undeclaredOpenThings,
} from "./coverage.js";
import { WAIT_ONLY_SUBJECT_TYPES, isWaitOnlySubjectType } from "./model.js";

describe("wait coverage", () => {
  it("declares every transition subject type", () => {
    expect(
      undeclaredOpenThings({
        proposalClasses: [],
        subjectTypes: TRANSITION_SUBJECT_TYPES,
      })
    ).toEqual([]);
  });

  it("has an entry for every kind, and waits:false always says why", () => {
    for (const k of OPEN_THING_KINDS) {
      const c = WAIT_COVERAGE[k];
      expect(c, k).toBeDefined();
      if (!c.waits) expect(c.reason.length).toBeGreaterThan(10);
    }
  });

  it("what only waits is never read as something that can be held", () => {
    expect(WAIT_ONLY_SUBJECT_TYPES.every(isWaitOnlySubjectType)).toBe(true);
    expect(TRANSITION_SUBJECT_TYPES.filter(isWaitOnlySubjectType)).toEqual([]);
  });

  it("fails for a fake subject type, a fake class and a missing entry", () => {
    expect(
      undeclaredOpenThings({
        proposalClasses: ["fakeClass"],
        subjectTypes: ["fake_subject"],
      })
    ).toEqual(["proposal.fakeClass", "subject:fake_subject"]);
    const { task: _task, ...rest } = WAIT_COVERAGE;
    expect(
      undeclaredOpenThings({
        proposalClasses: [],
        subjectTypes: ["entity"],
        coverage: rest,
      })
    ).toEqual(["task"]);
  });
});
