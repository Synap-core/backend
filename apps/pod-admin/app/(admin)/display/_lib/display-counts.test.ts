/**
 * The Display sidebar's counts, from the reads' real answer shapes: each
 * section counts what it lists, a failed read is `failed` (never 0), one in
 * flight is `loading`, and an answer the count cannot read is not a zero.
 */
import { describe, expect, it } from "vitest";
import { WIDGET_DEFINITIONS } from "@synap-core/types/renderables";
import { cellCount, chosenLookCount, displayCounts } from "./display-counts";
import type { KindLookRow } from "./kind-looks/kind-looks-model";

const ok = (data: unknown) => ({ data, isLoading: false, isError: false });
const loading = { data: undefined, isLoading: true, isError: false };
const failed = { data: undefined, isLoading: false, isError: true };
const builtIns = WIDGET_DEFINITIONS.filter((d) => !d.aliasOf).length;

type LookRow = Pick<KindLookRow, "look" | "chosenBy">;
const part = (source: "pod" | "default") => ({
  name: source,
  source,
  chosenBy: source === "pod" ? ("pod" as const) : ("builtIn" as const),
  cellKey: null,
});
const chosen: LookRow = {
  look: { card: part("pod"), detail: part("default") },
  chosenBy: "pod",
};
const byDefault: LookRow = {
  look: { card: part("default"), detail: part("default") },
  chosenBy: "builtIn",
};

describe("the Display sidebar counts", () => {
  it("counts what each section lists", () => {
    const counts = displayCounts({
      views: ok({ items: [{ id: "v" }], total: 12 }),
      pages: ok({ items: [], total: 0 }),
      looks: { state: "counted", n: 2 },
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
      looks: { state: "failed" },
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
    expect(cellCount({ rows: [] })).toBeNull();
    const counts = displayCounts({
      views: ok({ items: [] }),
      pages: ok({ total: -1 }),
      looks: { state: "failed" },
      cells: ok(null),
    });
    for (const read of Object.values(counts)) {
      expect(read).toEqual({ state: "failed" });
    }
  });
});

describe("the Looks count (founder, 7 Dec 2026: what Looks lists)", () => {
  const profiles = ok({ profiles: [] });

  it("counts only the kinds with a look of their own", () => {
    expect(
      chosenLookCount({
        profiles,
        pagesFailed: false,
        rows: [chosen, byDefault, byDefault, chosen],
      })
    ).toEqual({ state: "counted", n: 2 });
    // Every kind on Synap's default: zero looks, a real zero.
    expect(
      chosenLookCount({ profiles, pagesFailed: false, rows: [byDefault] })
    ).toEqual({ state: "counted", n: 0 });
  });

  it("counts a look that could not be read, as the list lists it", () => {
    expect(
      chosenLookCount({
        profiles,
        pagesFailed: false,
        rows: [chosen, byDefault, { look: "failed", chosenBy: null }],
      })
    ).toEqual({ state: "counted", n: 2 });
  });

  it("is loading while a look is read, and failed when a read failed", () => {
    expect(
      chosenLookCount({
        profiles,
        pagesFailed: false,
        rows: [chosen, { look: null, chosenBy: null }],
      })
    ).toEqual({ state: "loading" });
    expect(
      chosenLookCount({ profiles: loading, pagesFailed: false, rows: [] })
    ).toEqual({ state: "loading" });
    expect(
      chosenLookCount({ profiles, pagesFailed: true, rows: [chosen] })
    ).toEqual({ state: "failed" });
    // A failed refetch keeps the old answer: still failed, not counted.
    expect(
      chosenLookCount({
        profiles: { ...profiles, isError: true },
        pagesFailed: false,
        rows: [chosen],
      })
    ).toEqual({ state: "failed" });
  });
});
