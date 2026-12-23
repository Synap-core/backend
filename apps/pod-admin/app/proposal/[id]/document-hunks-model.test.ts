/**
 * A document edit decided change by change: the hunks the inline view draws,
 * the exact edit each one makes, and what a set of decisions sends (the
 * semantics of synap-app's `planDocumentDecisions`: all accepted = approve,
 * all rejected = reject, a mix = revise to one replace_text per accepted
 * change then approve; here an undecided change sends nothing).
 */
import { describe, expect, it } from "vitest";
import {
  changeRunSpans,
  documentChanges,
  textChanges,
  type ChangeLine,
  type TextChange,
} from "../../_lib/object/content/document-changes-model";
import {
  applyReplaceOps,
  documentHunks,
  hunkCounts,
  hunkReviewOf,
  planHunkDecisions,
  keptOfHunks,
  revisedDocumentData,
  type DocumentHunk,
} from "./document-hunks-model";

const whole = (before: string, after: string): TextChange => ({
  before,
  after,
  lines: textChanges(before, after),
});

/** Every hunk applied, in order: the proposed document. */
const applyAll = (before: string, hunks: readonly DocumentHunk[]) =>
  applyReplaceOps(
    before,
    hunks.map((h) => ({ op: "replace_text" as const, old: h.old, new: h.new }))
  );

describe("changeRunSpans: each run of changed blocks is one change", () => {
  it("groups adjacent changes, splits on an unchanged block", () => {
    const lines: ChangeLine[] = [
      { op: "same", text: "a" },
      { op: "add", text: "b" },
      { op: "same", text: "c" },
      { op: "change", before: "d", after: "D" },
      { op: "del", text: "e" },
    ];
    expect(changeRunSpans(lines)).toEqual([
      { start: 1, end: 2 },
      { start: 3, end: 5 },
    ]);
    expect(changeRunSpans(lines.slice(0, 1))).toEqual([]);
  });
});

describe("documentHunks: an exact edit per change", () => {
  it("two edited paragraphs far apart are two changes, each found once", () => {
    const before = "# Guide\n\nA one.\n\nB two.\n\nC three.\n";
    const after = "# Guide\n\nA uno.\n\nB two.\n\nC tres.\n";
    const hunks = documentHunks(whole(before, after))!;
    expect(hunks.map((h) => [h.old, h.new])).toEqual([
      ["A one.", "A uno."],
      ["C three.", "C tres."],
    ]);
    expect(applyAll(before, hunks)).toEqual({ ok: true, content: after });
  });

  it("a paragraph removed takes its blank gap with it", () => {
    const before = "P1.\n\nP2.\n\nP3.";
    const after = "P1.\n\nP3.";
    const [hunk] = documentHunks(whole(before, after))!;
    expect(hunk).toMatchObject({ old: "\n\nP2.", new: "" });
    expect(applyAll(before, [hunk!])).toEqual({ ok: true, content: after });
  });

  it("a paragraph added is anchored on the one before it", () => {
    const before = "P1.\n\nP3.";
    const after = "P1.\n\nP2.\n\nP3.";
    const [hunk] = documentHunks(whole(before, after))!;
    expect(hunk).toMatchObject({ old: "P1.", new: "P1.\n\nP2." });
    expect(applyAll(before, [hunk!])).toEqual({ ok: true, content: after });
  });

  it("a paragraph added at the very start is anchored on the one after it", () => {
    const before = "P2.";
    const after = "P1.\n\nP2.";
    const [hunk] = documentHunks(whole(before, after))!;
    expect(hunk).toMatchObject({ old: "P2.", new: "P1.\n\nP2." });
  });

  it("text found twice grows over its unchanged neighbour until it is unique", () => {
    const before = "TODO\n\nIntro.\n\nTODO\n\nEnd.";
    const after = "TODO\n\nIntro.\n\nDONE\n\nEnd.";
    const [hunk] = documentHunks(whole(before, after))!;
    expect(hunk).toMatchObject({
      old: "Intro.\n\nTODO",
      new: "Intro.\n\nDONE",
    });
    expect(applyAll(before, [hunk!])).toEqual({ ok: true, content: after });
  });

  it("a drawing that is not of these two texts is never decided by change", () => {
    expect(
      documentHunks({
        before: "A.",
        after: "B.",
        lines: [{ op: "change", before: "X.", after: "B." }],
      })
    ).toBeNull();
  });
});

describe("planHunkDecisions: decisions → one door call", () => {
  const before = "# Guide\n\nA one.\n\nB two.\n\nC three.";
  const after = "# Guide\n\nA uno.\n\nB two.\n\nC tres.";
  const hunks = documentHunks(whole(before, after))!;
  const [a, c] = hunks as [DocumentHunk, DocumentHunk];

  it("a change still undecided sends nothing: the request stays proposed whole", () => {
    expect(planHunkDecisions(before, hunks, {})).toEqual({
      kind: "undecided",
      left: 2,
    });
    expect(planHunkDecisions(before, hunks, { [a.id]: "accept" })).toEqual({
      kind: "undecided",
      left: 1,
    });
  });

  it("every change the same way decides the request whole, as asked", () => {
    expect(
      planHunkDecisions(before, hunks, { [a.id]: "accept", [c.id]: "accept" })
    ).toEqual({ kind: "approve" });
    expect(
      planHunkDecisions(before, hunks, { [a.id]: "reject", [c.id]: "reject" })
    ).toEqual({ kind: "reject" });
  });

  it("a mix approves only the accepted changes, each an exact-once replace", () => {
    const plan = planHunkDecisions(before, hunks, {
      [a.id]: "accept",
      [c.id]: "reject",
    });
    expect(plan).toEqual({
      kind: "partial",
      ops: [{ op: "replace_text", old: "A one.", new: "A uno." }],
    });
    if (plan.kind !== "partial") throw new Error("partial");
    expect(applyReplaceOps(before, plan.ops)).toEqual({
      ok: true,
      content: "# Guide\n\nA uno.\n\nB two.\n\nC three.",
    });
  });

  it("counts what the reader decided", () => {
    expect(hunkCounts(hunks, { [c.id]: "reject" })).toEqual({
      total: 2,
      accepted: 0,
      rejected: 1,
      undecided: 1,
    });
  });

  it("an accepted edit no longer once in the document is decided whole", () => {
    // The text it replaces appears twice by the time it applies.
    const twice: DocumentHunk[] = [
      { id: "h0", run: { start: 0, end: 1 }, old: "x", new: "y" },
      { id: "h1", run: { start: 1, end: 2 }, old: "z", new: "w" },
    ];
    expect(
      planHunkDecisions("x x z", twice, { h0: "accept", h1: "reject" })
    ).toEqual({ kind: "unexpressible", hunkId: "h0" });
  });
});

describe("hunkReviewOf: decided change by change only when it is exact", () => {
  const live = "# Guide\n\nA one.\n\nB two.\n\nC three.";
  const preview = [
    {
      sectionId: null,
      title: null,
      before: "A one.\n\nB two.\n\nC three.",
      after: "A uno.\n\nB two.\n\nC tres.",
    },
  ];
  const payload = (over: Record<string, unknown> = {}) => ({
    ops: [
      { op: "replace_text", old: "A one.", new: "A uno." },
      { op: "replace_text", old: "C three.", new: "C tres." },
    ],
    preview,
    baseRevision: 4,
    ...over,
  });
  const review = (
    p: Record<string, unknown>,
    { status = "pending", revision = 4 as number | null, content = live } = {}
  ) =>
    hunkReviewOf({
      payload: p,
      status,
      live: { content, revision },
      regions: documentChanges(p)!,
    });

  it("one preview region outside sections still splits into its two changes", () => {
    const r = review(payload());
    expect(r.kind).toBe("hunks");
    if (r.kind !== "hunks") return;
    expect(r.hunks.map((h) => h.old)).toEqual(["A one.", "C three."]);
  });

  it("decided whole: not waiting, not only text, or the document moved since", () => {
    expect(review(payload(), { status: "approved" })).toEqual({
      kind: "whole",
      why: "not-pending",
    });
    expect(
      review(
        payload({ ops: [...payload().ops, { op: "set_title", title: "X" }] })
      )
    ).toEqual({ kind: "whole", why: "not-text" });
    expect(review(payload(), { revision: 5 })).toEqual({
      kind: "whole",
      why: "moved",
    });
    expect(review(payload({ baseRevision: undefined }))).toEqual({
      kind: "whole",
      why: "moved",
    });
    expect(review(payload(), { revision: null })).toEqual({
      kind: "whole",
      why: "moved",
    });
  });

  it("decided whole: a region not found as asked, or only one change", () => {
    expect(
      review(payload(), { content: "# Guide\n\nA one.\n\nB 2.\n\nC three." })
    ).toEqual({ kind: "whole", why: "unplaced" });
    const one = [
      { sectionId: null, title: null, before: "A one.", after: "A uno." },
    ];
    expect(review(payload({ preview: one }))).toEqual({
      kind: "whole",
      why: "one-change",
    });
  });
});

describe("revisedDocumentData: the request cut down to the accepted changes", () => {
  const ops = [{ op: "replace_text" as const, old: "A one.", new: "A uno." }];

  it("a nested payload is sent whole under `data`, its base kept", () => {
    const envelope = {
      changeType: "update",
      targetType: "document",
      data: { ops: [], preview: [], baseRevision: 4, rename: null },
    };
    expect(revisedDocumentData(envelope, ops, 3)).toEqual({
      data: {
        ops,
        preview: [
          { sectionId: null, title: null, before: "A one.", after: "A uno." },
        ],
        baseRevision: 4,
        rename: null,
      },
      hunkReview: { kept: 1, of: 3 },
    });
  });

  it("a flat payload sends only what changes", () => {
    expect(
      revisedDocumentData({ ops: [], preview: [], baseRevision: 4 }, ops, 3)
    ).toEqual({
      ops,
      preview: [
        { sectionId: null, title: null, before: "A one.", after: "A uno." },
      ],
      hunkReview: { kept: 1, of: 3 },
    });
  });

  it("keptOfHunks reads what the revision recorded; whole or absent is null", () => {
    const sent = revisedDocumentData({ data: { ops: [] } }, ops, 3);
    expect(keptOfHunks(sent)).toEqual({ kept: 1, of: 3 });
    expect(keptOfHunks({ ops: [] })).toBeNull();
    expect(keptOfHunks({ hunkReview: { kept: 3, of: 3 } })).toBeNull();
    expect(keptOfHunks(null)).toBeNull();
  });
});
