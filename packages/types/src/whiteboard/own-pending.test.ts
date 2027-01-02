/**
 * An agent's own pending pieces, the pure rule (`ownPendingBlockers`), its
 * second judgement on the board as it is written (`planBoardApply`, `own`)
 * and its undo (`planBoardRestore`). The door, the gate and the threat list:
 * `api/src/services/whiteboards/own-pending.pglite.test.ts`.
 *
 * Each test names the line whose revert fails it.
 */
import { describe, expect, it } from "vitest";
import {
  BoardApplyError,
  ownPendingBlockers,
  planBoardApply,
  planBoardRestore,
  type BoardRecord,
} from "./index.js";

const ME = { userId: "u-1", agentUserId: "agent-1" };

function shape(
  id: string,
  over: Partial<BoardRecord> & { props?: Record<string, unknown> } = {}
): BoardRecord {
  return {
    id,
    typeName: "shape",
    type: "sticky",
    x: 0,
    y: 0,
    parentId: "page:p",
    props: { w: 100, h: 50, content: "hi" },
    meta: { pending: true, placedBy: ME, placedAt: "2026-12-28T00:00:00Z" },
    ...over,
  };
}
const kept = { meta: { placedBy: ME } };
const arrow = (id: string, over: Partial<BoardRecord> = {}) =>
  shape(id, { type: "arrow", props: { text: "" }, ...over });
const binding = (id: string, fromId: string, toId: string): BoardRecord => ({
  id,
  typeName: "binding",
  type: "arrow",
  fromId,
  toId,
});
const board = (...records: BoardRecord[]): Record<string, unknown> => ({
  "page:p": { id: "page:p", typeName: "page" },
  ...Object.fromEntries(records.map((r) => [r.id, r])),
});
const move = (shapeId: string) => ({ shapeId, x: 40 });

describe("ownPendingBlockers: whose pieces a change touches", () => {
  it("covers my own pending pieces", () => {
    expect(
      ownPendingBlockers(board(shape("shape:a"), shape("shape:b")), {
        by: ME,
        patch: [move("shape:a")],
        remove: ["shape:b"],
      })
    ).toEqual([]);
  });

  // Reverting line: `if (!isPendingPlacement(shape)) blockers.set(id, "kept")`.
  it("a kept piece blocks, and only it is named", () => {
    expect(
      ownPendingBlockers(board(shape("shape:a"), shape("shape:k", kept)), {
        by: ME,
        patch: [move("shape:a"), move("shape:k")],
      })
    ).toEqual([{ shapeId: "shape:k", reason: "kept" }]);
  });

  // Reverting line: `!samePlacer(readPlacedBy(shape), change.by)`.
  it.each([
    ["another agent", { userId: "u-1", agentUserId: "agent-2" }],
    ["my agent for another person", { userId: "u-2", agentUserId: "agent-1" }],
    ["nobody named", undefined],
  ])("a pending piece placed by %s blocks", (_who, placedBy) => {
    expect(
      ownPendingBlockers(
        board(shape("shape:a", { meta: { pending: true, placedBy } })),
        { by: ME, remove: ["shape:a"] }
      )
    ).toEqual([{ shapeId: "shape:a", reason: "not_yours" }]);
  });

  // Reverting line: `!change.by.agentUserId ||`.
  it("a caller with no agent has no pending pieces of its own", () => {
    const by = { userId: "u-1" };
    expect(
      ownPendingBlockers(
        board(shape("shape:a", { meta: { pending: true, placedBy: by } })),
        { by, patch: [move("shape:a")] }
      )
    ).toEqual([{ shapeId: "shape:a", reason: "not_yours" }]);
  });

  // Reverting line: `new Set(shapeDescendantIds(current, named))` (to `named`).
  it("a kept piece inside my pending section, at any depth, blocks moving the section", () => {
    const records = board(
      shape("shape:s", { type: "frame" }),
      shape("shape:in", { type: "frame", parentId: "shape:s" }),
      shape("shape:k", { parentId: "shape:in", ...kept })
    );
    expect(
      ownPendingBlockers(records, { by: ME, patch: [move("shape:s")] })
    ).toEqual([{ shapeId: "shape:k", reason: "kept" }]);
  });

  // Reverting line: the `for (const record of Object.values(current))` loop.
  it("a kept arrow bound to my piece blocks; my own pending arrow does not", () => {
    const records = (arrowOver: Partial<BoardRecord>) =>
      board(
        shape("shape:a"),
        shape("shape:k", kept),
        arrow("shape:arrow", arrowOver),
        binding("binding:1", "shape:arrow", "shape:a"),
        binding("binding:2", "shape:arrow", "shape:k")
      );
    const change = { by: ME, remove: ["shape:a"] };
    expect(ownPendingBlockers(records(kept), change)).toEqual([
      { shapeId: "shape:arrow", reason: "kept" },
    ]);
    expect(ownPendingBlockers(records({}), change)).toEqual([]);
    // Taking my arrow off a kept piece changes nothing of that piece.
    expect(
      ownPendingBlockers(records({}), { by: ME, remove: ["shape:arrow"] })
    ).toEqual([]);
  });

  // Reverting line: `CARD_TYPES.has(shape.type) ? !BOX_PROPS.has(key) : …`.
  it("a card's box may change, never the words that say which record it is", () => {
    const records = board(
      shape("shape:c", {
        type: "entityCard",
        props: { w: 1, h: 1, entityId: "e-1", title: "A", status: "active" },
      })
    );
    const patch = (props: Record<string, unknown>) =>
      ownPendingBlockers(records, {
        by: ME,
        patch: [{ shapeId: "shape:c", props }],
      });
    expect(patch({ w: 300 })).toEqual([]);
    for (const props of [{ title: "B" }, { status: "done" }])
      expect(patch(props)).toEqual([
        { shapeId: "shape:c", reason: "repoints" },
      ]);
  });

  // Reverting lines: `LINK_PROPS.has(key)`; `if ("meta" in patch) return true`.
  it("a link or a mark never changes this way", () => {
    const records = board(shape("shape:a", { props: { url: "" } }));
    for (const change of [
      { props: { url: "https://x.test" } },
      { meta: { pending: false } },
    ])
      expect(
        ownPendingBlockers(records, {
          by: ME,
          patch: [{ shapeId: "shape:a", ...change }],
        })
      ).toEqual([{ shapeId: "shape:a", reason: "repoints" }]);
  });
});

describe("planBoardApply, own: judged again on the board being written", () => {
  // Reverting line: the `if (ops.own)` block that throws.
  it("a piece kept since the door read the board refuses the WHOLE write", () => {
    const now = board(shape("shape:a"), shape("shape:b", kept));
    const write = () =>
      planBoardApply(now, {
        create: [shape("shape:new")],
        own: { by: ME, patch: [move("shape:a"), move("shape:b")] },
      });
    expect(write).toThrow(BoardApplyError);
    expect(write).toThrow(/shape:b/);
  });

  // Reverting line: `...(ops.own?.patch ?? [])` in `patches`.
  it("applies, and the piece keeps every mark", () => {
    const before = shape("shape:a");
    const plan = planBoardApply(board(before), {
      own: {
        by: ME,
        patch: [{ shapeId: "shape:a", x: 9, props: { content: "new" } }],
      },
    });
    expect(plan.put).toHaveLength(1);
    expect(plan.put[0]).toMatchObject({ x: 9, props: { content: "new" } });
    // Beside its marks, how the agent left it (`asWritten`).
    expect(plan.put[0].meta).toEqual({
      ...(before.meta as object),
      wrote: expect.objectContaining({ x: 9, y: 0 }),
    });
  });

  // Reverting line: `patchedById.get(u.shapeId) ?? current[u.shapeId]`.
  it("my change to a section and its growth by the same call add up", () => {
    const plan = planBoardApply(board(shape("shape:s", { type: "frame" })), {
      own: { by: ME, patch: [{ shapeId: "shape:s", x: 7 }] },
      patch: [{ shapeId: "shape:s", h: 900 }],
    });
    expect(plan.put).toHaveLength(1);
    expect(plan.put[0]).toMatchObject({ x: 7, props: { h: 900 } });
  });
});

describe("a pending piece the person moved, resized or edited is theirs", () => {
  type Board = Record<string, BoardRecord>;
  /** The board after the door's own write, as the realtime server leaves it. */
  const write = (
    now: Record<string, unknown>,
    ops: Parameters<typeof planBoardApply>[1]
  ): Board => {
    const plan = planBoardApply(now, ops);
    const after = { ...now } as Board;
    for (const r of plan.put) after[r.id] = r;
    for (const id of plan.delete) delete after[id];
    return after;
  };
  const place = (...create: BoardRecord[]) => write(board(), { create });
  /** What an app writes: the record it holds, with the change in it. */
  const byApp = (now: Board, id: string, over: Record<string, any>): Board => ({
    ...now,
    [id]: {
      ...now[id],
      ...over,
      props: { ...(now[id].props as object), ...over.props },
      meta: { ...(now[id].meta as object), ...over.meta },
    } as BoardRecord,
  });
  const blocked = (now: Board, id: string) =>
    ownPendingBlockers(now, { by: ME, patch: [{ shapeId: id, x: 1 }] });
  const sticky = shape("shape:a");
  const card = (meta: object = {}) =>
    shape("shape:c", {
      type: "entityCard",
      props: { w: 240, h: 160, entityId: "e-1", title: "Old name" },
      meta: { ...(shape("x").meta as object), ...meta },
    });

  // Reverting line: `else if (changedByHand(shape, current, ends))`. Each row
  // also fails alone when its own comparison in `changedByHand` goes.
  it.each<[string, Record<string, any>]>([
    ["moved across", { x: 30 }],
    ["moved down", { y: -30 }],
    ["put in a section", { parentId: "shape:s" }],
    ["widened", { props: { w: 400 } }],
    ["made taller", { props: { h: 400 }, meta: { baseH: 400 } }],
    ["rewritten", { props: { content: "my words" } }],
  ])("%s: blocked, and still pending", (_what, over) => {
    const now = byApp(place(sticky), "shape:a", over);
    expect(blocked(now, "shape:a")).toEqual([
      { shapeId: "shape:a", reason: "changed" },
    ]);
    expect(now["shape:a"].meta).toMatchObject({ pending: true });
    // Under the board's lock too.
    expect(() =>
      planBoardApply(now, { own: { by: ME, remove: ["shape:a"] } })
    ).toThrow(/the person moved or changed it/);
  });

  // Reverting lines: `MOVE_MIN` (to 0); `heightOf`'s `baseH`.
  it("rounding, and a sticky growing with its text, are nobody's act", () => {
    const now = byApp(place(sticky), "shape:a", {
      x: 0.004,
      props: { h: 90 },
      meta: { baseH: 50 },
    });
    expect(blocked(now, "shape:a")).toEqual([]);
  });

  // Reverting line: `if (!was) return false`.
  it("a piece placed before this record existed is judged as before", () => {
    expect(
      blocked(board(shape("shape:a", { x: 900 })) as Board, "shape:a")
    ).toEqual([]);
  });

  describe("what the app does to a new card by itself", () => {
    const placed = place(card({ fitToMedia: true }));
    const fitted = (over: Record<string, any>) =>
      byApp(placed, "shape:c", {
        ...over,
        meta: { fitToMedia: undefined, ...over.meta },
      });

    // Reverting line: `const fitDone = …` (to `false`).
    it.each<[string, Record<string, any>]>([
      [
        "a record shrunk to its words",
        { props: { h: 120 }, meta: { fitted: { h: 120, variant: "medium" } } },
      ],
      ["a picture fitted, by an older app", { props: { w: 170, h: 300 } }],
      [
        "a picture fitted",
        { props: { w: 170, h: 300 }, meta: { fitted: { w: 170, h: 300 } } },
      ],
      ["a stale title rewritten", { props: { title: "New name" } }],
    ])("%s is not the person", (_what, over) => {
      expect(blocked(fitted(over), "shape:c")).toEqual([]);
    });

    // Reverting line: the `if (isRec(fitted))` comparison; the last `return`.
    it.each<[string, Record<string, any>]>([
      [
        "resized after the fit",
        { props: { w: 200, h: 300 }, meta: { fitted: { w: 170, h: 300 } } },
      ],
      [
        "a shrunk record made taller",
        { props: { h: 500 }, meta: { fitted: { h: 120 } } },
      ],
      ["widened, no mark", { props: { w: 500 } }],
    ])("%s is", (_what, over) => {
      expect(blocked(fitted(over), "shape:c")).toEqual([
        { shapeId: "shape:c", reason: "changed" },
      ]);
    });
  });

  describe("an arrow", () => {
    const ends = (to: string): BoardRecord[] => [
      {
        ...binding("binding:s", "shape:arrow", "shape:a"),
        props: { terminal: "start" },
      },
      {
        ...binding("binding:e", "shape:arrow", to),
        props: { terminal: "end" },
      },
    ];
    const placed = place(
      sticky,
      shape("shape:b"),
      shape("shape:d"),
      arrow("shape:arrow"),
      ...ends("shape:b")
    );

    // Reverting line: `shape.type === "arrow"` in `asWritten`.
    it("moved and reparented by tldraw with its pieces is not", () => {
      const now = byApp(placed, "shape:arrow", { x: 80, parentId: "shape:s" });
      expect(blocked(now, "shape:arrow")).toEqual([]);
    });

    // Reverting line: `now?.[terminal] !== id`.
    it("re-aimed or relabelled is the person's", () => {
      const reaimed = { ...placed, "binding:e": ends("shape:d")[1]! };
      const relabelled = byApp(placed, "shape:arrow", {
        props: { text: "blocks" },
      });
      for (const now of [reaimed, relabelled])
        expect(blocked(now, "shape:arrow")).toEqual([
          { shapeId: "shape:arrow", reason: "changed" },
        ]);
    });

    // Reverting line: `current[String(id)] !== undefined`.
    it("that lost its end with the piece it pointed at is still the agent's", () => {
      const {
        "shape:b": _piece,
        "binding:e": _end,
        ...now
      } = placed as Record<string, BoardRecord>;
      expect(blocked(now, "shape:arrow")).toEqual([]);
    });
  });

  describe("the agent's own writes are recorded again", () => {
    // Reverting line: `ownIds.has(id) ||`.
    it("after its own change, it may change the piece again", () => {
      const now = write(place(sticky), {
        own: {
          by: ME,
          patch: [{ shapeId: "shape:a", x: 70, props: { content: "Better" } }],
        },
      });
      expect(blocked(now, "shape:a")).toEqual([]);
    });

    const section = shape("shape:s", {
      type: "frame",
      props: { w: 300, h: 200, name: "Plan" },
    });
    const grow = { patch: [{ shapeId: "shape:s", h: 900 }] };

    // Reverting line: `ops.byAgent === true && …`.
    it("a section the server grew for the agent is still as written", () => {
      const grown = write(place(section), { ...grow, byAgent: true });
      expect(blocked(grown, "shape:s")).toEqual([]);
      // The same change by a person's own call is the person's.
      expect(blocked(write(place(section), grow), "shape:s")).toEqual([
        { shapeId: "shape:s", reason: "changed" },
      ]);
    });

    // Reverting line: `own?.patch.map` (to `ops.own?.patch?.map`, which misses
    // the moves).
    it("a piece it put in a section itself does not read as the person's", () => {
      const now = write(place(sticky, section), {
        own: {
          by: ME,
          move: [{ shapeId: "shape:a", parentId: "shape:s", x: 24, y: 24 }],
        },
      });
      expect(now["shape:a"]).toMatchObject({ parentId: "shape:s", x: 24 });
      expect(blocked(now, "shape:a")).toEqual([]);
    });

    // Reverting line: `isAsWritten(…)` (to `true`).
    it("growing a section the person moved does not give it back to the agent", () => {
      const moved = byApp(place(section), "shape:s", { x: 500 });
      const grown = write(moved, { ...grow, byAgent: true });
      expect(grown["shape:s"]).toMatchObject({ x: 500, props: { h: 900 } });
      expect(blocked(grown, "shape:s")).toEqual([
        { shapeId: "shape:s", reason: "changed" },
      ]);
    });

    // Reverting line: the `asWritten` loop moved after `undo` is built.
    it("undo puts the record back with the piece", () => {
      const start = place(sticky);
      const plan = planBoardApply(start, {
        own: { by: ME, patch: [{ shapeId: "shape:a", x: 70 }] },
      });
      const after = { ...start, "shape:a": plan.put[0]! };
      const undone = write(after, { restore: plan.undo });
      expect(undone).toEqual(start);
      expect(blocked(undone, "shape:a")).toEqual([]);
    });
  });
});

describe("undo of a change recorded while cards held their record", () => {
  // Reverting lines: `withoutRecordCopy(entry.before)` / `(entry.after)`.
  it("still finds the card, and does not put the copy back", () => {
    const old = (x: number, properties: object) =>
      shape("shape:c", {
        x,
        type: "entityCard",
        props: { w: 1, h: 1, title: "A", properties },
      });
    const undone = planBoardRestore(board(old(9, {})), [
      {
        id: "shape:c",
        before: old(0, { secret: 1 }),
        after: old(9, { secret: 1 }),
      },
    ]);
    expect(undone).toEqual({ put: [old(0, {})], left: [] });
  });
});

describe("undo of an own change", () => {
  const start = board(
    shape("shape:a"),
    shape("shape:s", { type: "frame" }),
    shape("shape:child", { parentId: "shape:s" }),
    arrow("shape:arrow"),
    binding("binding:1", "shape:arrow", "shape:s")
  );
  const plan = planBoardApply(start, {
    own: { by: ME, patch: [move("shape:a")], remove: ["shape:s"] },
  });
  const after: Record<string, unknown> = { ...start };
  for (const r of plan.put) after[r.id] = r;
  for (const id of plan.delete) delete after[id];
  // The receipt is stored as jsonb, which reorders keys.
  const reorder = (v: unknown): unknown =>
    typeof v === "object" && v !== null && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v)
            .reverse()
            .map(([k, x]) => [k, reorder(x)])
        )
      : v;
  const recorded = plan.undo!.map((e) => reorder(e) as typeof e);

  // Reverting line: `entry(id, null)` (what a section held is recorded too).
  it("puts back the moved piece, the section, what it held and the arrow's end", () => {
    const undone = planBoardApply(after, { restore: recorded });
    expect([...undone.restored!].sort()).toEqual([
      "binding:1",
      "shape:a",
      "shape:child",
      "shape:s",
    ]);
    expect(undone.left).toEqual([]);
    const back = { ...after };
    for (const r of undone.put) back[r.id] = r;
    expect(back).toEqual(start);
  });

  // Reverting line: `: sameBoardJson(current[id], after)` (to `: true`).
  it("leaves a piece the person kept or moved since", () => {
    const moved = after["shape:a"] as BoardRecord;
    for (const now of [
      { ...moved, ...kept },
      { ...moved, y: 500 },
    ]) {
      const undone = planBoardRestore({ ...after, "shape:a": now }, recorded);
      expect(undone.left).toEqual(["shape:a"]);
    }
  });

  // Reverting line: `isPendingPlacement(before)`; the `there` check.
  it("never writes a kept piece, nor one whose section is gone", () => {
    expect(
      planBoardRestore(board(), [
        { id: "shape:k", before: shape("shape:k", kept), after: null },
        {
          id: "shape:child",
          before: shape("shape:child", { parentId: "shape:gone" }),
          after: null,
        },
      ])
    ).toEqual({ put: [], left: ["shape:k", "shape:child"] });
  });
});
