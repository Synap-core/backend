import { describe, expect, it } from "vitest";
import { isToolOffered, nextOffered } from "./team-tools-model";

const ALL = ["google-mail", "slack", "notion"];

describe("tools offered to the team", () => {
  it("a pod that never chose offers every tool", () => {
    const state = { restricted: false, offered: [] };
    expect(ALL.every((id) => isToolOffered(state, id))).toBe(true);
  });

  it("a chosen list offers only its tools, and an empty one offers none", () => {
    expect(
      isToolOffered({ restricted: true, offered: ["slack"] }, "slack")
    ).toBe(true);
    expect(
      isToolOffered({ restricted: true, offered: ["slack"] }, "notion")
    ).toBe(false);
    expect(isToolOffered({ restricted: true, offered: [] }, "slack")).toBe(
      false
    );
  });

  it("the first switch off turns 'every tool' into the full list minus that tool", () => {
    expect(
      nextOffered({ restricted: false, offered: [] }, ALL, "slack", false)
    ).toEqual(["google-mail", "notion"]);
  });

  it("switching on adds once, switching off removes", () => {
    const state = { restricted: true, offered: ["slack"] };
    expect(nextOffered(state, ALL, "notion", true)).toEqual([
      "slack",
      "notion",
    ]);
    expect(nextOffered(state, ALL, "slack", true)).toEqual(["slack"]);
    expect(nextOffered(state, ALL, "slack", false)).toEqual([]);
  });
});
