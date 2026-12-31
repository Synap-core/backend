/**
 * The board layout check as the doors answer it: on boards the place door's
 * own builder lays out, after a write, and when the check itself fails. Each
 * test names the line whose revert fails it.
 */
import { describe, expect, it } from "vitest";
import {
  boardPlacementContext,
  buildPlacementRecords,
  type BoardPlacementOptions,
  type PlaceableBoardResource,
} from "@synap-core/types/whiteboard";
import { layoutAfterWrite, layoutOfScene } from "./board-layout.js";

const built = (
  resources: PlaceableBoardResource[],
  options?: BoardPlacementOptions,
  before: Record<string, unknown> = {}
) =>
  buildPlacementRecords({
    resources,
    options,
    placementKey: "k",
    context: boardPlacementContext(before),
    placedBy: { userId: "u", agentUserId: "agent" },
    placedAt: "2026-12-28T00:00:00.000Z",
    pending: true,
  });
const card = (
  n: number,
  more: Record<string, unknown> = {}
): PlaceableBoardResource =>
  ({
    kind: "entity",
    entityId: `e${n}`,
    entityType: `kind-${n}`,
    title: "A title",
    ...more,
  }) as PlaceableBoardResource;

describe("layoutAfterWrite", () => {
  it("cards placed with no layout asked land on top of each other: a fault", () => {
    // Revert: `after[record.id] = record` in `layoutAfterWrite`.
    const b = built([card(1), card(2), card(3)]);
    expect(
      layoutAfterWrite({}, { create: b.records }, b.shapeIds)
    ).toMatchObject({
      status: "faults",
      covers: { scope: "placed", judged: 3 },
      faults: [{ code: "overlap", count: 3 }],
    });
  });

  it("the door's own sections, mixed sizes and arrows included, have none", () => {
    // Revert: the exclusion of an end's own section in `arrowItems`
    // (`inside(e, c.id)`): the arrow would "pass over" the section it is in.
    const b = built([
      { kind: "section", title: "Now", ref: "now" },
      card(1, { ref: "a", parent: "ref:now" }),
      card(2, { ref: "b", parent: "ref:now" }),
      { kind: "note", text: "Why", parent: "ref:now" },
      { kind: "section", title: "Next", ref: "next" },
      { kind: "note", text: "Then", ref: "c", parent: "ref:next" },
      { kind: "arrow", from: "ref:a", to: "ref:b" },
    ] as PlaceableBoardResource[]);
    expect(
      layoutAfterWrite({}, { create: b.records }, b.shapeIds)
    ).toMatchObject({ status: "ok" });
  });

  it("a move is judged where the piece lands, a removed piece is gone", () => {
    // Revert: `delete after[id]` in `layoutAfterWrite`.
    const b = built([card(1), card(2)], { layout: "flow" });
    const before = Object.fromEntries(b.records.map((r) => [r.id, r]));
    const [first, second] = b.shapeIds;
    const onTop = { shapeId: second, x: before[first].x as number };
    expect(
      layoutAfterWrite(before, { patch: [onTop] }, [second])
    ).toMatchObject({ status: "faults", faults: [{ code: "overlap" }] });
    expect(
      layoutAfterWrite(before, { patch: [onTop], remove: [first] }, [second])
    ).toMatchObject({ status: "ok" });
  });

  it("a check that fails is unavailable, never `no fault`, and never throws", () => {
    // Revert: the `catch` in `safely`.
    for (const r of [
      layoutAfterWrite({}, { remove: ["shape:gone"] }, []),
      layoutOfScene(null as never),
    ]) {
      expect(r).toMatchObject({ status: "unavailable" });
      expect(r).not.toHaveProperty("faults");
    }
  });
});
