import { describe, expect, it } from "vitest";
import { computeRevisedEnvelope } from "./proposals-service.js";
import { deletesItsTarget } from "./deletion-target.js";

const A = "0b000000-0000-4000-8000-00000000000a";
const B = "0b000000-0000-4000-8000-00000000000b";

describe("deletesItsTarget", () => {
  it.each([
    ["the payload names the target", "entity", { data: { id: A } }, true],
    ["the payload names no record", "entity", { data: {} }, true],
    ["no payload at all", "entity", null, true],
    ["the payload names another", "entity", { data: { id: B } }, false],
    ["the envelope names another", "skill", { id: B }, false],
    // A role's target is its record: both ids are the gate's own.
    [
      "a part filed under its parent",
      "facet",
      { data: { id: B, entityId: A } },
      true,
    ],
    [
      "a record cannot claim that",
      "entity",
      { data: { id: B, entityId: A } },
      false,
    ],
    [
      "nor can a document",
      "document",
      { data: { id: B, documentId: A } },
      false,
    ],
  ])("%s", (_name, targetType, data, same) => {
    expect(deletesItsTarget({ targetType, targetId: A, data })).toBe(same);
  });
});

describe.each(["delete", "purge"])("a filed %s cannot be revised", (type) => {
  const envelope = { targetType: "entity", targetId: A, data: { id: A } };
  it.each([
    ["id", { kind: "inner" as const, fields: { id: B } }],
    ["targetName", { kind: "envelope" as const, fields: { targetName: "x" } }],
    ["title", { kind: "inner" as const, fields: { title: "x" } }],
  ])("%s", (field, patch) => {
    expect(() =>
      computeRevisedEnvelope({ proposalType: type, envelope, patch })
    ).toThrow(new RegExp(`cannot change .${field}`));
  });

  it("nor its summary; its reasoning may be reworded", () => {
    expect(() =>
      computeRevisedEnvelope({ proposalType: type, envelope, summary: "x" })
    ).toThrow(/_summary/);
    expect(() =>
      computeRevisedEnvelope({ proposalType: type, envelope, reasoning: "x" })
    ).not.toThrow();
  });
});
