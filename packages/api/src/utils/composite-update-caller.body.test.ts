/**
 * `update_entity` with `patch.body` (a re-import of a changed file): the body
 * is written as a new version of the entity's OWN body document through the
 * document door, compare-and-set on the planned revision, before any field
 * moves; what it changed comes back for undo. A door that answers
 * "proposed" did not write: the op fails, named.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  status: "applied" as "applied" | "proposed",
  texts: [] as string[],
  apply: vi.fn(
    async (_input: {
      userId: string;
      documentId: string;
      baseRevision?: number;
      ops: Array<{ op: string; content?: string }>;
    }) => ({ status: "applied" as const })
  ),
}));

vi.mock("../services/document-patch/apply-document-patch.js", () => ({
  applyDocumentPatch: async (input: {
    userId: string;
    documentId: string;
    baseRevision?: number;
    ops: Array<{ op: string; content?: string }>;
  }) => {
    await h.apply(input);
    return h.status === "applied"
      ? { status: "applied" }
      : { status: "proposed", proposalId: "p" };
  },
  loadPatchDocument: async (id: string) => ({
    id,
    storageKey: "k",
    contentRevision: 3,
  }),
  readPatchDocumentContent: async () => h.texts.shift() ?? "",
}));

import { buildCompositeUpdateCaller } from "./composite-update-caller.js";

const ENTITY = "11111111-1111-4111-8111-111111111111";
const DOC = "22222222-2222-4222-8222-222222222222";

const database = {
  query: {
    entities: {
      findFirst: async () => ({
        title: "Long",
        preview: null,
        properties: {},
        documentId: DOC,
        homeWorkspaceId: null,
      }),
    },
  },
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => [{ documentId: DOC, properties: {} }],
      }),
    }),
  }),
};

const caller = () =>
  buildCompositeUpdateCaller({
    database: database as never,
    userId: "user-1",
    workspaceId: null,
    auditSource: "test",
  } as never);

beforeEach(() => {
  h.status = "applied";
  h.texts = ["old body", "new body"];
  h.apply.mockClear();
});

describe("update_entity with a body", () => {
  it("writes the body through the document door, pinned to the planned revision, and returns its undo record", async () => {
    const out = await caller().apply({
      op: "update_entity",
      ref: "t1",
      entityId: ENTITY,
      patch: { body: { content: "new body", baseRevision: 3 } },
    });
    expect(h.apply.mock.calls).toEqual([
      [
        {
          userId: "user-1",
          documentId: DOC,
          baseRevision: 3,
          ops: [{ op: "replace_all", content: "new body" }],
          reasoning: "The file it was imported from changed",
        },
      ],
    ]);
    expect(out.documentEdit).toEqual({
      documentId: DOC,
      granularity: "body",
      changes: [
        { sectionId: null, title: null, before: "old body", after: "new body" },
      ],
    });
  });

  it("fails, named, when the door files a proposal instead of writing", async () => {
    h.status = "proposed";
    await expect(
      caller().apply({
        op: "update_entity",
        ref: "t1",
        entityId: ENTITY,
        patch: { body: { content: "new body", baseRevision: 3 } },
      })
    ).rejects.toThrow(/routed to a proposal/);
  });
});
