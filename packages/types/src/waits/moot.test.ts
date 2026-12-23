/**
 * The reconciler's `moot:<proposalId>` condition in the ONE `until` grammar:
 * a Wait's door takes it; a hold and a question (`resolvesWhen`) never do.
 * Each case rules a wrong rule out.
 */
import { describe, expect, it } from "vitest";
import { untilProblem } from "../lifecycle/hold.js";
import { waitMet } from "./met.js";
import {
  parseWaitUntil,
  waitLookBack,
  waitUntilOf,
  waitUntilProblem,
} from "./until.js";

const ID = "3f1c9a52-0b7e-4a6d-9a43-5d2f8e1b7c90";
const ref = `moot:${ID}`;

describe("moot: in the until grammar", () => {
  it("a Wait takes it and stores its one spelling", () => {
    expect(waitUntilProblem({ moves: ref })).toBeNull();
    expect(waitUntilOf({ moves: `moot:${ID.toUpperCase()}` })).toEqual({
      ref,
      to: null,
      at: null,
    });
    expect(parseWaitUntil({ moves: ref })).toEqual({
      kind: "moot",
      proposalId: ID,
    });
    expect(waitLookBack(parseWaitUntil({ moves: ref })!)).toBe("state");
  });

  it("a hold and a question's resolvesWhen refuse it", () => {
    expect(untilProblem({ moves: ref })).toMatch(/reconciler/);
    expect(untilProblem({ moves: ref }, { dateRef: true })).toMatch(
      /reconciler/
    );
  });

  it("a `to` does not apply, and a non-uuid names nothing", () => {
    expect(waitUntilProblem({ moves: ref, to: "x" })).toMatch(/does not apply/);
    expect(waitUntilProblem({ moves: "moot:abc" })).not.toBeNull();
  });
});

describe("waitMet: moot", () => {
  const wait = {
    userId: "u",
    untilRef: ref,
    untilTo: null,
    since: new Date(),
  };
  it("is met by a reason, not by null", () => {
    expect(waitMet(wait, { now: new Date(), moot: "target_gone" })).toEqual({
      by: "moot",
      reason: "target_gone",
    });
    expect(waitMet(wait, { now: new Date(), moot: null })).toBeNull();
  });
  it("an unread fact is a caller error, never 'not met'", () => {
    expect(() => waitMet(wait, { now: new Date() })).toThrow(/moot/);
  });
});
