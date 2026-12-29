/**
 * A run whose list was empty says so instead of "completed", but only when
 * nothing else happened in it.
 */
import { describe, expect, it } from "vitest";
import { foundNothingToDo } from "../automation-executor.js";

const list = (count: number) => ({ type: "query", output: { count } });
const loop = (itemCount: number) => ({ type: "loop", output: { itemCount } });
const looks = { type: "condition", output: { result: false } };
const tells = { type: "output", output: { status: "sent" } };

describe("foundNothingToDo", () => {
  it.each([
    ["an empty list and its loop", [list(0), loop(0)]],
    ["an empty list a condition stopped on", [list(0), looks]],
    ["a loop over nothing", [loop(0)]],
  ])("%s: nothing was done", (_, ran) => {
    expect(foundNothingToDo(ran)).toBe(true);
  });

  it.each([
    ["it worked through its list", [list(2), loop(2)]],
    ["it told somebody that the list is empty", [list(0), tells]],
    ["one loop had work", [list(0), loop(0), loop(1)]],
    ["a condition stopped it, with a full list", [list(2), looks]],
    ["it lists nothing at all", [looks]],
    ["no step ran", []],
    ["its answer says no number", [{ type: "query", output: null }]],
  ])("%s: not told as nothing", (_, ran) => {
    expect(foundNothingToDo(ran)).toBe(false);
  });
});
