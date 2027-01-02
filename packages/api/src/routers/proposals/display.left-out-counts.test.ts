/**
 * An import files each passage it left out as an item that starts dropped.
 * The review graph keeps its node (restore, `$relN` addresses) but says so and
 * does not count it: the counts are what approving creates.
 */

import { describe, expect, it } from "vitest";
import {
  PROPOSAL_ITEM_FILED_OFF,
  type CompositeProposalData,
} from "@synap-core/types/proposals";
import { buildProposalGraph } from "./display.js";

const note = (ref: string) => ({
  op: "create_entity" as const,
  ref,
  profileSlug: "note",
  title: ref,
});
const drawnFrom = (sourceRef: string) => ({
  op: "create_relation" as const,
  type: "references",
  sourceRef,
  targetRef: "a",
});

describe("buildProposalGraph — an import's left-out passages", () => {
  it("counts neither a still-dropped passage nor its link; a restored one counts", () => {
    const data = {
      operations: [
        note("a"),
        note("b"),
        note("c"),
        note("left-dropped"),
        drawnFrom("left-dropped"),
        note("left-restored"),
        drawnFrom("left-restored"),
      ],
      dispositions: {
        "left-dropped": {
          status: "reject",
          reasonCode: PROPOSAL_ITEM_FILED_OFF,
        },
      },
      quality: {
        foldedRecords: [{ ref: "left-dropped" }, { ref: "left-restored" }],
      },
    } as unknown as CompositeProposalData;

    const graph = buildProposalGraph(data);

    expect(graph.entityCount).toBe(4);
    expect(graph.relationCount).toBe(1);
    expect(graph.entities).toHaveLength(5);
    expect(graph.entities.filter((e) => e.leftOut).map((e) => e.ref)).toEqual([
      "left-dropped",
    ]);
    // Addresses do not move: the dropped passage's link keeps its ordinal.
    expect(graph.relations.map((r) => r.itemRef)).toEqual(["$rel0", "$rel1"]);
  });
});
