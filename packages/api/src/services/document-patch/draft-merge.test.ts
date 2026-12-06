/**
 * The pure half of DRAFT MERGE (`draft-merge.ts`): which documents merge,
 * where a proposal's base is read from, how two drafts of the same text
 * combine line by line, and what a conflict says. The door half (the base
 * checkpoint at filing, the merge at approval, the floors after it) is driven
 * on PGlite in `apply-document-patch.pglite.test.ts`.
 */

import { describe, it, expect, vi } from "vitest";

// The pure functions read no database; the module's door imports stay inert.
vi.mock("@synap/database", () => ({
  db: {},
  and: () => undefined,
  eq: () => undefined,
  documentVersions: {},
  claimDocumentRevision: async () => undefined,
  DocumentRevisionConflictError: class extends Error {},
  INHERIT_LAST_AUTHOR: "inherit-last-author",
  readDocumentVersionContent: async () => "",
}));

import {
  DRAFT_BASE_FIELD,
  conflictLines,
  draftConflictError,
  mergeDraft,
  mergesDrafts,
  readDraftBase,
} from "./draft-merge.js";

const BASE = ["Intro.", "", "Two.", "", "Three.", "", "Four.", ""].join("\n");

describe("mergesDrafts — which documents merge", () => {
  it("a text document merges; an HTML page never does", () => {
    expect(mergesDrafts({ type: "markdown" })).toBe(true);
    expect(mergesDrafts({ type: "text" })).toBe(true);
    expect(mergesDrafts({ type: "html" })).toBe(false);
  });
});

describe("readDraftBase — the base a proposal recorded", () => {
  it("reads the checkpoint id, and nothing from a payload that has none", () => {
    expect(readDraftBase({ [DRAFT_BASE_FIELD]: "v-1" })).toBe("v-1");
    expect(readDraftBase({ baseRevision: 3 })).toBeUndefined();
    expect(readDraftBase({ [DRAFT_BASE_FIELD]: "" })).toBeUndefined();
    expect(readDraftBase({ [DRAFT_BASE_FIELD]: 7 })).toBeUndefined();
    expect(readDraftBase(null)).toBeUndefined();
  });
});

describe("mergeDraft — two edits of one text, line by line", () => {
  it("edits on different lines both land", () => {
    const ours = BASE.replace("Two.", "Two, by the agent.");
    const theirs = BASE.replace("Four.", "Four, by the person.");
    const m = mergeDraft(BASE, ours, theirs);
    expect(m).toEqual({
      kind: "merged",
      markdown: BASE.replace("Two.", "Two, by the agent.").replace(
        "Four.",
        "Four, by the person."
      ),
    });
  });

  it("a line the person removed stays removed while the agent's edit elsewhere lands", () => {
    const ours = BASE.replace("Four.", "Four, by the agent.");
    const theirs = BASE.replace("Two.\n\n", "");
    const m = mergeDraft(BASE, ours, theirs);
    expect(m.kind).toBe("merged");
    if (m.kind !== "merged") return;
    expect(m.markdown).not.toContain("Two.");
    expect(m.markdown).toContain("Four, by the agent.");
  });

  it("the same line changed differently on both sides is a conflict, with the three texts", () => {
    const ours = BASE.replace("Three.", "Three, by the agent.");
    const theirs = BASE.replace("Three.", "Three, by the person.");
    const m = mergeDraft(BASE, ours, theirs);
    expect(m.kind).toBe("conflict");
    if (m.kind !== "conflict") return;
    expect(m.conflicts).toEqual([
      {
        baseLine: 4,
        base: "Three.",
        ours: "Three, by the agent.",
        theirs: "Three, by the person.",
      },
    ]);
    expect(conflictLines(m.conflicts)).toEqual([5]);
  });

  it("a line the person removed that the agent rewrote is a conflict, never lost", () => {
    const ours = BASE.replace("Two.", "Two, rewritten.");
    const theirs = BASE.replace("Two.\n", "");
    const m = mergeDraft(BASE, ours, theirs);
    expect(m.kind).toBe("conflict");
  });

  it("the same change made on both sides is taken once", () => {
    const both = BASE.replace("Two.", "2.");
    expect(mergeDraft(BASE, both, both)).toEqual({
      kind: "merged",
      markdown: both,
    });
  });

  it("nothing written since: the draft as it was drafted", () => {
    const ours = BASE.replace("Two.", "2.");
    expect(mergeDraft(BASE, ours, BASE)).toEqual({
      kind: "merged",
      markdown: ours,
    });
  });
});

describe("draftConflictError — what a conflict says", () => {
  it("CONFLICT, the place named, and what to do next", () => {
    const err = draftConflictError([
      { baseLine: 4, base: "a", ours: "b", theirs: "c" },
    ]);
    expect(err.code).toBe("CONFLICT");
    expect(err.message).toMatch(/at line 5 of the version it was drafted on/);
    expect(err.message).toMatch(/Nothing was applied/);
  });

  it("several places are counted and listed, capped", () => {
    const err = draftConflictError(
      [0, 10, 20, 30, 40, 50, 60].map((baseLine) => ({
        baseLine,
        base: "",
        ours: "x",
        theirs: "y",
      }))
    );
    expect(err.message).toMatch(/at 7 places \(lines 1, 11, 21, 31, 41, …\)/);
  });
});
