import { describe, expect, it } from "vitest";
import {
  changeRuns,
  fenceFrontMatter,
} from "@synap-core/types/proposals/readings";
import {
  carriesObjectText,
  cornerMarkWords,
  decidedLineOf,
  textPairOf,
} from "./document-layer-model";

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

describe("decidedLineOf: who decided, and whether Undo is offered", () => {
  const ME = "e418d146-e495-4b8a-8e8b-985f9f885431";
  const decidedBy = (name: string) => ({
    kind: "decided" as const,
    name,
    text: `Decided by ${name}`,
  });

  it("the reader's own approval reads 'you', with Undo while the pod can take it back", () => {
    const line = decidedLineOf({
      status: "approved",
      who: decidedBy("Grace Hopper"),
      viewerUserId: ME,
      deciderUserId: ME,
      revertable: true,
    });
    expect(line).toEqual({
      mark: "approved",
      words: "Approved by you",
      undo: true,
      rule: null,
    });
  });

  it("approved with items left out, it says how many were kept; a refusal never does", () => {
    const kept = { kept: 2, of: 3 };
    expect(
      decidedLineOf({
        status: "approved",
        who: decidedBy("Grace Hopper"),
        viewerUserId: ME,
        deciderUserId: ME,
        revertable: false,
        kept,
      })
    ).toEqual({
      mark: "approved",
      words: "Approved by you",
      undo: false,
      rule: null,
      kept: "Kept 2 of 3",
    });
    expect(
      decidedLineOf({
        status: "rejected",
        who: decidedBy("Grace Hopper"),
        revertable: false,
        kept,
      })?.kept
    ).toBeUndefined();
  });

  it("someone else's is named; a standing rule's says so", () => {
    expect(
      decidedLineOf({
        status: "approved",
        who: decidedBy("Ada"),
        viewerUserId: ME,
        deciderUserId: "0e0403a8-7fc4-43da-8d59-b9d2d13b4dd1",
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

  // Design c38564eb §4: a request a rule decided names the rule, with its doors.
  it("a request your rule decided names that rule", () => {
    const line = decidedLineOf({
      status: "auto_approved",
      who: { kind: "rule", name: null, text: "" },
      revertable: true,
      rule: { id: "rule-1", name: "Claude Code may update changes" },
    });
    expect(line?.words).toBe(
      "Approved by your rule “Claude Code may update changes”"
    );
    expect(line?.rule).toEqual({
      id: "rule-1",
      name: "Claude Code may update changes",
    });
    // A rule with no name of ours (the pod default) keeps the generic words.
    expect(
      decidedLineOf({
        status: "auto_approved",
        who: { kind: "rule", name: null, text: "" },
        revertable: true,
        rule: { id: "rule-2", name: null },
      })
    ).toMatchObject({ words: "Approved by a standing rule", rule: null });
    // A person's own approval is theirs, whatever rule exists.
    expect(
      decidedLineOf({
        status: "approved",
        who: decidedBy("Ada"),
        revertable: true,
        rule: { id: "rule-1", name: "Claude Code may update changes" },
      })?.rule
    ).toBeNull();
  });

  it("no Undo when the pod cannot take it back, or the viewer may not decide it", () => {
    const base = {
      status: "approved",
      who: decidedBy("Grace Hopper"),
      viewerUserId: ME,
      deciderUserId: ME,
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
        viewerUserId: ME,
        deciderUserId: ME,
        revertable: true,
      })
    ).toEqual({
      mark: "rejected",
      words: "Rejected by you",
      undo: false,
      rule: null,
    });
    for (const status of ["pending", "withdrawn", "expired", "reverted"]) {
      expect(decidedLineOf({ status, who: null, revertable: true })).toBeNull();
    }
  });
});

/* ── Slice 1b: a rule's or a skill's text, both sides on the row ──────────── */
const RULE_BEFORE = [
  "---",
  "paths:",
  '  - "**/*.tsx"',
  "---",
  "",
  "# UI start",
  "",
  "Use spatial-ui.",
  "",
  "Never HeroUI outside pod admin.",
  "",
  "Keep tokens.",
].join("\n");
const RULE_AFTER = RULE_BEFORE.replace(
  "Use spatial-ui.",
  "Use spatial-ui, or HTML to explore a design."
);

describe("textPairOf: one text with both sides, as the document layer reads it", () => {
  it("an update with both sides is the whole text with its changes in place", () => {
    const pair = textPairOf({
      op: "update",
      before: RULE_BEFORE,
      after: RULE_AFTER,
    });
    expect(pair && "change" in pair).toBe(true);
    const lines = pair && "change" in pair ? pair.change.lines : [];
    // The unchanged blocks stay in the text, in place.
    expect(lines.filter((l) => l.op === "same").length).toBeGreaterThan(2);
    expect(lines.some((l) => l.op !== "same")).toBe(true);
    expect(changeRuns(lines)).toBe(1);
  });

  it("a create, or an update the pod sent no before for, is the text whole", () => {
    expect(
      textPairOf({ op: "create", before: undefined, after: "# A" })
    ).toEqual({ whole: "# A" });
    expect(
      textPairOf({ op: "update", before: undefined, after: "# A" })
    ).toEqual({ whole: "# A" });
  });

  it("nothing to draw: a removal, an empty text, the same text", () => {
    expect(
      textPairOf({ op: "delete", before: "# A", after: undefined })
    ).toBeNull();
    expect(textPairOf({ op: "update", before: "# A", after: "  " })).toBeNull();
    expect(
      textPairOf({ op: "update", before: "# A", after: "# A" })
    ).toBeNull();
  });

  it("a rule's front matter is read as the code it is, never as Markdown", () => {
    const pair = textPairOf({
      op: "create",
      before: undefined,
      after: RULE_BEFORE,
    });
    const whole = pair && "whole" in pair ? pair.whole : "";
    expect(whole.startsWith('```yaml\npaths:\n  - "**/*.tsx"\n```\n')).toBe(
      true
    );
    expect(whole).toContain("# UI start");
    expect(whole).not.toMatch(/^---/m);
    // A text with no front matter is left as written.
    expect(fenceFrontMatter("# Title\n\n---\n\nBody")).toBe(
      "# Title\n\n---\n\nBody"
    );
  });
});

describe("carriesObjectText: the request carries the object's own text", () => {
  it("carries the text only when there is one to draw", () => {
    const body = (before: unknown, after: unknown) => [
      { path: "body", before, after },
    ];
    expect(
      carriesObjectText({
        kind: "skill",
        action: "update",
        changes: body(RULE_BEFORE, RULE_AFTER),
      })
    ).toBe(true);
    expect(
      carriesObjectText({
        kind: "skill",
        action: "update",
        changes: body(undefined, "# A"),
      })
    ).toBe(true);
    expect(
      carriesObjectText({
        kind: "skill",
        action: "update",
        changes: [{ path: "category", after: "rule" }],
      })
    ).toBe(false);
    expect(
      carriesObjectText({ kind: "skill", action: "update", changes: undefined })
    ).toBe(false);
  });
});
