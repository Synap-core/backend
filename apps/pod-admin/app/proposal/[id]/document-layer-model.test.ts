import { describe, expect, it } from "vitest";
import {
  cornerMarkWords,
  decidedLineOf,
  documentLayerTitle,
  frameStateOf,
  landedDocumentOf,
  undoNeedsConfirm,
} from "./document-layer-model";

describe("frameStateOf: the frame follows the request's state", () => {
  it("your call: proposed; applied: no outline; anything else: set aside", () => {
    expect(frameStateOf("pending", true)).toBe("proposed");
    expect(frameStateOf("approval_failed", true)).toBe("proposed");
    expect(frameStateOf("approved", false)).toBe("applied");
    expect(frameStateOf("auto_approved", false)).toBe("applied");
    expect(frameStateOf("rejected", false)).toBe("set-aside");
    expect(frameStateOf("expired", false)).toBe("set-aside");
  });
});

describe("cornerMarkWords: what the request does, in words", () => {
  it("names a create, a new version and the number of changes", () => {
    expect(cornerMarkWords({ op: "create" })).toBe("Proposed · New");
    expect(cornerMarkWords({ op: "replace" })).toBe("Proposed · New version");
    expect(cornerMarkWords({ op: "update", changes: 1 })).toBe(
      "Proposed · 1 change"
    );
    expect(cornerMarkWords({ op: "update", changes: 3 })).toBe(
      "Proposed · 3 changes"
    );
  });
});

describe("documentLayerTitle: once applied, the document's own name", () => {
  it("pending keeps what approving will do; applied names the document", () => {
    const requestTitle = 'Create "Q1 memo"';
    expect(
      documentLayerTitle({ status: "pending", requestTitle, name: "Q1 memo" })
    ).toBe(requestTitle);
    expect(
      documentLayerTitle({ status: "approved", requestTitle, name: "Q1 memo" })
    ).toBe("Q1 memo");
    expect(
      documentLayerTitle({ status: "rejected", requestTitle, name: "Q1 memo" })
    ).toBe(requestTitle);
    // No name: the request's title stays, never an empty heading.
    expect(
      documentLayerTitle({ status: "approved", requestTitle, name: "  " })
    ).toBe(requestTitle);
  });
});

describe("decidedLineOf: who decided, and whether Undo is offered", () => {
  const decidedBy = (name: string) => ({
    kind: "decided" as const,
    name,
    text: `Decided by ${name}`,
  });

  it("the reader's own approval reads 'you', with Undo while the pod can take it back", () => {
    const line = decidedLineOf({
      status: "approved",
      who: decidedBy("Grace Hopper"),
      identity: "Grace Hopper",
      revertable: true,
    });
    expect(line).toEqual({
      mark: "approved",
      words: "Approved by you",
      undo: true,
    });
  });

  it("someone else's is named; a standing rule's says so", () => {
    expect(
      decidedLineOf({
        status: "approved",
        who: decidedBy("Ada"),
        identity: "Grace Hopper",
        revertable: true,
      })?.words
    ).toBe("Approved by Ada");
    expect(
      decidedLineOf({
        status: "auto_approved",
        who: { kind: "rule", name: null, text: "" },
        revertable: true,
      })?.words
    ).toBe("Approved by a standing rule");
  });

  it("no Undo when the pod cannot take it back, or the viewer may not decide it", () => {
    const base = {
      status: "approved",
      who: decidedBy("Grace Hopper"),
      identity: "Grace Hopper",
    };
    expect(decidedLineOf({ ...base, revertable: false })?.undo).toBe(false);
    expect(decidedLineOf({ ...base, revertable: null })?.undo).toBe(false);
    expect(
      decidedLineOf({ ...base, revertable: true, viewerCanReview: false })?.undo
    ).toBe(false);
  });

  it("a rejection has its line and never an Undo; other endings keep their own", () => {
    expect(
      decidedLineOf({
        status: "rejected",
        who: decidedBy("Grace Hopper"),
        identity: "Grace Hopper",
        revertable: true,
      })
    ).toEqual({ mark: "rejected", words: "Rejected by you", undo: false });
    for (const status of ["pending", "withdrawn", "expired", "reverted"]) {
      expect(decidedLineOf({ status, who: null, revertable: true })).toBeNull();
    }
  });
});

describe("undoNeedsConfirm: past the receipt's window, Undo asks once", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  it("inside the window it runs; past it, or with no time, it asks", () => {
    expect(undoNeedsConfirm(new Date(now - 2_000), now, 8_000)).toBe(false);
    expect(undoNeedsConfirm(new Date(now - 60_000), now, 8_000)).toBe(true);
    expect(undoNeedsConfirm(null, now, 8_000)).toBe(true);
  });
});

describe("landedDocumentOf: what an applied request made or changed", () => {
  it("the landed document, else the target document; nothing before it applied", () => {
    expect(
      landedDocumentOf({
        status: "approved",
        landed: [{ id: "d1", kind: "document" }],
        targetType: "surface",
        targetId: "s1",
      })
    ).toBe("d1");
    expect(
      landedDocumentOf({
        status: "approved",
        landed: [],
        targetType: "document",
        targetId: "d2",
      })
    ).toBe("d2");
    expect(
      landedDocumentOf({
        status: "pending",
        landed: [],
        targetType: "document",
        targetId: "d2",
      })
    ).toBeNull();
  });
});
