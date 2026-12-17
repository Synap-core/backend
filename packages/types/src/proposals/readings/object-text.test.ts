/**
 * An object whose one text IS the object (a rule's, a skill's): which field
 * holds it, how its front matter reads, the corner mark. Moved from pod admin
 * (`document-layer-model.test.ts`) on 4 Dec 2026; the diff itself stays with
 * each surface (pod admin's `textPairOf`).
 */
import { describe, expect, it } from "vitest";
import {
  changeRuns,
  changeRunSpans,
  fenceFrontMatter,
  objectTextPath,
  recordTextLayer,
  textIsObject,
} from "./object-text.js";

describe("objectTextPath / textIsObject: whose text is the object", () => {
  it("an instruction skill's body; never another kind's, never beside code", () => {
    const body = [{ path: "body" }, { path: "description" }];
    expect(objectTextPath("skill", body)).toBe("body");
    expect(objectTextPath("skill", undefined)).toBe("body");
    expect(objectTextPath("note", body)).toBeNull();
    expect(objectTextPath(null, body)).toBeNull();
    // A code skill is its code: the body stays a field beside it.
    expect(objectTextPath("skill", [...body, { path: "code" }])).toBeNull();
    expect(
      objectTextPath("skill", [...body, { path: "rendererSource" }])
    ).toBeNull();
    expect(textIsObject("skill")).toBe(true);
    expect(textIsObject("note")).toBe(false);
    expect(textIsObject(null)).toBe(false);
  });
});

describe("fenceFrontMatter: a rule's front matter reads as the code it is", () => {
  it("fences the YAML and keeps the rest; a text with none is left as written", () => {
    expect(
      fenceFrontMatter('---\npaths:\n  - "**/*.tsx"\n---\n\n# UI start')
    ).toBe('```yaml\npaths:\n  - "**/*.tsx"\n```\n\n# UI start');
    expect(fenceFrontMatter("# Title\n\n---\n\nBody")).toBe(
      "# Title\n\n---\n\nBody"
    );
  });
});

describe("changeRuns: each stretch of changed blocks is one change", () => {
  it("counts runs, not blocks", () => {
    expect(
      changeRuns([
        { op: "same" },
        { op: "del" },
        { op: "add" },
        { op: "same" },
        { op: "change" },
      ])
    ).toBe(2);
    expect(changeRuns([{ op: "same" }])).toBe(0);
  });

  it("gives each run's position, and the count is the spans' length", () => {
    const lines = [
      { op: "same" },
      { op: "del" },
      { op: "add" },
      { op: "same" },
      { op: "change" },
    ];
    expect(changeRunSpans(lines)).toEqual([
      { start: 1, end: 3 },
      { start: 4, end: 5 },
    ]);
    expect(changeRuns(lines)).toBe(changeRunSpans(lines).length);
    expect(changeRunSpans([{ op: "same" }])).toEqual([]);
  });
});

describe("recordTextLayer: the corner mark of a record carrying its text", () => {
  it("its changes, a new text, a new version; nothing without a text", () => {
    expect(
      recordTextLayer({
        op: "update",
        bodyChange: {
          lines: [{ op: "same" }, { op: "change" }, { op: "same" }],
        },
      })
    ).toEqual({ op: "update", changes: 1 });
    expect(recordTextLayer({ op: "create", body: "# A" })).toEqual({
      op: "create",
    });
    expect(recordTextLayer({ op: "update", body: "# A" })).toEqual({
      op: "replace",
    });
    expect(recordTextLayer({ op: "update" })).toBeNull();
  });
});
