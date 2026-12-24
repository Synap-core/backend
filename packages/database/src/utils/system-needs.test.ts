import { describe, it, expect } from "vitest";
import { lostNeededStates, neededSystemStateKeys } from "./system-needs.js";

describe("states Synap's code needs", () => {
  it("a list that drops a needed state loses it; a relabel keeps the key", () => {
    expect(
      lostNeededStates(
        ["decision"],
        "decisionStatus",
        new Set(["proposed", "superseded", "rejected"])
      )
    ).toEqual(["accepted"]);
    expect(
      lostNeededStates(
        ["decision"],
        "decisionStatus",
        new Set(["proposed", "accepted", "superseded", "rejected", "mine"])
      )
    ).toEqual([]);
  });
  it("only the declared field of the declared kind counts", () => {
    expect(neededSystemStateKeys("decision", "otherField")).toEqual([]);
    expect(neededSystemStateKeys("note", "decisionStatus")).toEqual([]);
    expect(lostNeededStates(["note"], "status", new Set())).toEqual([]);
  });
});
