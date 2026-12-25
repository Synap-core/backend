import { describe, it, expect } from "vitest";
import {
  setChangesOneOf,
  UNOPENABLE_RECORD,
  withoutHiddenRecords,
} from "./record-references.js";

const X = "0b8ce5a4-93ab-4c52-a153-ae06ece2c54e";
const hidden = { ids: new Set([X]), titles: ["Acme", "It"] };

describe("a request that points at a hidden record", () => {
  it("leaves that record unnamed, and nothing else", () => {
    const out = withoutHiddenRecords(
      {
        summary: "Notes on ACME, not on Acmeville",
        data: { title: "It is a note", parentId: X },
        duplicateCheck: { candidates: [{ id: X, title: "Old name" }] },
        materialized: { byOp: { made: { op: "create_entity", entityId: X } } },
        operations: [
          {
            op: "create_entity",
            ref: "a",
            title: "Call Acme",
            properties: { n: 1, about: "Acme" },
          },
          {
            op: "create_entity",
            ref: "made",
            title: "Once mine",
            properties: { n: 1 },
          },
          {
            op: "create_entity",
            ref: "b",
            existingEntityId: X,
            title: "Old name",
          },
          { op: "create_session", ref: "s", goal: "Reply", subjectEntityId: X },
          {
            op: "update_entity",
            ref: "u",
            entityId: X,
            patch: { title: "New" },
          },
        ],
      },
      hidden
    );
    expect(out).toEqual({
      summary: `Notes on ${UNOPENABLE_RECORD}, not on Acmeville`,
      // A title of two letters is no name to look for in other words.
      data: { title: "It is a note", parentId: X },
      duplicateCheck: { candidates: [{ id: X, title: UNOPENABLE_RECORD }] },
      materialized: { byOp: { made: { op: "create_entity", entityId: X } } },
      operations: [
        {
          op: "create_entity",
          ref: "a",
          // Shown as it will be made.
          title: "Call Acme",
          properties: { n: 1, about: "Acme" },
        },
        { op: "create_entity", ref: "made", title: UNOPENABLE_RECORD },
        {
          op: "create_entity",
          ref: "b",
          existingEntityId: X,
          title: UNOPENABLE_RECORD,
        },
        { op: "create_session", ref: "s", goal: "Reply", subjectEntityId: X },
        {
          op: "update_entity",
          ref: "u",
          entityId: X,
          title: UNOPENABLE_RECORD,
          patch: {},
        },
      ],
    });
  });

  it("keeps the title of a new thing that merely has the same one", () => {
    const set = {
      targetName: "Acme",
      summary: "Acme, linked to Acme",
      operations: [
        { op: "create_entity", ref: "n", title: "Acme" },
        { op: "create_entity", ref: "x", title: "Acme", existingEntityId: X },
      ],
    };
    const out = withoutHiddenRecords(set, hidden);
    expect(out.targetName).toBe("Acme");
    expect(out.operations.map((o) => o.title)).toEqual([
      "Acme",
      UNOPENABLE_RECORD,
    ]);
    expect(out.summary).not.toContain("Acme");
    // With no new thing of that title, the name can only be the record's.
    expect(
      withoutHiddenRecords(
        { targetName: "Acme", operations: [set.operations[1]] },
        hidden
      ).targetName
    ).toBe(UNOPENABLE_RECORD);
  });

  it("shows one new record as it will be made, and leaves the twin unnamed", () => {
    const out = withoutHiddenRecords(
      {
        targetName: "Call Acme",
        reasoning: "Acme asked",
        data: { title: "Call Acme", description: "About Acme", parentId: X },
        duplicateCheck: { candidates: [{ id: X, title: "Acme" }] },
      },
      hidden
    );
    expect(out).toEqual({
      targetName: "Call Acme",
      reasoning: `${UNOPENABLE_RECORD} asked`,
      data: { title: "Call Acme", description: "About Acme", parentId: X },
      duplicateCheck: { candidates: [{ id: X, title: UNOPENABLE_RECORD }] },
    });
  });

  it("tells pointing at it from changing it", () => {
    const set = (op: object) => ({ operations: [op] });
    for (const op of [
      { op: "create_entity", existingEntityId: X },
      { op: "create_relation", sourceRef: "a", targetRef: X },
      { op: "create_session", subjectEntityId: X },
    ])
      expect(setChangesOneOf(set(op), hidden.ids)).toBe(false);
    for (const op of [
      { op: "update_entity", entityId: X, patch: {} },
      { op: "create_document", entityId: X },
      { op: "create_entity", existingEntityId: X, facets: [{}] },
      { op: "create_entity", existingEntityId: X, externalLinks: [{}] },
    ])
      expect(setChangesOneOf(set(op), hidden.ids)).toBe(true);
  });
});
