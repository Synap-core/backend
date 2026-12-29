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
    expect(plan.put[0].meta).toEqual(before.meta);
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
