import { describe, expect, it } from "vitest";
import { personalityCells } from "./personality-grid-model";

describe("personalities × agents", () => {
  const holders = new Map([
    [
      "dev",
      [
        { agentUserId: "claude", isDefault: true },
        { agentUserId: "synap", isDefault: false },
      ],
    ],
    ["cto", []],
    ["sales", undefined],
  ]);

  it("is one row per personality, one cell per agent, in the columns' order", () => {
    expect(
      personalityCells(["dev", "cto"], ["synap", "claude"], holders)
    ).toEqual([
      { slug: "dev", cells: ["also", "default"] },
      { slug: "cto", cells: ["none", "none"] },
    ]);
  });

  it("leaves unread holders unknown, never none", () => {
    expect(personalityCells(["sales"], ["claude"], holders)).toEqual([
      { slug: "sales", cells: [null] },
    ]);
  });
});
