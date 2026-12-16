import { describe, expect, it } from "vitest";
import { isMadeRecordKind } from "./made-record-kind.js";

describe("isMadeRecordKind", () => {
  it("a space's own kind is a record kind", () => {
    expect(isMadeRecordKind("soiree")).toBe(true);
  });
  it("a registry artifact word is not", () => {
    expect(isMadeRecordKind("document")).toBe(false);
    expect(isMadeRecordKind("view")).toBe(false);
  });
});
