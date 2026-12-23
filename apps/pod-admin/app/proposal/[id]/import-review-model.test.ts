import { describe, expect, it } from "vitest";
import {
  importApproveCount,
  importChangesOf,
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
