/**
 * `recordsNoLongerDrawn`: a re-run lists only the records an import made out
 * of the note (a `derived_from` edge to it, or an import's source on the
 * record). A record the note merely `references`, with no import's source,
 * may be a link a person made: it is never said to be "no longer drawn".
 */
import { describe, it, expect } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  recordsNoLongerDrawn,
  type DrawnBeforeEntity,
  type MatchedRecordEdges,
} from "../import-stable-identity.js";

const NOTE = "note-pod-id";

const record = (
  id: string,
  properties: Record<string, unknown> = {}
): DrawnBeforeEntity => ({
  id,
  kind: "knowledge",
  title: `Record ${id}`,
  properties,
});

describe("recordsNoLongerDrawn lists only what an import drew", () => {
  // The run read the note again (linked to its pod note) and drew nothing.
  const operations: CompositeProposalOperation[] = [
    {
      op: "create_entity",
      ref: "src0",
      title: "Physics",
      profileSlug: "note",
      existingEntityId: NOTE,
    } as CompositeProposalOperation,
  ];
  const pod: MatchedRecordEdges = {
    edges: [
      { type: "derived_from", sourceEntityId: "drawn", targetEntityId: NOTE },
      { type: "references", sourceEntityId: NOTE, targetEntityId: "stamped" },
      { type: "references", sourceEntityId: NOTE, targetEntityId: "by-hand" },
    ],
    drawnBefore: new Map([
      [
        NOTE,
        [
          record("drawn"),
          record("stamped", { importSourceDocumentId: "doc-1" }),
          record("by-hand"),
        ],
      ],
    ]),
  };

  it("keeps a derived_from record and an import-stamped one, never a bare reference", () => {
    const rows = recordsNoLongerDrawn(
      operations,
      pod,
      new Map([["src0", "Physics.md"]])
    );
    expect(rows.map((r) => r.entityId).sort()).toEqual(["drawn", "stamped"]);
    expect(rows.every((r) => r.path === "Physics.md")).toBe(true);
  });

  it("does not list a record the run links again", () => {
    const rows = recordsNoLongerDrawn(
      [
        ...operations,
        {
          op: "create_entity",
          ref: "c0_e0",
          title: "Record drawn",
          profileSlug: "knowledge",
          existingEntityId: "drawn",
        } as CompositeProposalOperation,
      ],
      pod,
      new Map([["src0", "Physics.md"]])
    );
    expect(rows.map((r) => r.entityId)).toEqual(["stamped"]);
  });
});
