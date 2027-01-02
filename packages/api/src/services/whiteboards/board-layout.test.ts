/**
 * The board layout check as the doors answer it: on boards the place door's
 * own builder lays out, after a write, and when the check itself fails. Each
 * test names the line whose revert fails it.
 */
import { describe, expect, it } from "vitest";
import {
  boardAfterArranging,
  boardPlacementContext,
  buildPlacementRecords,
  planBoardArrange,
  type BoardPlacementOptions,
  type BoardResourceRef,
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
  it("cards written on top of each other: a fault", () => {
    // Revert: `after[record.id] = record` in `layoutAfterWrite`.
    const b = built([card(1), card(2), card(3)]);
    const piled = b.records.map((r, i) =>
      r.typeName === "shape" ? { ...r, x: i * 24, y: i * 24 } : r
    );
    expect(layoutAfterWrite({}, { create: piled }, b.shapeIds)).toMatchObject({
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

describe("structure in, layout out: one call, no x or y", () => {
  type Box = { x: number; y: number; w: number; h: number };
  const boxOf = (b: ReturnType<typeof built>, index: number) => {
    const r = b.records.find((rec) => rec.id === b.shapeIds[index])!;
    const { w, h } = r.props as { w: number; h: number };
    return { x: r.x as number, y: r.y as number, w, h, parent: r.parentId };
  };
  const expectClean = (
    b: ReturnType<typeof built>,
    before: Record<string, unknown> = {}
  ) =>
    expect(
      layoutAfterWrite(
        before,
        { create: b.records, patch: b.touch },
        b.shapeIds
      )
    ).toMatchObject({ status: "ok", covers: { notMeasured: 0 } });
  const expectHolds = (section: Box, child: Box) => {
    expect(child.x).toBeGreaterThanOrEqual(24);
    expect(child.y).toBeGreaterThanOrEqual(24);
    expect(child.x + child.w).toBeLessThanOrEqual(section.w - 24);
    expect(child.y + child.h).toBeLessThanOrEqual(section.h - 24);
  };

  it("a section and three records in it: inside, none on another (seen failing)", () => {
    // Revert: `indexOfRef(r.parent) ?? r.parent` in `buildPlacementRecords`.
    const b = built([
      { kind: "section", title: "Decisions", ref: "s" },
      card(1, { parent: "ref:s" }),
      card(2, { parent: "ref:s" }),
      card(3, { parent: "ref:s" }),
    ] as PlaceableBoardResource[]);
    expectClean(b);
    const [section, ...inside] = [0, 1, 2, 3].map((i) => boxOf(b, i));
    expect(inside.map((c) => [c.x, c.y])).toEqual([
      [24, 24],
      [296, 24],
      [24, 216],
    ]);
    for (const c of inside) {
      expect(c.parent).toBe(b.shapeIds[0]);
      expectHolds(section, c);
    }
    expect(section.w).toBeGreaterThan(section.h);
  });

  const mix = [
    { kind: "section", title: "Now", ref: "now" },
    card(1, { parent: "ref:now", ref: "a" }),
    card(2, { parent: "ref:now", ref: "b" }),
    { kind: "section", title: "Next", ref: "next" },
    { kind: "note", text: "Later", parent: "ref:next" },
    { kind: "view", viewId: "v", parent: "ref:next" },
    card(3, { ref: "x" }),
    card(4, { ref: "y" }),
    { kind: "note", text: "Alone" },
    card(5, { ref: "z" }),
    { kind: "document", documentId: "d", title: "Brief" },
    { kind: "arrow", from: "ref:a", to: "ref:b" },
    { kind: "arrow", from: "ref:x", to: "ref:y", label: "leads to" },
    { kind: "arrow", from: "ref:y", to: "ref:z" },
  ] as PlaceableBoardResource[];

  it("two sections, five loose pieces and arrows", () => {
    // Revert: `if (open.length > 0 && isSection(...)) close()` or the block
    // gap in `layoutPieces`.
    const b = built(mix);
    expectClean(b);
    // The linked ones read left to right, on one line.
    const [x, y, z] = [6, 7, 9].map((i) => boxOf(b, i));
    expect([y.y, z.y]).toEqual([x.y, x.y]);
    expect(y.x).toBeGreaterThan(x.x + x.w);
    expect(z.x).toBeGreaterThan(y.x + y.w);
  });

  it("the same input gives the same board", () => {
    expect(built(mix)).toEqual(built(mix));
  });

  it("twelve pieces in one section: wider than tall, in the agent's order", () => {
    // Revert: `bestGrid` in `layoutPieces` (to `gridLayout(own, 2, between)`).
    const b = built([
      { kind: "section", title: "All", ref: "s" },
      ...Array.from({ length: 12 }, (_, i) => card(i, { parent: "ref:s" })),
    ] as PlaceableBoardResource[]);
    expectClean(b);
    const section = boxOf(b, 0);
    expect(section.w).toBeGreaterThan(section.h);
    const inside = Array.from({ length: 12 }, (_, i) => ({
      i,
      ...boxOf(b, i + 1),
    }));
    for (const c of inside) expectHolds(section, c);
    expect(
      [...inside].sort((p, q) => p.y - q.y || p.x - q.x).map((c) => c.i)
    ).toEqual(inside.map((c) => c.i));
  });

  it("the main piece is larger and first, wherever it came in the call", () => {
    // Revert: `const scale = …` in `sizeFor`, or `main` in `toLayOut`.
    const b = built([
      { kind: "section", title: "Brand", ref: "s" },
      card(1, { parent: "ref:s" }),
      card(2, { parent: "ref:s" }),
      card(3, { parent: "ref:s", main: true }),
      card(4, { parent: "ref:s" }),
    ] as PlaceableBoardResource[]);
    expectClean(b);
    expect(boxOf(b, 3)).toMatchObject({ x: 24, y: 24, w: 360, h: 240 });
    expect(boxOf(b, 1)).toMatchObject({ x: 24 + 360 + 32, y: 24 });
  });

  it("a section already there grows beside what is next to it, which stays", () => {
    // Revert: `neighbours` in `buildPlacementRecords` (to `[]`).
    const first = built([
      { kind: "section", title: "Open", ref: "s" },
      card(1, { parent: "ref:s" }),
      { kind: "section", title: "Done" },
    ] as PlaceableBoardResource[]);
    const before = Object.fromEntries(first.records.map((r) => [r.id, r]));
    const [open, , done] = first.shapeIds;
    // The other section stands right under the first.
    before[done] = {
      ...before[done],
      x: before[open].x as number,
      y: (before[open].y as number) + 240,
    };
    const second = buildPlacementRecords({
      resources: [card(2, { parent: open })],
      placementKey: "second",
      context: boardPlacementContext(before),
      placedBy: { userId: "u", agentUserId: "agent" },
      placedAt: "2026-12-28T00:00:00.000Z",
      pending: true,
    });
    expectClean(second, before);
    expect(second.covered).toEqual([]);
    expect(second.touch).toEqual([{ shapeId: open, w: 560, h: 208 }]);
  });

  it("thirty loose pieces arranged into four sections the same call makes", () => {
    // Revert: `holdsIn(...)` for a section of the call in
    // `buildPlacementRecords` (to `null`: the sections do not fit their pieces).
    const placedBy = { userId: "u", agentUserId: "agent" };
    const before: Record<string, unknown> = {
      "page:page": { id: "page:page", typeName: "page", index: "a1" },
    };
    const ids = Array.from({ length: 30 }, (_, i) => `shape:n${i}`);
    ids.forEach((id, i) => {
      before[id] = {
        id,
        typeName: "shape",
        type: "sticky",
        parentId: "page:page",
        index: "a1",
        x: i * 40,
        y: (i % 4) * 30,
        rotation: 0,
        props: { w: 240, h: 160, content: `${i}`, color: "yellow" },
        meta: { pending: true, placedBy },
      };
    });
    const resources: BoardResourceRef[] = [0, 1, 2, 3].map((n) => ({
      kind: "section",
      title: `Part ${n}`,
      ref: `${n}`,
    }));
    const lists = resources.map((_, n) => ids.slice(n * 8, n * 8 + 8));
    const { changes } = planBoardArrange({
      records: before,
      resources,
      arrange: lists.map((pieces, n) => ({ section: `ref:${n}`, pieces })),
      placementKey: "k",
    });
    const b = buildPlacementRecords({
      resources: resources as PlaceableBoardResource[],
      placementKey: "k",
      context: boardAfterArranging(before, changes),
      placedBy,
      placedAt: "2026-12-28T00:00:00.000Z",
      pending: true,
    });
    expect(
      layoutAfterWrite(before, { create: b.records, move: changes }, [
        ...b.shapeIds,
        ...ids,
      ])
    ).toMatchObject({ status: "ok", covers: { judged: 34 } });
    expect(changes.map((c) => [c.shapeId, c.parentId])).toEqual(
      lists.flatMap((list, n) => list.map((id) => [id, b.shapeIds[n]]))
    );
    for (const c of changes) {
      const section = boxOf(b, b.shapeIds.indexOf(c.parentId!));
      expectHolds(section, { x: c.x!, y: c.y!, w: 240, h: 160 });
    }
  });
});
