import { describe, expect, it } from "vitest";
import { isMadeRecordKind } from "./made-record-kind.js";

describe("isMadeRecordKind", () => {
  it("a space's own kind is a record kind", () => {
    expect(isMadeRecordKind("soiree")).toBe(true);
  });
  it("an artifact word is not, the registry's or not", () => {
    expect(isMadeRecordKind("document")).toBe(false);
    expect(isMadeRecordKind("view")).toBe(false);
    // Not in OBJECT_KINDS: dropped by the door itself.
    expect(isMadeRecordKind("pull_request")).toBe(false);
  });
});
