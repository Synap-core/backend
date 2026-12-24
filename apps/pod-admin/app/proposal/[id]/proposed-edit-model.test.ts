/**
 * A waiting text edit as the document's editor draws it (contract 54):
 * the hunks are the ONE hunk model's (`hunkReviewOf`), a single change is
 * decided whole, and every case the diff page keeps is null here.
 */
import { describe, expect, it } from "vitest";
import { documentChanges } from "../../_lib/object/content/document-changes-model";
import {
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

  it("keeps the diff page (null) when not waiting, not only text, or moved", () => {
    expect(edit(payload(), { status: "approved" })).toBeNull();
    expect(
      edit(payload({ ops: [{ op: "set_title", title: "X" }] }))
    ).toBeNull();
    expect(edit(payload(), { revision: 5 })).toBeNull();
    expect(edit(payload(), { revision: null })).toBeNull();
  });

  it("keeps the diff page when a region does not place (the text drifted)", () => {
    expect(
      edit(payload(), { content: "# Guide\n\nsomething else entirely." })
    ).toBeNull();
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
