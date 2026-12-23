/**
 * `template:<workspace id>` in the ONE `until` grammar: a Wait and a
 * question's `resolvesWhen` take it, a hold never does (hold-resume does not
 * read it), and it is met by what stands now.
 */
import { describe, expect, it } from "vitest";
import { AskResolvesWhenSchema } from "../ask/index.js";
import { untilProblem } from "../lifecycle/hold.js";
import { waitMet } from "./met.js";
import {
  parseWaitUntil,
  waitLookBack,
  waitUntilOf,
  waitUntilProblem,
} from "./until.js";

const ID = "3f1c9a52-0b7e-4a6d-9a43-5d2f8e1b7c90";
const ref = `template:${ID}`;

describe("template: in the until grammar", () => {
  it("a Wait and a question take it, in one spelling, as a state", () => {
    expect(waitUntilProblem({ moves: ref })).toBeNull();
    expect(AskResolvesWhenSchema.safeParse({ moves: ref }).success).toBe(true);
    expect(waitUntilOf({ moves: `template:${ID.toUpperCase()}` })).toEqual({
      ref,
      to: null,
      at: null,
    });
    expect(waitLookBack(parseWaitUntil({ moves: ref })!)).toBe("state");
  });

  it("a hold refuses it; a `to` does not apply; a non-uuid names nothing", () => {
    expect(untilProblem({ moves: ref })).toMatch(/not offered here/);
    expect(waitUntilProblem({ moves: ref, to: "x" })).toMatch(/does not apply/);
    expect(waitUntilProblem({ moves: "template:crm" })).toMatch(
      /template:<space id>/
    );
  });
});

describe("waitMet: template", () => {
  // A Wait born long after the space became current is met all the same.
  const wait = {
    userId: "u",
    untilRef: ref,
    untilTo: null,
    since: new Date(),
  };
  it("is met by the reading of now; an unread one is a caller error", () => {
    const now = new Date();
    expect(waitMet(wait, { now, templateCurrent: true })).toEqual({
      by: "template",
    });
    expect(waitMet(wait, { now, templateCurrent: false })).toBeNull();
    expect(() => waitMet(wait, { now })).toThrow(/templateCurrent/);
  });
});
