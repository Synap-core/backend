/**
 * A revision changes the steps of a plan, never whether a request is one: a
 * request with steps is applied step by step, any other as its row's own act.
 */
import { describe, expect, it } from "vitest";
import { revisesWhatThePodWrites } from "./request-content.js";

const STEP = { op: "create_entity", profileSlug: "note", title: "Call" };
const PLAN = { sourceId: "person", source: "capture", operations: [STEP] };
const MESSAGE = { sourceId: "person", body: "Hello" };

describe("the steps of a request", () => {
  it.each([
    ["a message gains some", MESSAGE, [STEP]],
    ["a message gains one nobody knows", MESSAGE, [{ op: "other" }]],
    ["a plan loses them", PLAN, []],
    ["a plan has something else instead", PLAN, "none"],
  ])("%s: not the author's to write", (_what, stored, operations) => {
    expect(revisesWhatThePodWrites(stored, { operations })).toBe("operations");
  });

  it("are reworded in a plan, and a message keeps its own words", () => {
    expect(
      revisesWhatThePodWrites(PLAN, {
        operations: [{ ...STEP, title: "Call back" }, STEP],
      })
    ).toBeNull();
    expect(revisesWhatThePodWrites(MESSAGE, { body: "Good day" })).toBeNull();
  });
});
