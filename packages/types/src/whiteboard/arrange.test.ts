/**
 * Arranging existing pieces: the plan (`planBoardArrange`), its write on the
 * board as it is (`planBoardApply`) and its undo (`planBoardRestore`). The
 * door and its gate: `api/src/services/whiteboards/own-pending.pglite.test.ts`.
 * Each test names the line whose revert fails it.
 */
import { describe, expect, it } from "vitest";
import {
  BoardBuildError,
  isValidIndexKey,
  planBoardApply,
  planBoardArrange,
  planBoardRestore,
  type BoardArrange,
  type BoardRecord,
  type BoardResourceRef,
} from "./index.js";

const ME = { userId: "u-1", agentUserId: "agent-1" };
const shape = (
  id: string,
  x: number,
  y: number,
  over: Partial<BoardRecord> = {}
): BoardRecord => ({
  id: `shape:${id}`,
  typeName: "shape",
  type: "sticky",
  parentId: "page:p",
  index: "a1",
  x,
  y,
  rotation: 0,
  props: { w: 240, h: 160, content: id },
  meta: { pending: true, placedBy: ME },
  ...over,
});
const section = (id: string, x: number, y: number, w = 320, h = 208) =>
  shape(id, x, y, { type: "frame", props: { w, h, name: id } });
const board = (...records: BoardRecord[]): Record<string, BoardRecord> => ({
  "page:p": { id: "page:p", typeName: "page", index: "a1" },
  ...Object.fromEntries(records.map((r) => [r.id, r])),
});
const arrowBetween = (from: string, to: string, parentId: string) => [
  shape("arrow", 5, 5, {
    type: "arrow",
    parentId,
    props: { text: "" },
  }),
  ...(
    [
      ["start", from],
      ["end", to],
    ] as const
  ).map(([terminal, toId]) => ({
    id: `binding:${terminal}`,
    typeName: "binding",
    type: "arrow",
    fromId: "shape:arrow",
    toId,
    props: { terminal },
  })),
];
const plan = (
  records: Record<string, BoardRecord>,
  arrange: BoardArrange[],
  resources: BoardResourceRef[] = []
) => planBoardArrange({ records, arrange, resources, placementKey: "k" });
/** The board once the plan is written, by the realtime server's own rule. */
const written = (
  records: Record<string, BoardRecord>,
  arrange: BoardArrange[]
) => {
  const { changes } = plan(records, arrange);
  const out = planBoardApply(records, { own: { by: ME, move: changes } });
  return {
    after: {
      ...records,
      ...Object.fromEntries(out.put.map((r) => [r.id, r])),
    } as Record<string, BoardRecord>,
    undo: out.undo!,
  };
};
const at = (r: BoardRecord) => [r.parentId, r.x, r.y];

describe("planBoardArrange", () => {
  const start = () =>
    board(
      section("s", 1000, 0),
      shape("in", 30, 40, { parentId: "shape:s", index: "a5" }),
      shape("b", 0, 700),
      shape("a", 500, 900)
    );

  it("puts pieces in a section in the order given, after what it holds", () => {
    // Revert: `const ids = [...staying, ...pieces]`, or the reparenting in
    // `planBoardApply` (`reparent(rec, u)` to `rec`).
    const { after } = written(start(), [
      { section: "shape:s", pieces: ["shape:b", "shape:a"] },
    ]);
    expect(at(after["shape:in"])).toEqual(["shape:s", 24, 24]);
    expect(at(after["shape:b"])).toEqual(["shape:s", 296, 24]);
    expect(at(after["shape:a"])).toEqual(["shape:s", 24, 216]);
    expect(after["shape:s"].props).toMatchObject({ w: 560, h: 400 });
    // Above what the section held, each on its own valid key.
    const keys = ["in", "b", "a"].map((id) => after[`shape:${id}`].index);
    expect(keys.every(isValidIndexKey)).toBe(true);
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(3);
  });

  it("a section named alone is laid out again, and then left alone", () => {
    // Revert: the `return` for a piece already in its place.
    const messy = start();
    const { after } = written(messy, [{ section: "shape:s" }]);
    expect(at(after["shape:in"])).toEqual(["shape:s", 24, 24]);
    expect(plan(after, [{ section: "shape:s" }]).changes).toEqual([
      { shapeId: "shape:s", w: 288, h: 208 },
    ]);
  });

  it("pieces go in a section the same call makes, which needs no change", () => {
    // Revert: `placedShapeId(input.placementKey, made)`.
    const out = plan(
      start(),
      [{ section: "ref:new", pieces: ["shape:a", "shape:b"] }],
      [{ kind: "section", title: "New", ref: "new", columns: 1 }]
    );
    expect(out.newSections).toHaveLength(1);
    expect(out.changes).toEqual([
      { shapeId: "shape:a", parentId: out.newSections[0], x: 24, y: 24 },
      { shapeId: "shape:b", parentId: out.newSections[0], x: 24, y: 216 },
    ]);
  });

  it("an arrow goes where both its pieces went, and out when they part", () => {
    // Revert: the loop over `links` after the sections are laid out.
    const records = board(
      section("s", 0, 0, 900, 300),
      section("t", 2000, 0),
      shape("a", 24, 24, { parentId: "shape:s" }),
      shape("b", 400, 24, { parentId: "shape:s" }),
      ...arrowBetween("shape:a", "shape:b", "shape:s")
    );
    const both = written(records, [
      { section: "shape:t", pieces: ["shape:a", "shape:b"] },
    ]).after;
    expect(both["shape:arrow"].parentId).toBe("shape:t");
    // Room for the arrow between them.
    expect(both["shape:b"].x).toBe(24 + 240 + 96);
    const one = written(records, [
      { section: "shape:t", pieces: ["shape:a"] },
    ]).after;
    expect(one["shape:arrow"].parentId).toBe("page:p");
  });

  it("does not move what is beside a section, and says what it covers", () => {
    // Revert: `neighbours` in `planBoardArrange` (to `[]`).
    const records = board(
      section("s", 0, 0),
      shape("right", 340, 0),
      shape("under", 0, 230),
      shape("a", 3000, 0),
      shape("b", 3000, 400)
    );
    const out = plan(records, [
      { section: "shape:s", pieces: ["shape:a", "shape:b"] },
    ]);
    expect(out.covered).toEqual(["shape:right"]);
    expect(out.changes.map((c) => c.shapeId)).not.toContain("shape:right");
    // With nothing under it, one column clears the piece on its right.
    delete records["shape:under"];
    const clear = plan(records, [
      { section: "shape:s", pieces: ["shape:a", "shape:b"] },
    ]);
    expect(clear.covered).toEqual([]);
    expect(clear.changes[0]).toEqual({ shapeId: "shape:s", w: 288, h: 400 });
  });

  /** A section in a section, with a note beside the inner one. */
  const nested = () =>
    board(
      section("out", 0, 0, 700, 300),
      { ...section("in", 24, 24), parentId: "shape:out" },
      shape("note", 400, 24, { parentId: "shape:out" }),
      shape("a", 3000, 0),
      shape("b", 3000, 400)
    );

  it("a section and the one that holds it, in one call: the holder knows its new size", () => {
    // Revert: `innermostFirst` (to `sections`), or `sizes: ids.map(boxNow)`
    // (to `pageBox`).
    const { after } = written(nested(), [
      { section: "shape:out" },
      { section: "shape:in", pieces: ["shape:a", "shape:b"] },
    ]);
    expect(after["shape:in"].props).toMatchObject({ w: 560, h: 208 });
    expect(at(after["shape:in"])).toEqual(["shape:out", 24, 24]);
    expect(at(after["shape:note"])).toEqual(["shape:out", 24, 264]);
    expect(after["shape:out"].props).toMatchObject({ w: 608, h: 448 });
  });

  it("a section that is filled and moved has one change", () => {
    // Revert: the merge in `change` (to a list of changes).
    const records = board(
      section("out", 0, 0),
      section("in", 1000, 0),
      shape("a", 3000, 0)
    );
    const { changes } = plan(records, [
      { section: "shape:out", pieces: ["shape:in"] },
      { section: "shape:in", pieces: ["shape:a"] },
    ]);
    expect(changes).toEqual([
      { shapeId: "shape:out", w: 336, h: 256 },
      {
        shapeId: "shape:in",
        parentId: "shape:out",
        x: 24,
        y: 24,
        w: 288,
        h: 208,
      },
      { shapeId: "shape:a", parentId: "shape:in", x: 24, y: 24 },
    ]);
  });

  it("only the inner one named: its holder grows with it, moves nothing, and says what it covers", () => {
    // Revert: `growHolders(...)` in `planBoardArrange`.
    const records = board(
      section("out", 0, 0, 400, 260),
      { ...section("in", 24, 24), parentId: "shape:out" },
      shape("next", 500, 0),
      shape("a", 3000, 0),
      shape("b", 3000, 400)
    );
    const { changes, covered } = plan(records, [
      { section: "shape:in", pieces: ["shape:a", "shape:b"] },
    ]);
    expect(changes).toContainEqual({ shapeId: "shape:out", w: 608, h: 260 });
    expect(covered).toEqual(["shape:next"]);
    expect(changes.map((c) => c.shapeId)).not.toContain("shape:next");
  });

  it("measures the board as the call's own update and removal leave it", () => {
    // Revert: `records` overlaid with `before` in `planBoardArrange`.
    const records = board(
      section("s", 0, 0, 560, 400),
      shape("a", 24, 24, { parentId: "shape:s" }),
      shape("b", 296, 24, { parentId: "shape:s" }),
      shape("c", 24, 216, { parentId: "shape:s" })
    );
    const { changes } = planBoardArrange({
      records,
      arrange: [{ section: "shape:s" }],
      resources: [],
      placementKey: "k",
      update: [{ shapeId: "shape:b", h: 300 }],
      remove: ["shape:a"],
    });
    expect(changes).toEqual([
      { shapeId: "shape:s", w: 560, h: 348 },
      { shapeId: "shape:b", h: 300, parentId: "shape:s", x: 24, y: 24 },
      { shapeId: "shape:c", parentId: "shape:s", x: 296, y: 24 },
    ]);
  });

  it.each<[string, BoardArrange[], string]>([
    ["no section", [{ section: "shape:a", pieces: ["shape:b"] }], "no section"],
    ["a ref nobody has", [{ section: "ref:x" }], "no section"],
    [
      "a piece twice",
      [{ section: "shape:s", pieces: ["shape:a", "shape:a"] }],
      "twice",
    ],
    [
      "a section in itself",
      [{ section: "shape:s", pieces: ["shape:s"] }],
      "holds",
    ],
  ])("refuses %s", (_what, arrange, words) => {
    // Revert: the `refuse(...)` that names it.
    expect(() => plan(start(), arrange)).toThrow(BoardBuildError);
    expect(() => plan(start(), arrange)).toThrow(words);
  });
});

describe("a piece that changes section", () => {
  const records = () =>
    board(
      section("s", 0, 0, 600, 300),
      shape("a", 24, 24, { parentId: "shape:s", index: "a3" }),
      shape("b", 300, 24, { parentId: "shape:s" }),
      section("t", 2000, 0)
    );
  const out = [{ shapeId: "shape:a", parentId: "shape:t", x: 24, y: 24 }];

  it("is not removed with the section it leaves", () => {
    // Revert: `shapeRemovalIds(afterPatches, removals)` (to `current`).
    const done = planBoardApply(records(), { move: out, remove: ["shape:s"] });
    expect(done.delete.sort()).toEqual(["shape:b", "shape:s"]);
    expect(done.put.map((r) => r.id)).toEqual(["shape:a"]);
  });

  it("goes only into a section that is there, and never into itself", () => {
    // Revert: the refusals in `reparenter`.
    const into = (parentId: string, shapeId = "shape:a") =>
      planBoardApply(records(), {
        move: [{ shapeId, parentId, x: 0, y: 0 }],
      });
    expect(() => into("shape:gone")).toThrow(/holds no section/);
    expect(() => into("shape:b")).toThrow(/it is no section/);
    expect(() => into("shape:s", "shape:s")).toThrow(/inside that shape/);
    expect(into("page:p").put[0]).toMatchObject({ parentId: "page:p" });
  });

  it("goes back where it was on undo, unless that section is gone", () => {
    // Revert: `now.parentId === r.parentId` in `planBoardRestore` (to true).
    const before = records();
    const { put, undo } = planBoardApply(before, {
      own: { by: ME, move: out },
    });
    const moved: Record<string, BoardRecord> = { ...before, "shape:a": put[0] };
    expect(planBoardRestore(moved, undo!)).toEqual({
      put: [before["shape:a"]],
      left: [],
    });
    delete moved["shape:s"];
    expect(planBoardRestore(moved, undo!)).toEqual({
      put: [],
      left: ["shape:a"],
    });
  });
});
