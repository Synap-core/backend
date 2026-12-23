import { describe, expect, it } from "vitest";
import { parseSkips, serializeSkips } from "./welcome-skips";

describe("welcome skips", () => {
  it("round-trips known steps only", () => {
    expect([
      ...parseSkips(serializeSkips(new Set(["apps", "access"]))),
    ]).toEqual(["apps", "access"]);
    expect([...parseSkips('["apps","bogus",3]')]).toEqual(["apps"]);
  });
  it("unreadable storage means nothing skipped", () => {
    for (const raw of [null, "", "{", '{"a":1}', "7"]) {
      expect(parseSkips(raw).size).toBe(0);
    }
  });
});
