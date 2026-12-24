import { describe, expect, it } from "vitest";
import {
  textChanges,
  type DocumentChange,
} from "../../_lib/object/content/document-changes-model";
import { liveDocument, placeRegions, wholeHasChanges } from "./place-regions";

const region = (
  key: string,
  before: string,
  after: string,
  title: string | null = null
): DocumentChange => ({
  key,
  title,
  before,
  after,
  lines: textChanges(before, after),
});

const DOC = [
  "# Guide",
  "Intro paragraph.",
  "Invite your team by email.",
  "::: section{#billing}\n## Billing\nPay monthly.\n:::",
  "Last words.",
].join("\n\n");

describe("placeRegions: a request's regions inside the whole live document", () => {
  it("found: the region is swapped in place, everything else kept", () => {
    const placed = placeRegions({
      live: DOC,
      regions: [
        region("r0", "Invite your team by email.", "Invite your team by link."),
      ],
      anchor: "before",
    });
    expect(placed.placed).toBe(1);
    expect(placed.drifted).toEqual([]);
    expect(placed.apart).toEqual([]);
    expect(placed.whole.before).toBe(DOC);
    expect(placed.whole.after).toBe(
      DOC.replace("Invite your team by email.", "Invite your team by link.")
    );
    expect(wholeHasChanges(placed)).toBe(true);
    // The unchanged blocks stay in the reading, in order.
    const same = placed.whole.lines.filter((l) => l.op === "same");
    expect(same.map((l) => (l.op === "same" ? l.text : ""))).toContain(
      "Last words."
    );
  });

  it("drifted: a region whose text is no longer in the document is never placed or dropped", () => {
    const asked = region("r0", "Invite your team by phone.", "Invite by link.");
    const placed = placeRegions({
      live: DOC,
      regions: [asked],
      anchor: "before",
    });
    expect(placed.placed).toBe(0);
    expect(placed.drifted).toEqual([asked]);
    expect(placed.whole.after).toBe(DOC);
    expect(wholeHasChanges(placed)).toBe(false);
  });

  it("a removed section: found by its text, gone from the after", () => {
    const section = "::: section{#billing}\n## Billing\nPay monthly.\n:::";
    const placed = placeRegions({
      live: DOC,
      regions: [region("billing", section, "", "Billing")],
      anchor: "before",
    });
    expect(placed.placed).toBe(1);
    expect(placed.whole.after).not.toContain("Pay monthly.");
    expect(placed.whole.after).toContain("Last words.");
  });

  it("an added section (nothing before) lands at the end, where the pod appends it", () => {
    const placed = placeRegions({
      live: DOC,
      regions: [region("new", "", "## Calendar\nConnect it.", "Calendar")],
      anchor: "before",
    });
    expect(placed.placed).toBe(1);
    expect(placed.whole.after.startsWith(DOC)).toBe(true);
    expect(placed.whole.after.trimEnd().endsWith("Connect it.")).toBe(true);
  });

  it("apart: every line still there but not as one run is drawn on its own, with no drift claim", () => {
    const split = region("r0", "Intro paragraph.\nLast words.", "Changed.");
    const placed = placeRegions({
      live: DOC,
      regions: [split],
      anchor: "before",
    });
    expect(placed.apart).toEqual([split]);
    expect(placed.drifted).toEqual([]);
  });

  it("overlapping regions: the second is drawn apart, never applied twice", () => {
    const first = region("a", "Intro paragraph.", "Intro.");
    const second = region("b", "Intro paragraph.", "Another intro.");
    const placed = placeRegions({
      live: DOC,
      regions: [first, second],
      anchor: "before",
    });
    expect(placed.placed).toBe(1);
    expect(placed.apart).toEqual([second]);
  });

  it("applied: the live body is the after; what landed is found by its after", () => {
    const landed = DOC.replace("by email", "by link");
    const placed = placeRegions({
      live: landed,
      regions: [
        region("r0", "Invite your team by email.", "Invite your team by link."),
      ],
      anchor: "after",
    });
    expect(placed.placed).toBe(1);
    expect(placed.whole.after).toBe(landed);
    expect(placed.whole.before).toBe(DOC);
  });
});

describe("liveDocument: a refusal and a failure are different facts", () => {
  it("NOT_FOUND / FORBIDDEN: hidden (you can't open it)", () => {
    for (const code of ["NOT_FOUND", "FORBIDDEN"]) {
      expect(
        liveDocument({
          isLoading: false,
          error: { data: { code } },
          data: undefined,
        })
      ).toEqual({ kind: "hidden" });
    }
  });

  it("any other error, or no answer: a failed read, never empty", () => {
    expect(
      liveDocument({ isLoading: false, error: new Error("x"), data: undefined })
    ).toEqual({ kind: "error" });
    expect(
      liveDocument({ isLoading: false, error: null, data: undefined })
    ).toEqual({ kind: "error" });
  });

  it("loading, then the body and its type", () => {
    expect(
      liveDocument({ isLoading: true, error: null, data: undefined })
    ).toEqual({ kind: "loading" });
    expect(
      liveDocument({
        isLoading: false,
        error: null,
        data: { document: { type: "markdown" }, content: "# Hi" },
      })
    ).toEqual({
      kind: "ready",
      content: "# Hi",
      type: "markdown",
      revision: null,
    });
    // Its content revision: what an edit's `baseRevision` is compared with.
    expect(
      liveDocument({
        isLoading: false,
        error: null,
        data: {
          document: { type: "markdown", contentRevision: 7 },
          content: "# Hi",
        },
      })
    ).toMatchObject({ kind: "ready", revision: 7 });
  });
});
