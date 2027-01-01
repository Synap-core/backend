/**
 * What two roles both allow, for a person whose pod seat holds no chosen role:
 * a record in no space follows the narrowest of the roles on their other seats.
 */
import { describe, expect, it } from "vitest";
import { narrowestOf } from "../team-roles.js";

describe("the narrowest of two roles", () => {
  it("a role that names less wins over one that names everything", () => {
    expect(narrowestOf(["entity.engagement.read"], ["*"])).toEqual([
      "entity.engagement.read",
    ]);
    expect(narrowestOf(["*"], ["entity.engagement.read"])).toEqual([
      "entity.engagement.read",
    ]);
  });

  it("two roles keep only what both cover", () => {
    expect(
      narrowestOf(
        ["entity.engagement.read", "entity.deal.read"],
        ["entity.*.read"]
      ).sort()
    ).toEqual(["entity.deal.read", "entity.engagement.read"]);
    expect(
      narrowestOf(["entity.engagement.read"], ["entity.deal.read"])
    ).toBeNull();
  });

  it("nothing in common is null, never an empty list (which limits nothing)", () => {
    expect(narrowestOf(["entity.engagement.read"], ["entity.deal.*"])).toBe(
      null
    );
    expect(narrowestOf([], ["entity.deal.read"])).toBe(null);
  });
});
