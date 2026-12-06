/**
 * The Display sidebar's counts, from the reads' real answer shapes: each
 * section counts what it lists, a failed read is `failed` (never 0), one in
 * flight is `loading`, and an answer the count cannot read is not a zero.
 */
import { describe, expect, it } from "vitest";
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";
import { cellCount, displayCounts, kindCount } from "./display-counts";

const ok = (data: unknown) => ({ data, isLoading: false, isError: false });
const loading = { data: undefined, isLoading: true, isError: false };
const failed = { data: undefined, isLoading: false, isError: true };
const builtIns = WIDGET_DEFINITIONS.filter((d) => !d.aliasOf).length;

describe("the Display sidebar counts", () => {
  it("counts what each section lists", () => {
    const counts = displayCounts({
      views: ok({ items: [{ id: "v" }], total: 12 }),
      pages: ok({ items: [], total: 0 }),
      profiles: ok({
        profiles: [
          { slug: "task", profileKind: "kind" },
          // The same kind in two spaces is one row of Each kind.
          { slug: "task", profileKind: "kind" },
          { slug: "note", profileKind: "kind" },
          // A role is not a kind: Each kind leaves it out.
          { slug: "client", profileKind: "role" },
        ],
      }),
      cells: ok([
        { typeKey: "cell:a", name: "A", description: null, workspaceId: null },
      ]),
    });
    expect(counts).toEqual({
      views: { state: "counted", n: 12 },
      pages: { state: "counted", n: 0 },
      looks: { state: "counted", n: 2 },
      blocks: { state: "counted", n: builtIns + 1 },
    });
    // Non-vacuity: the catalog has built-in cells to count.
    expect(builtIns).toBeGreaterThan(5);
  });

  it("says a failed read failed and a read in flight is loading, never 0", () => {
    const counts = displayCounts({
      views: failed,
      pages: loading,
      // A failed refetch keeps the old answer: still failed, not counted.
      profiles: { ...ok({ profiles: [] }), isError: true },
      cells: failed,
    });
    expect(counts).toEqual({
      views: { state: "failed" },
      pages: { state: "loading" },
      looks: { state: "failed" },
      blocks: { state: "failed" },
    });
  });

  it("never reads an answer it does not know as a zero", () => {
    expect(kindCount({})).toBeNull();
    expect(cellCount({ rows: [] })).toBeNull();
    const counts = displayCounts({
      views: ok({ items: [] }),
      pages: ok({ total: -1 }),
      profiles: ok(null),
      cells: ok(null),
    });
    for (const read of Object.values(counts)) {
      expect(read).toEqual({ state: "failed" });
    }
  });
});
