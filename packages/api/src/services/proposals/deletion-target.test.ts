import { describe, expect, it } from "vitest";
import { computeRevisedEnvelope } from "./proposals-service.js";
import { deletesItsTarget } from "./deletion-target.js";

const A = "0b000000-0000-4000-8000-00000000000a";
const B = "0b000000-0000-4000-8000-00000000000b";

describe("deletesItsTarget", () => {
  it.each([
    ["all three agree", { targetId: A, data: { id: A } }, true],
    ["the payload names no record", { data: {} }, true],
    ["no payload at all", null, true],
    ["the payload names another", { targetId: A, data: { id: B } }, false],
    [
      "the envelope's target is another",
      { targetId: B, data: { id: A } },
      false,
    ],
    ["a flat envelope names another", { id: B }, false],
    // No delete door files a parent beside its own id.
    ["naming the target as a parent", { data: { id: B, entityId: A } }, false],
    ["or as a document", { data: { id: B, documentId: A } }, false],
  ])("%s", (_name, data, same) => {
    expect(deletesItsTarget({ targetId: A, data })).toBe(same);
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
