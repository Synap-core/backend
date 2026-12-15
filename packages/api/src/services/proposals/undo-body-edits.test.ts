/**
 * Undoing a re-import's body rewrite, through the REAL document-edit undo
 * (`undoDocumentEdit`, its content door and storage stubbed): the body goes
 * back while it still holds what the import wrote; one edited since is kept
 * and named; a failure is a named skip, never a throw (it runs after the
 * revert's own transaction has already committed).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  current: "",
  writes: [] as Array<{ newContent: string; base: { revision?: number } }>,
  writeFails: null as null | Error,
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [{ deletedAt: null }] }),
      }),
    }),
  },
}));
vi.mock("../../utils/document-edit-access.js", () => ({
  loadEditableDocument: async () => ({}),
}));
vi.mock("../document-patch/apply-document-patch.js", () => ({
  loadPatchDocument: async (id: string) => ({
    id,
    title: "Plan",
    storageKey: "k",
    contentRevision: 9,
    workspaceId: null,
  }),
  readPatchDocumentContent: async () => h.current,
  diagnoseForDocument: async () => ({ ok: true }),
  writePatch: async (args: {
    newContent: string;
    base: { revision?: number };
  }) => {
    if (h.writeFails) throw h.writeFails;
    h.writes.push({ newContent: args.newContent, base: args.base });
    return { revision: 10, version: 3, undoVersionId: null };
  },
}));

import { undoBodyEdits } from "./undo-body-edits.js";

const DOC = "22222222-2222-4222-8222-222222222222";
const edit = {
  documentId: DOC,
  granularity: "body" as const,
  changes: [
    {
      sectionId: null,
      title: null,
      before: "first draft",
      after: "second draft",
    },
  ],
};

beforeEach(() => {
  h.writes = [];
  h.writeFails = null;
});

describe("undoBodyEdits", () => {
  it("puts the previous body back while the body still holds the import's text", async () => {
    h.current = "second draft";
    expect(await undoBodyEdits([edit], "user-1")).toEqual([]);
    expect(h.writes).toEqual([
      { newContent: "first draft", base: { revision: 9 } },
    ]);
  });

  it("keeps a body the person edited since, and names it", async () => {
    h.current = "my own words";
    const skipped = await undoBodyEdits([edit], "user-1");
    expect(h.writes).toEqual([]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.target).toMatchObject({ documentId: DOC });
  });

  it("names a body it could not put back instead of throwing", async () => {
    h.current = "second draft";
    const { DocumentRevisionConflictError } = await import("@synap/database");
    h.writeFails = new (
      DocumentRevisionConflictError as unknown as new (
        ...args: unknown[]
      ) => Error
    )("moved");
    const skipped = await undoBodyEdits([edit], "user-1");
    expect(skipped).toEqual([
      expect.objectContaining({
        reason: "edited_since",
        target: expect.objectContaining({ documentId: DOC }),
      }),
    ]);
  });
});
