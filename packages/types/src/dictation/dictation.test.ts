/**
 * The dictation engines' stored order and cloud switch, pure: what a stored
 * or sent order becomes, how a reorder keeps what the sender cannot see, and
 * how the order and the switch apply to the derived engines.
 */
import { describe, expect, it } from "vitest";

import {
  applyTranscriptionSettings,
  ENGINE_ORDER_MAX,
  isEngineId,
  mergeEngineOrder,
  moveEngine,
  normaliseEngineOrder,
  providerTranscribes,
  readTranscriptionSettings,
  type DictationEngine,
} from "./index.js";

const engine = (
  id: string,
  over: Partial<DictationEngine> = {}
): DictationEngine => ({
  id,
  kind: "provider",
  label: id,
  where: "cloud",
  privacy: { leavesPod: true, reachesThirdParty: true, allowedByPolicy: true },
  state: "ready",
  ...over,
});

describe("an engine id", () => {
  it("is a kind and a pointer", () => {
    expect(isEngineId("provider:groq")).toBe(true);
    expect(isEngineId("tool:media-transcribe")).toBe(true);
    expect(isEngineId("device:browser")).toBe(true);
  });

  it("refuses another kind, an empty pointer, spaces, or a non-string", () => {
    for (const bad of ["groq", "cloud:groq", "provider:", "tool:a b", 3, null])
      expect(isEngineId(bad)).toBe(false);
  });
});

describe("normaliseEngineOrder", () => {
  it("keeps engine ids once, first place kept", () => {
    expect(
      normaliseEngineOrder(["provider:groq", "tool:t", "provider:groq"])
    ).toEqual(["provider:groq", "tool:t"]);
  });

  it("drops what is not an id; a blob that is not a list is no order", () => {
    expect(normaliseEngineOrder(["provider:groq", 4, "nope", {}])).toEqual([
      "provider:groq",
    ]);
    expect(normaliseEngineOrder("provider:groq")).toEqual([]);
    expect(normaliseEngineOrder(undefined)).toEqual([]);
  });

  it("is capped", () => {
    const many = Array.from({ length: 80 }, (_, i) => `tool:t${i}`);
    expect(normaliseEngineOrder(many)).toHaveLength(ENGINE_ORDER_MAX);
  });
});

describe("readTranscriptionSettings", () => {
  it("nothing stored: no order, cloud allowed", () => {
    expect(readTranscriptionSettings(undefined)).toEqual({
      order: [],
      allowCloud: true,
    });
  });

  it("cloud is off only when stored false", () => {
    expect(readTranscriptionSettings({ allowCloud: false }).allowCloud).toBe(
      false
    );
    expect(readTranscriptionSettings({ allowCloud: "no" }).allowCloud).toBe(
      true
    );
  });
});

describe("mergeEngineOrder", () => {
  it("the sent order first, then the stored ids the sender did not name", () => {
    expect(
      mergeEngineOrder(
        ["provider:openai", "provider:groq"],
        ["provider:groq", "tool:on-another-computer", "provider:openai"]
      )
    ).toEqual(["provider:openai", "provider:groq", "tool:on-another-computer"]);
  });
});

describe("applyTranscriptionSettings", () => {
  const derived = [
    engine("provider:groq"),
    engine("provider:openai"),
    engine("tool:t", {
      kind: "tool",
      where: "computer",
      privacy: {
        leavesPod: true,
        reachesThirdParty: false,
        allowedByPolicy: true,
      },
    }),
  ];

  it("ordered engines first, the rest in their derived order; a gone id is skipped", () => {
    const out = applyTranscriptionSettings(derived, {
      order: ["provider:gone", "tool:t"],
      allowCloud: true,
    });
    expect(out.map((e) => e.id)).toEqual([
      "tool:t",
      "provider:groq",
      "provider:openai",
    ]);
  });

  it("cloud off: cloud engines stay listed, marked not allowed; a computer tool stays allowed", () => {
    const out = applyTranscriptionSettings(derived, {
      order: [],
      allowCloud: false,
    });
    expect(out.map((e) => [e.id, e.privacy.allowedByPolicy])).toEqual([
      ["provider:groq", false],
      ["provider:openai", false],
      ["tool:t", true],
    ]);
  });
});

describe("moveEngine", () => {
  const ids = ["a", "b", "c"].map((x) => `tool:${x}`);
  it("moves one place up or down", () => {
    expect(moveEngine(ids, 1, -1)).toEqual(["tool:b", "tool:a", "tool:c"]);
    expect(moveEngine(ids, 1, 1)).toEqual(["tool:a", "tool:c", "tool:b"]);
  });
  it("does nothing past either end", () => {
    expect(moveEngine(ids, 0, -1)).toEqual(ids);
    expect(moveEngine(ids, 2, 1)).toEqual(ids);
  });
});

describe("providerTranscribes", () => {
  it("a default id does; another only with a transcription model", () => {
    expect(providerTranscribes({ providerId: "groq" })).toBe(true);
    expect(providerTranscribes({ providerId: "openai" })).toBe(true);
    expect(providerTranscribes({ providerId: "anthropic" })).toBe(false);
    expect(
      providerTranscribes({ providerId: "x", transcriptionModel: "whisper" })
    ).toBe(true);
    expect(
      providerTranscribes({ providerId: "x", transcriptionModel: "  " })
    ).toBe(false);
  });
  it("an inherited key is not a default id", () => {
    expect(providerTranscribes({ providerId: "constructor" })).toBe(false);
  });
});
