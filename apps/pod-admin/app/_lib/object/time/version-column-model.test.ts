import { describe, expect, it } from "vitest";
import {
  COLUMN_MARKS,
  columnMarks,
  columnTone,
  type ColumnVersion,
} from "./version-column-model";
import type { LineMark } from "./versions-model";

const draft = (id: string, kind: "agent" | "person" | "pod"): LineMark => ({
  kind: "draft",
  id,
  at: "2026-12-01T12:00:00.000Z",
  actor: { kind, name: null, you: false },
  message: null,
});
const release = (id: string): LineMark => ({
  kind: "release",
  id,
  message: null,
  release: {
    id,
    number: 1,
    label: null,
    by: { kind: "person", name: null, you: true },
    at: "2026-12-01T12:00:00.000Z",
    current: true,
    previousId: null,
    previousNumber: null,
  },
});
const many = (n: number): LineMark[] =>
  Array.from({ length: n }, (_, i) => draft(`d${i}`, "person"));

describe("columnTone", () => {
  it("a release is filled, an agent's draft is the AI dot, the rest hollow", () => {
    expect(columnTone(release("r") as ColumnVersion)).toBe("release");
    expect(columnTone(draft("a", "agent") as ColumnVersion)).toBe("agent");
    expect(columnTone(draft("p", "person") as ColumnVersion)).toBe("draft");
    expect(columnTone(draft("s", "pod") as ColumnVersion)).toBe("draft");
  });
});

describe("columnMarks", () => {
  it("shows every version up to the cap", () => {
    const out = columnMarks(many(COLUMN_MARKS), null);
    expect(out.shown).toHaveLength(COLUMN_MARKS);
    expect(out.capped).toBe(false);
  });

  it("with more, shows the newest five and counts them all", () => {
    const out = columnMarks(many(8), null);
    expect(out.shown.map((m) => m.id)).toEqual(["d3", "d4", "d5", "d6", "d7"]);
    expect(out.total).toBe(8);
    expect(out.capped).toBe(true);
  });

  it("never leaves the version being read behind the fold", () => {
    const out = columnMarks(many(8), "d0");
    expect(out.shown.map((m) => m.id)).toEqual(["d0", "d4", "d5", "d6", "d7"]);
  });

  it("skips the gap that stands for unread rows", () => {
    const out = columnMarks([{ kind: "gap", id: "gap" }, ...many(2)], null);
    expect(out.total).toBe(2);
  });

  it("one version is one circle", () => {
    expect(columnMarks([release("r")], null).shown).toHaveLength(1);
  });
});
