import { describe, it, expect } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { planFolderViews } from "../folder-views.js";

const note = (ref: string, title: string): CompositeProposalOperation => ({
  op: "create_entity",
  ref,
  profileSlug: "note",
  title,
});
const refs = (
  sourceRef: string,
  targetRef: string
): CompositeProposalOperation => ({
  op: "create_relation",
  type: "references",
  sourceRef,
  targetRef,
});

describe("planFolderViews (founder, 15 Dec 2026: one list per top-level folder)", () => {
  const items = [
    { path: ["5. Projects", "Hashguard"] },
    { path: ["5. Projects"] },
    { path: ["3. 2nd Brain"] },
    { path: [] },
  ];
  const operations: CompositeProposalOperation[] = [
    note("src0", "Hashguard"),
    note("src1", "Projects content"),
    note("src2", "AI"),
    note("src3", "Tasks"),
    note("e0", "Find a backend developer"),
    refs("src0", "e0"),
    // A link to another note of the import is not a record drawn out of it.
    refs("src2", "src0"),
    {
      op: "create_entity",
      ref: "x0",
      profileSlug: "note",
      title: "Old note",
      existingEntityId: "11111111-1111-4111-8111-111111111111",
    },
    refs("src2", "x0"),
  ];

  it("lists a folder's notes and the records drawn out of them, nothing else", () => {
    const views = planFolderViews({
      items,
      refOfItem: (i) => `src${i}`,
      operations,
      workspaceId: "22222222-2222-4222-8222-222222222222",
    });
    expect(views).toEqual([
      {
        op: "create_view",
        ref: "folder-view-0",
        name: "5. Projects",
        viewType: "list",
        workspaceId: "22222222-2222-4222-8222-222222222222",
        entityRefs: ["src0", "e0", "src1"],
      },
    ]);
  });

  it("makes no list for a folder with one record, nor for files at the root", () => {
    const views = planFolderViews({
      items: [{ path: ["Solo"] }, { path: [] }, { path: [] }],
      refOfItem: (i) => `src${i}`,
      operations: [note("src0", "A"), note("src1", "B"), note("src2", "C")],
    });
    expect(views).toEqual([]);
  });
});
