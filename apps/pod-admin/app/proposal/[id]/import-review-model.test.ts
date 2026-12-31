import { describe, expect, it } from "vitest";
import {
  cleanLeftOutReason,
  importAdditions,
  importApproveCount,
  importChangesOf,
  readImportLeftOut,
  readImportQuality,
} from "./import-review-model";

const structure = {
  projects: [{ ref: "p1" }],
  views: [{ ref: "v1", projectRef: "p1" }],
} as never;

describe("import review model", () => {
  it("the approve count follows what is left out, views go with their project", () => {
    const refs = ["p1", "v1", "e1", "e2"];
    expect(importApproveCount({ refs, dispositions: {}, structure })).toEqual({
      ticked: 4,
      total: 4,
    });
    expect(
      importApproveCount({
        refs,
        dispositions: { e1: { status: "reject" } },
        structure,
      })
    ).toEqual({ ticked: 3, total: 4 });
    expect(
      importApproveCount({
        refs,
        dispositions: { p1: { status: "reject" } },
        structure,
      })
    ).toEqual({ ticked: 2, total: 4 });
    expect(
      importApproveCount({
        refs: ["e1", "e2"],
        dispositions: { e1: { status: "reject" } },
        structure: null,
      })
    ).toEqual({ ticked: 1, total: 2 });
  });

  it("the quality line is read as filed, blockers first, info left out", () => {
    const q = readImportQuality({
      quality: {
        score: 82,
        summary: "Quality 82/100 — 2 warning(s)",
        findings: [
          { id: "a", severity: "warn", message: "26 hollow records" },
          { id: "b", severity: "info", message: "fyi" },
          { id: "c", severity: "blocker", message: "no hierarchy" },
        ],
      },
    });
    expect(q?.summary).toBe("Quality 82/100 — 2 warning(s)");
    expect(q?.findings.map((f) => f.id)).toEqual(["c", "a"]);
    expect(readImportQuality({})).toBeNull();
    expect(readImportQuality({ quality: { score: "x" } })).toBeNull();
  });

  it("left-out passages are read with their text, malformed ones skipped", () => {
    const data = {
      quality: {
        score: 90,
        summary: "Quality 90/100",
        findings: [],
        foldedRecords: [
          {
            title: "Lanterns are lit at dusk.",
            file: "Fair.md",
            reason: "left out: a greeting",
            unit: 2,
            text: "Lanterns are lit at dusk. See you there!",
          },
          { title: "no file", reason: "left out: x", unit: 3 },
          "junk",
          // A record folded into its note is not a passage left out.
          { title: "Fair", file: "Fair.md", reason: "it only copied" },
        ],
      },
    };
    expect(readImportLeftOut(data)).toEqual({
      count: 1,
      items: [
        {
          ref: null,
          title: "Lanterns are lit at dusk.",
          file: "Fair.md",
          reason: "a greeting",
          text: "Lanterns are lit at dusk. See you there!",
        },
      ],
    });
    expect(readImportLeftOut({})).toBeNull();
    expect(
      readImportLeftOut({ quality: { foldedRecords: [null] } })
    ).toBeNull();
  });

  it("a left-out reason loses markdown marks and unit numbers", () => {
    expect(cleanLeftOutReason("left out: beyond unit 1 context")).toBe("");
    expect(
      cleanLeftOutReason("left out: only a heading, already in units 2, 3")
    ).toBe("only a heading");
    expect(
      cleanLeftOutReason('left out: the title "Bike rides\n=====" alone')
    ).toBe('the title "Bike rides " alone');
    expect(cleanLeftOutReason("## A list\n---\nof  errands")).toBe(
      "A list of errands"
    );
    expect(
      cleanLeftOutReason("the import's checks left it out (no-own-content)")
    ).toBe("the import's checks left it out");
  });

  it("a passage opens only when it says more than its title", () => {
    const row = (title: string, text: string) =>
      readImportLeftOut({
        quality: {
          foldedRecords: [{ title, text, file: "R.md", reason: "x", unit: 1 }],
        },
      })?.items[0];
    expect(row("Saturday ride", "Saturday ride\n=====")?.text).toBeNull();
    expect(row("Saturday ride", "## Saturday ride.")?.text).toBeNull();
    expect(row("## Saturday ride", "## Saturday ride")?.title).toBe(
      "Saturday ride"
    );
    expect(row("Saturday ride…", "Saturday ride along the river")?.text).toBe(
      "Saturday ride along the river"
    );
  });

  it("additions count by kind what is created and not left out", () => {
    const records = [
      { ref: "p1", kind: "project", op: "create" },
      { ref: "v1", kind: "view", op: "create" },
      { ref: "e1", kind: "note", op: "create" },
      { ref: "e2", kind: "note", op: "create" },
      { ref: "e3", kind: "note", op: "update" },
    ];
    expect(importAdditions({ records, dispositions: {}, structure })).toEqual([
      { kind: "note", n: 2 },
      { kind: "project", n: 1 },
      { kind: "view", n: 1 },
    ]);
    // A project left out takes its view with it.
    expect(
      importAdditions({
        records,
        dispositions: { p1: { status: "reject" } },
        structure,
      })
    ).toEqual([{ kind: "note", n: 2 }]);
  });

  it("what the import changed is read per ref", () => {
    const data = {
      changedBy: {
        e1: [
          { rule: "kind-corrected", why: "Made a Note instead of a Person." },
        ],
        e2: "junk",
      },
    };
    expect(importChangesOf(data, "e1")).toHaveLength(1);
    expect(importChangesOf(data, "e2")).toEqual([]);
    expect(importChangesOf(data, "zz")).toEqual([]);
  });
});
