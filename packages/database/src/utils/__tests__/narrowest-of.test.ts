/**
 * What several roles allow together, for a person whose pod seat holds no
 * chosen role: a record in no space follows the roles chosen on their other
 * seats. Nothing in common is a value that allows nothing, never an empty list.
 */
import { describe, expect, it } from "vitest";
import { narrowestOf } from "../team-roles.js";

describe("the narrowest of several roles", () => {
  it("a role that names less wins over one that allows everything", () => {
    expect(narrowestOf([["entity.engagement.read"], ["*"]])).toEqual([
      "entity.engagement.read",
    ]);
    expect(narrowestOf([["*"], ["entity.engagement.read"]])).toEqual([
      "entity.engagement.read",
    ]);
    expect(narrowestOf([["*"]])).toEqual(["*"]);
  });

  it("roles naming the same subject keep only what both cover", () => {
    expect(
      narrowestOf([
        ["entity.engagement.read", "entity.deal.read"],
        ["entity.*.read"],
      ]).sort()
    ).toEqual(["entity.deal.read", "entity.engagement.read"]);
  });

  it("a role limits only along what it names: two subjects stay both limited", () => {
    expect(
      narrowestOf([["entity.engagement.read"], ["document.*.read"]]).sort()
    ).toEqual(["document.*.read", "entity.engagement.read"]);
  });

  it("nothing in common on a named subject allows nothing there, and is not an empty list", () => {
    expect(
      narrowestOf([["entity.engagement.read"], ["entity.deal.read"]])
    ).toEqual(["entity.*.none"]);
    expect(
      narrowestOf([["entity.engagement.read"], ["entity.deal.*"]])
    ).toEqual(["entity.*.none"]);
  });

  it("a role with an empty list limits nothing and takes no part", () => {
    expect(narrowestOf([[], ["entity.deal.read"]])).toEqual([
      "entity.deal.read",
    ]);
  });
});
