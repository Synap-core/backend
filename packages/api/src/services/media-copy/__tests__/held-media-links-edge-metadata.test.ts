/**
 * A held file's link may carry its OWN edge metadata (`pdf.from_document`: the
 * release it was printed from), over the call's `{ origin, verb }`: kept by
 * the proposal's record schema (so an approval writes it too) and merged by
 * the one applier. A link without it sends the call's metadata unchanged.
 */
import { describe, it, expect, vi } from "vitest";
import {
  applyHeldMediaLinks,
  heldMediaLinksSchema,
} from "../held-media-links.js";

const FILE = "00000000-0000-4000-8000-000000000001";
const DOC = "00000000-0000-4000-8000-000000000002";
const OTHER = "00000000-0000-4000-8000-000000000003";

describe("held media links: per-link edge metadata", () => {
  it("the proposal record keeps a link's metadata (not stripped by the schema)", () => {
    const parsed = heldMediaLinksSchema.parse({
      workspaceId: null,
      entities: [
        {
          entityId: DOC,
          relation: "derived_from",
          metadata: { sourceVersionId: "v1", releaseNumber: "2" },
        },
      ],
      metadata: { origin: "capability" },
    });
    expect(parsed.entities![0]!.metadata).toEqual({
      sourceVersionId: "v1",
      releaseNumber: "2",
    });
  });

  it("the applier merges a link's metadata over the call's; another link is unchanged", async () => {
    const createRelation = vi.fn(async () => ({ id: "r" }));
    await applyHeldMediaLinks({
      fileEntityId: FILE,
      links: {
        entities: [
          {
            entityId: DOC,
            relation: "derived_from",
            metadata: { releaseNumber: "2" },
          },
          { entityId: OTHER, relation: "derived_from" },
        ],
      },
      workspaceId: null,
      metadata: { origin: "capability", verb: "pdf.from_document" },
      ownerOnly: false,
      createRelation,
      linkChannel: async () => undefined,
    });
    expect(createRelation).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        targetEntityId: DOC,
        metadata: {
          origin: "capability",
          verb: "pdf.from_document",
          releaseNumber: "2",
        },
      })
    );
    expect(createRelation).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        targetEntityId: OTHER,
        metadata: { origin: "capability", verb: "pdf.from_document" },
      })
    );
  });
});
