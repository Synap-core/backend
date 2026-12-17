/**
 * The room line of an act on a session's running agent (plan 50e1ee8e W2,
 * "child acts"): what a person reads in the room when they, or their
 * orchestrator, stop the run, take the session over or hand it to another
 * agent. Past mood, a name and never an id, English and French.
 */
import { describe, it, expect } from "vitest";
import { resolveChildActRoomLine } from "./index.js";

describe("resolveChildActRoomLine", () => {
  it("names who stopped the run, or took the session over", () => {
    expect(resolveChildActRoomLine("stop", "Ana")).toBe("Stopped by Ana");
    expect(resolveChildActRoomLine("takeover", "Ana")).toBe(
      "Taken over by Ana"
    );
  });

  it("a reassign names the agent the work was handed to, with the hand-off's own words", () => {
    expect(resolveChildActRoomLine("reassign", "Codex")).toBe(
      "Handed to Codex"
    );
  });

  it("speaks French", () => {
    expect(resolveChildActRoomLine("stop", "Ana", "fr")).toBe("Arrêté par Ana");
    expect(resolveChildActRoomLine("takeover", "Ana", "fr")).toBe(
      "Repris par Ana"
    );
    expect(resolveChildActRoomLine("reassign", "Codex", "fr")).toBe(
      "Confié à Codex"
    );
  });

  it("a missing name reads as someone, never blank", () => {
    expect(resolveChildActRoomLine("stop", null)).toBe("Stopped by someone");
    expect(resolveChildActRoomLine("takeover", "  ", "fr")).toBe(
      "Repris par quelqu’un"
    );
  });
});
