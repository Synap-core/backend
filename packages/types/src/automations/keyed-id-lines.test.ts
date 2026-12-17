import { describe, expect, it } from "vitest";
import {
  idHasPrefix,
  isKeyedLineKey,
  parseKeyedIdLines,
  uuidPrefixRange,
} from "./keyed-id-lines.js";

describe("parseKeyedIdLines", () => {
  it("reads every id on every line of the key, full or a 6+ prefix", () => {
    const body = [
      "## Summary",
      "Fixes the thing. Findings: 11111111 (prose, not a line).",
      "Fixes-finding: 630ff4f7, `48DBF93B`; 8a0b5606-4b34-46e3-968c-791dea41e4a1",
      "- Fixes-finding: 887ed5 abc (too short, ignored)",
      "fixes-finding: 0b401ea3.",
      "**Fixes-finding:** c79d7be2",
      "> Fixes-finding: 630ff4f7",
    ].join("\n");
    expect(parseKeyedIdLines(body, "Fixes-finding")).toEqual([
      "630ff4f7",
      "48dbf93b",
      "8a0b5606-4b34-46e3-968c-791dea41e4a1",
      "887ed5",
      "0b401ea3",
      "c79d7be2",
    ]);
  });

  it("keeps keys apart: one grammar, any key", () => {
    const body = "Fixes-report: aaaaaa11\nFixes-finding: bbbbbb22\n";
    expect(parseKeyedIdLines(body, "Fixes-report")).toEqual(["aaaaaa11"]);
    expect(parseKeyedIdLines(body, "Fixes-finding")).toEqual(["bbbbbb22"]);
    expect(parseKeyedIdLines(body, "Fixes")).toEqual([]);
  });

  it("names nothing without the line, mid-line, or with an unreadable key", () => {
    expect(parseKeyedIdLines(null, "Fixes-finding")).toEqual([]);
    expect(parseKeyedIdLines("Fixes-finding: none yet", "Fixes-finding")).toEqual(
      []
    );
    expect(
      parseKeyedIdLines("See Fixes-finding: 630ff4f7 mid-line", "Fixes-finding")
    ).toEqual([]);
    // A key carrying regex syntax is refused, never compiled.
    expect(parseKeyedIdLines("a.*: 630ff4f7", "a.*")).toEqual([]);
    expect(isKeyedLineKey("Fixes-finding")).toBe(true);
    expect(isKeyedLineKey("(x)")).toBe(false);
  });
});

describe("uuidPrefixRange / idHasPrefix", () => {
  it("covers exactly the ids that start with the prefix", () => {
    expect(uuidPrefixRange("c79d7be2")).toEqual({
      low: "c79d7be2-0000-0000-0000-000000000000",
      high: "c79d7be2-ffff-ffff-ffff-ffffffffffff",
    });
    expect(uuidPrefixRange("c79d7be2-d47f")?.low).toBe(
      "c79d7be2-d47f-0000-0000-000000000000"
    );
    expect(uuidPrefixRange("not-hex!")).toBeNull();
    expect(
      idHasPrefix("c79d7be2-d47f-4eb0-9e2f-6f0673688cdd", "C79D7BE2D47F")
    ).toBe(true);
    expect(idHasPrefix("c79d7be2-d47f-4eb0", "c79d7be3")).toBe(false);
  });
});
