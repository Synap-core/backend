/**
 * A waiting text edit as the document's editor draws it (contract 54):
 * the hunks are the ONE hunk model's (`hunkReviewOf`), a single change is
 * decided whole, and every case the diff page keeps is null here.
 */
import { describe, expect, it } from "vitest";
import { documentChanges } from "../../_lib/object/content/document-changes-model";
import {
  editorDrawsChange,
  knownDecisions,
  proposedEditOf,
  stagedReport,
} from "./proposed-edit-model";
import { hunkReviewOf } from "./document-hunks-model";

const LIVE = "# Guide\n\nA one.\n\nB two.\n\nC three.";
const AFTER = "# Guide\n\nA uno.\n\nB two.\n\nC tres.";
const payload = (over: Record<string, unknown> = {}) => ({
  ops: [
    { op: "replace_text", old: "A one.", new: "A uno." },
    { op: "replace_text", old: "C three.", new: "C tres." },
  ],
  preview: [
    {
      sectionId: null,
      title: null,
      before: "A one.\n\nB two.\n\nC three.",
      after: "A uno.\n\nB two.\n\nC tres.",
    },
  ],
  baseRevision: 4,
  ...over,
});
const edit = (
  p: Record<string, unknown>,
  { status = "pending", revision = 4 as number | null, content = LIVE } = {}
) =>
  proposedEditOf({
    payload: p,
    status,
    live: { content, revision },
    regions: documentChanges(p)!,
  });

describe("proposedEditOf", () => {
  it("hands the stored body, the approved body and the hunks of the one model", () => {
    const p = payload();
    const e = edit(p)!;
    expect(e.before).toBe(LIVE);
    expect(e.after).toBe(AFTER);
    expect(e.hunks).toEqual([
      { id: "hunk-0", old: "A one.", new: "A uno." },
      { id: "hunk-1", old: "C three.", new: "C tres." },
    ]);
    // The same ids the bar's plan decides by (one model, no second split).
    const r = hunkReviewOf({
      payload: p,
      status: "pending",
      live: { content: LIVE, revision: 4 },
      regions: documentChanges(p)!,
    });
    expect(r.kind === "hunks" && r.hunks.map((h) => h.id)).toEqual(
      e.hunks!.map((h) => h.id)
    );
  });

  it("one change is drawn whole: no hunks, still the editor's", () => {
    const p = payload({
      ops: [{ op: "replace_text", old: "A one.", new: "A uno." }],
      preview: [
        {
          sectionId: null,
          title: null,
          before: "A one.",
          after: "A uno.",
        },
      ],
    });
    const e = edit(p)!;
    expect(e.hunks).toBeNull();
    expect(e.before).toBe(LIVE);
    expect(e.after).toBe("# Guide\n\nA uno.\n\nB two.\n\nC three.");
  });

  it("keeps the diff page (null) when not waiting, or not only text", () => {
    expect(edit(payload(), { status: "approved" })).toBeNull();
    expect(
      edit(payload({ ops: [{ op: "set_title", title: "X" }] }))
    ).toBeNull();
  });

  it("a document at another revision, the text still there: drawn whole (an approval undone, dogfood 27 Dec 2026)", () => {
    for (const revision of [5, null]) {
      const e = edit(payload(), { revision })!;
      // Never decided part by part: the pod merges from the older text.
      expect(e.hunks).toBeNull();
      expect(e.before).toBe(LIVE);
      expect(e.after).toBe(AFTER);
    }
  });

  it("a document at another revision whose text drifted keeps the diff page", () => {
    expect(
      edit(payload(), {
        revision: 5,
        content: "# Guide\n\nsomething else entirely.",
      })
    ).toBeNull();
  });

  it("keeps the diff page when a region does not place (the text drifted)", () => {
    expect(
      edit(payload(), { content: "# Guide\n\nsomething else entirely." })
    ).toBeNull();
  });
});

describe("editorDrawsChange (what the page asks before it opens a change)", () => {
  const live = {
    kind: "ready" as const,
    content: LIVE,
    type: "markdown",
    revision: 4,
  };
  const change = {
    targetType: "document",
    request: { data: payload() },
  };
  it("a text edit that places in the document it read", () => {
    expect(editorDrawsChange(change, live)).toBe(true);
    expect(editorDrawsChange(change, { ...live, revision: 9 })).toBe(true);
  });
  it("never another object, an HTML page, an unread document or a drifted text", () => {
    expect(editorDrawsChange({ ...change, targetType: "entity" }, live)).toBe(
      false
    );
    expect(editorDrawsChange(change, { ...live, type: "html" })).toBe(false);
    expect(editorDrawsChange(change, { kind: "loading" })).toBe(false);
    expect(editorDrawsChange(change, { ...live, content: "gone" })).toBe(false);
    expect(editorDrawsChange({ targetType: "document" }, live)).toBe(false);
    // Nothing changes: there is no mark to draw.
    const same = payload({
      preview: [
        { sectionId: null, title: null, before: "A one.", after: "A one." },
      ],
    });
    expect(
      editorDrawsChange({ ...change, request: { data: same } }, live)
    ).toBe(false);
  });
});

describe("what the frame reports", () => {
  const hunks = [{ id: "hunk-0" }, { id: "hunk-1" }];
  it("drops a hunk id the host did not send", () => {
    expect(
      knownDecisions({ "hunk-0": "accept", nope: "reject" }, hunks)
    ).toEqual({ "hunk-0": "accept" });
  });
  it("is the full map each time; any unplaced hunk sends the diff page", () => {
    expect(
      stagedReport({ decisions: { "hunk-1": "reject" }, unplaced: [] }, hunks)
    ).toEqual({ decisions: { "hunk-1": "reject" }, unplaced: false });
    expect(
      stagedReport({ decisions: {}, unplaced: ["hunk-0"] }, hunks)
    ).toEqual({ decisions: {}, unplaced: true });
  });
});
