/**
 * `update_entity` with `patch.body` (a re-import of a changed file): the
 * proposal was already approved, so the body is written straight through the
 * one content door (`writePatch`), as the approving person, compare-and-set on
 * the revision the change was planned on; what it changed comes back for
 * undo. A body edited since is refused, never overwritten. When the fields
 * then fail, the body is put back and the op fails whole.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type WriteArgs = {
  base: { revision?: number };
  baseContent: string;
  newContent: string;
  author: { kind: string; id: string };
};

const h = vi.hoisted(() => ({
  revision: 3,
  stored: "old body",
  writes: [] as WriteArgs[],
  undone: [] as Array<{ documentId: string }>,
  updateFails: false,
}));

vi.mock("../services/document-patch/apply-document-patch.js", () => ({
  loadPatchDocument: async (id: string) => ({
    id,
    storageKey: "k",
    contentRevision: h.revision,
    workspaceId: null,
  }),
  readPatchDocumentContent: async () => h.stored,
  diagnoseForDocument: async () => ({ ok: true }),
  writePatch: async (args: WriteArgs) => {
    h.writes.push(args);
    return { revision: h.revision + 1, version: 2, undoVersionId: "v" };
  },
}));
vi.mock("./document-edit-access.js", () => ({
  loadEditableDocument: async () => ({}),
}));
vi.mock("../services/document-patch/undo-document-edit.js", () => ({
  undoDocumentEdit: async (args: { edit: { documentId: string } }) => {
    h.undone.push({ documentId: args.edit.documentId });
    return { restored: 1, skipped: [] };
  },
}));
vi.mock("../routers/entities.js", () => ({
  entitiesRouter: {
    createCaller: () => ({
      update: async () => {
        if (h.updateFails) throw new Error("the field door said no");
        return { written: { title: "Long", properties: { a: 1 } } };
      },
    }),
  },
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
        limit: async () => [
          { documentId: DOC, properties: {}, workspaceId: null },
        ],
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
  h.revision = 3;
  h.stored = "old body";
  h.writes = [];
  h.undone = [];
  h.updateFails = false;
});

describe("update_entity with a body", () => {
  it("writes a new version of the same body document, pinned to the planned revision, and returns its undo record", async () => {
    const out = await caller().apply({
      op: "update_entity",
      ref: "t1",
      entityId: ENTITY,
      patch: { body: { content: "new body", baseRevision: 3 } },
    });
    expect(h.writes).toEqual([
      expect.objectContaining({
        base: { revision: 3 },
        baseContent: "old body",
        newContent: "new body",
        author: { kind: "user", id: "user-1" },
      }),
    ]);
    expect(out.documentEdit).toEqual({
      documentId: DOC,
      granularity: "body",
      changes: [
        { sectionId: null, title: null, before: "old body", after: "new body" },
      ],
    });
  });

  it("refuses, writing nothing, when the body was edited since the change was planned", async () => {
    h.revision = 4;
    await expect(
      caller().apply({
        op: "update_entity",
        ref: "t1",
        entityId: ENTITY,
        patch: { body: { content: "new body", baseRevision: 3 } },
      })
    ).rejects.toThrow(/edited since/);
    expect(h.writes).toEqual([]);
  });

  it("puts the body back and fails whole when the fields then fail", async () => {
    h.updateFails = true;
    await expect(
      caller().apply({
        op: "update_entity",
        ref: "t1",
        entityId: ENTITY,
        patch: {
          body: { content: "new body", baseRevision: 3 },
          properties: { sourcePath: "a.md" },
        },
      })
    ).rejects.toThrow(/field door said no/);
    expect(h.writes).toHaveLength(1);
    expect(h.undone).toEqual([{ documentId: DOC }]);
  });
});
