/**
 * A module frame's dictation (frame contract 57, `frame-dictation.ts`): the
 * live op a cell declares, the three messages and what each side refuses, and
 * the command bar's names that re-export the same vocabulary.
 */
import { describe, expect, it } from "vitest";
import {
  COMMAND_BAR_DICTATE_ACTIONS,
  COMMAND_BAR_DICTATED_MAX,
  COMMAND_BAR_DICTATED_REASONS,
  COMMAND_BAR_DICTATED_STATES,
  COMMAND_BAR_DICTATION_STATES,
  CELL_BRIDGE_LIVE_OP_NAMES,
  FRAME_DICTATED_MAX,
  FRAME_DICTATED_REASONS,
  FRAME_DICTATED_STATES,
  FRAME_DICTATE_ACTIONS,
  FRAME_DICTATE_OP,
  FRAME_DICTATION_STATES,
  cellMayDictate,
  commandBarDictatedMessage,
  declaresFrameDictation,
  frameDictatedMessage,
  frameDictationMessage,
  parseCommandBarDictate,
  parseCommandBarDictated,
  parseDeclaredWrites,
  parseFrameDictate,
  parseFrameDictated,
  parseFrameDictation,
  parseFrameDictationAsk,
  FRAME_DICTATION_ASK_TYPE,
} from "./index.js";

describe("the dictate op", () => {
  it("is a live op a cell lists in its writes, stored only from a bundle from Synap", () => {
    expect(FRAME_DICTATE_OP).toBe("dictate");
    expect(CELL_BRIDGE_LIVE_OP_NAMES).toContain("dictate");
    expect(parseDeclaredWrites([{ op: "dictate" }]).ok).toBe(false);
    expect(parseDeclaredWrites([{ op: "dictate" }], { liveOps: true })).toEqual(
      { ok: true, value: [{ op: "dictate" }] }
    );
  });

  it("declaresFrameDictation reads only an exact { op: 'dictate' } entry", () => {
    expect(declaresFrameDictation([{ op: "dictate" }])).toBe(true);
    expect(
      declaresFrameDictation([{ op: "document.room" }, { op: "dictate" }])
    ).toBe(true);
    expect(declaresFrameDictation([{ op: "chat.send" }])).toBe(false);
    expect(declaresFrameDictation(["dictate"])).toBe(false);
    expect(declaresFrameDictation(null)).toBe(false);
    expect(declaresFrameDictation(undefined)).toBe(false);
    expect(declaresFrameDictation({ op: "dictate" })).toBe(false);
  });

  it("a host takes a cell's dictate only while its row is as a person installed it", () => {
    const writes = [{ op: "dictate" }];
    expect(cellMayDictate({ trustLevel: "installed", writes })).toBe(true);
    expect(cellMayDictate({ trustLevel: "draft", writes })).toBe(false);
    expect(cellMayDictate({ trustLevel: "installed", writes: [] })).toBe(false);
    expect(cellMayDictate(null)).toBe(false);
  });
});

describe("the dictation messages", () => {
  it("the host says whether it takes a dictate request; anything else is refused", () => {
    expect(frameDictationMessage("available")).toEqual({
      type: "synap:dictation",
      state: "available",
    });
    expect(parseFrameDictation(frameDictationMessage("unavailable"))).toEqual({
      type: "synap:dictation",
      state: "unavailable",
    });
    for (const bad of [
      null,
      "synap:dictation",
      [],
      { type: "synap:dictation" },
      { type: "synap:dictation", state: "maybe" },
      { type: "synap:command-bar", state: "available" },
    ])
      expect(parseFrameDictation(bad)).toBeNull();
  });

  it("the host parses a frame's ask for the state: the exact type, nothing carried over", () => {
    expect(FRAME_DICTATION_ASK_TYPE).toBe("synap:dictation:ask");
    expect(parseFrameDictationAsk({ type: "synap:dictation:ask" })).toEqual({
      type: "synap:dictation:ask",
    });
    expect(
      parseFrameDictationAsk({ type: "synap:dictation:ask", x: 1 })
    ).toEqual({ type: "synap:dictation:ask" });
    for (const bad of [
      null,
      [],
      "synap:dictation:ask",
      { type: "synap:dictation" },
      { type: "synap:dictate", action: "start" },
    ])
      expect(parseFrameDictationAsk(bad)).toBeNull();
  });

  it("the host parses a dictate request: a known action, nothing else", () => {
    for (const action of FRAME_DICTATE_ACTIONS)
      expect(parseFrameDictate({ type: "synap:dictate", action })).toEqual({
        type: "synap:dictate",
        action,
      });
    for (const bad of [
      null,
      [],
      { type: "synap:dictate" },
      { type: "synap:dictate", action: "pause" },
      { type: "synap:command-bar:dictate", action: "start" },
    ])
      expect(parseFrameDictate(bad)).toBeNull();
    // Extra keys are dropped, never forwarded.
    expect(
      parseFrameDictate({ type: "synap:dictate", action: "stop", x: 1 })
    ).toEqual({ type: "synap:dictate", action: "stop" });
  });

  it("the host's dictated carries text only with idle and a reason only with error", () => {
    expect(frameDictatedMessage("listening")).toEqual({
      type: "synap:dictated",
      state: "listening",
    });
    expect(frameDictatedMessage("idle", { text: "hello" })).toEqual({
      type: "synap:dictated",
      state: "idle",
      text: "hello",
    });
    expect(
      frameDictatedMessage("listening", { text: "hello" })
    ).not.toHaveProperty("text");
    expect(frameDictatedMessage("idle", { text: "" })).not.toHaveProperty(
      "text"
    );
    expect(frameDictatedMessage("error", { reason: "denied" })).toEqual({
      type: "synap:dictated",
      state: "error",
      reason: "denied",
    });
    expect(
      frameDictatedMessage("idle", { reason: "denied" })
    ).not.toHaveProperty("reason");
    const long = "a".repeat(FRAME_DICTATED_MAX + 50);
    expect(frameDictatedMessage("idle", { text: long }).text).toHaveLength(
      FRAME_DICTATED_MAX
    );
  });

  it("the frame refuses a dictated off the contract", () => {
    expect(
      parseFrameDictated({ type: "synap:dictated", state: "idle", text: "hi" })
    ).toEqual({ type: "synap:dictated", state: "idle", text: "hi" });
    expect(
      parseFrameDictated({
        type: "synap:dictated",
        state: "error",
        reason: "failed",
      })
    ).toEqual({ type: "synap:dictated", state: "error", reason: "failed" });
    for (const bad of [
      null,
      [],
      { type: "synap:dictated" },
      { type: "synap:dictated", state: "done" },
      { type: "synap:dictated", state: "listening", text: "x" },
      { type: "synap:dictated", state: "idle", text: "" },
      { type: "synap:dictated", state: "idle", text: 5 },
      {
        type: "synap:dictated",
        state: "idle",
        text: "a".repeat(FRAME_DICTATED_MAX + 1),
      },
      { type: "synap:dictated", state: "idle", reason: "failed" },
      { type: "synap:dictated", state: "error", reason: "nope" },
      { type: "synap:command-bar:dictated", state: "idle" },
    ])
      expect(parseFrameDictated(bad)).toBeNull();
  });
});

describe("one vocabulary for the command bar and any frame", () => {
  it("the command bar's names are the same lists, not copies", () => {
    expect(COMMAND_BAR_DICTATE_ACTIONS).toBe(FRAME_DICTATE_ACTIONS);
    expect(COMMAND_BAR_DICTATION_STATES).toBe(FRAME_DICTATION_STATES);
    expect(COMMAND_BAR_DICTATED_STATES).toBe(FRAME_DICTATED_STATES);
    expect(COMMAND_BAR_DICTATED_REASONS).toBe(FRAME_DICTATED_REASONS);
    expect(COMMAND_BAR_DICTATED_MAX).toBe(FRAME_DICTATED_MAX);
  });

  it("the two families differ only by their type and agree on every other field", () => {
    const { type: a, ...bar } = commandBarDictatedMessage("idle", {
      text: "words",
    });
    const { type: b, ...frame } = frameDictatedMessage("idle", {
      text: "words",
    });
    expect(a).toBe("synap:command-bar:dictated");
    expect(b).toBe("synap:dictated");
    expect(bar).toEqual(frame);
    // Neither family's parser takes the other's type.
    expect(
      parseCommandBarDictate({ type: "synap:dictate", action: "start" })
    ).toBeNull();
    expect(
      parseCommandBarDictated({ type: "synap:dictated", state: "idle" })
    ).toBeNull();
  });
});
