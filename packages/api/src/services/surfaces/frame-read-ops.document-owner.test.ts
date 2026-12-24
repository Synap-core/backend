/**
 * A frame's `documents.get` carries the document, never the host's header
 * facts: `owner` and `canShare` are dropped by the frame read op. A published
 * page keeps its reads in a public snapshot, where the owning entity's kind
 * and the publisher's share right would outlive the reader's floor.
 *
 * The router is a stand-in that answers both facts; what is pinned is the op's
 * own projection (deleting it fails this file).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../routers/documents.js", () => ({
  documentsRouter: {
    createCaller: () => ({
      get: async (input: { documentId: string; format: string }) => ({
        document: { id: input.documentId },
        content: "Body.",
        canEdit: false,
        editReason: "view_only",
        owner: { entityId: "e-1", profileSlug: "kind-a" },
        canShare: true,
        format: input.format,
      }),
    }),
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";

describe("frame read documents.get", () => {
  it("answers the document without its owner or share right", async () => {
    const answer = (await runFrameReadOp(
      { userId: "u-1", authenticated: true, workspaceId: null } as never,
      "documents.get",
      { documentId: "doc-1" },
      null
    )) as Record<string, unknown>;
    expect(answer).toMatchObject({
      document: { id: "doc-1" },
      content: "Body.",
      format: "raw",
    });
    expect(answer).not.toHaveProperty("owner");
    expect(answer).not.toHaveProperty("canShare");
    expect(JSON.stringify(answer)).not.toContain("e-1");
  });
});
