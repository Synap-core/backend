/**
 * Which new texts of a saved page follow the document (`carryPlaces`): a text
 * the record did not know follows only when it is a copy, not a coincidence.
 */
import { describe, expect, it } from "vitest";
import { linesKey, type PageText } from "@synap-core/markdown-core/made-page";
import { carryPlaces, hashWords, type PageFollows } from "./follows.js";

const line = (text: string) => ({ kind: "p" as const, runs: [{ text }] });
const text = (at: string, words: string): PageText => ({
  at,
  lines: [line(words)],
});
const para = (words: string): PageFollows["places"][string] => [
  {
    n: "n1",
    h: "h1",
    d: hashWords(linesKey([line(words)])),
    l: 1,
    s: "f",
    from: 0,
  },
];

const SHORT = "Conclusion";
const LONG = "The terrace is ready and the kitchen passes its inspection.";

describe("carryPlaces: a text the record did not know", () => {
  it("a short text typed on a new slide stays the person's own", () => {
    const old = { "s1/o1": para(SHORT) };
    // A new slide, a new object: somebody typed the same heading.
    const places = carryPlaces(old, [
      text("s1/o1", SHORT),
      text("s2/o9", SHORT),
    ]);
    expect(Object.keys(places)).toEqual(["s1/o1"]);
  });

  it("the same short text on a duplicated slide follows: every text of it is a copy, under the same objects", () => {
    const old = { "s1/o1": para(SHORT) };
    const places = carryPlaces(old, [
      text("s1/o1", SHORT),
      text("s2/o1", SHORT),
    ]);
    expect(Object.keys(places).sort()).toEqual(["s1/o1", "s2/o1"]);
    expect(places["s2/o1"]).toEqual(old["s1/o1"]);
  });

  it("a short text pasted next to a text of its own on a new slide does not follow", () => {
    const old = { "s1/o1": para(SHORT) };
    const places = carryPlaces(old, [
      text("s1/o1", SHORT),
      text("s2/o7", SHORT),
      text("s2/o8", "Something typed here."),
    ]);
    expect(Object.keys(places)).toEqual(["s1/o1"]);
  });

  it("a long paragraph pasted anywhere follows", () => {
    const old = { "s1/o1": para(LONG) };
    const places = carryPlaces(old, [
      text("s1/o1", LONG),
      text("s2/o5", LONG),
      text("s2/o6", "Something typed here."),
    ]);
    expect(Object.keys(places).sort()).toEqual(["s1/o1", "s2/o5"]);
  });

  it("a long paragraph in a page (no slides) follows as a block", () => {
    const old = { b1: para(LONG) };
    const places = carryPlaces(old, [text("b1", LONG), text("b2", LONG)]);
    expect(Object.keys(places).sort()).toEqual(["b1", "b2"]);
  });

  it("a short block of a page that repeats a followed one does not follow", () => {
    const old = { b1: para(SHORT) };
    const places = carryPlaces(old, [text("b1", SHORT), text("b2", SHORT)]);
    expect(Object.keys(places)).toEqual(["b1"]);
  });
});
