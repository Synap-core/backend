import { describe, expect, it } from "vitest";
import {
  placeDoubleSentence,
  proposalNeedsItsPage,
  proposalNeedsInput,
  readPlaceDoubles,
} from "../index.js";

const SAIL = {
  why: "doubles_space" as const,
  id: "s1",
  name: "Voile & océan",
};

describe("readPlaceDoubles", () => {
  it("reads the pod's answer beside the request, never the request's data", () => {
    expect(readPlaceDoubles({ placeDoubles: [SAIL] })).toEqual([SAIL]);
    expect(
      readPlaceDoubles({ data: { data: { name: "x", doubles: SAIL } } })
    ).toEqual([]);
  });

  it("nothing there, or not the pod's shape: none", () => {
    for (const row of [
      null,
      {},
      { placeDoubles: true },
      { placeDoubles: [null, { why: "other", id: "1", name: "n" }] },
    ])
      expect(readPlaceDoubles(row)).toEqual([]);
  });
});

it("the sentence names what is already there", () => {
  expect(placeDoubleSentence(SAIL)).toMatch(
    /^This doubles your space "Voile & océan"/
  );
});

it("only its page may approve it, and no Approve all sweeps it in", () => {
  const p = {
    proposalType: "project.create",
    targetType: "project",
    data: { data: { name: "Plongée & océan" } },
    placeDoubles: [SAIL],
  };
  expect(proposalNeedsItsPage(p)).toBe(true);
  expect(proposalNeedsInput(p)).toBe(true);
  // Whoever cannot see that space is told nothing.
  const plain = { ...p, placeDoubles: undefined };
  expect(proposalNeedsItsPage(plain)).toBe(false);
  expect(proposalNeedsInput(plain)).toBe(false);
});
