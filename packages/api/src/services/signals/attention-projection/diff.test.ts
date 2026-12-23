import { describe, expect, it } from "vitest";
import { diffAttentionRows, type ComputedAttentionRow } from "./diff.js";

function row(
  attentionKey: string,
  over: Partial<ComputedAttentionRow> = {}
): ComputedAttentionRow {
  return {
    attentionKey,
    userId: "u",
    kind: "owed-slot",
    groupKey: "session:s",
    causeKey: null,
    sessionId: "s",
    workspaceId: null,
    projectId: null,
    trackId: null,
    subjectType: null,
    subjectId: null,
    title: attentionKey,
    why: null,
    action: null,
    signal: { id: attentionKey, count: 1 },
    needsYouClass: "needs_you",
    priority: 1,
    occurredAt: new Date("2026-12-01T00:00:00Z"),
    ...over,
  };
}

describe("diffAttentionRows", () => {
  it("inserts, updates, settles and leaves the untouched", () => {
    const diff = diffAttentionRows(
      [row("same"), row("changed"), row("gone")],
      [row("same"), row("changed", { title: "new words" }), row("new")]
    );
    expect(diff.insert.map((r) => r.attentionKey)).toEqual(["new"]);
    expect(diff.update.map((r) => r.attentionKey)).toEqual(["changed"]);
    expect(diff.settle).toEqual(["gone"]);
    expect(diff.untouched).toEqual(["same"]);
  });

  it("reads jsonb's key order and an equal date as no change", () => {
    const diff = diffAttentionRows(
      [row("a", { signal: { count: 1, id: "a" } })],
      [row("a", { occurredAt: new Date("2026-12-01T00:00:00Z") })]
    );
    expect(diff.untouched).toEqual(["a"]);
  });

  it("keeps one row per key", () => {
    expect(diffAttentionRows([], [row("a"), row("a")]).insert).toHaveLength(1);
  });
});
