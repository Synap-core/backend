/**
 * A pending board change read as the board's cell draws it
 * (`boardChangeOf` / `proposedBoardState`): one field per shape, the patch
 * as `after`, a removal as `remove`; a placement, another kind or an
 * unreadable payload is not one; every request waiting on the same board is
 * carried, each field named by its request.
 */
import { describe, expect, it } from "vitest";
import {
  boardChangeItemsOf,
  duplicateShapeIds,
  boardChangeOf,
  keptOfItems,
  proposalItemRefs,
  proposedBoardState,
} from "./proposed-board.js";
import { isPartiallyApprovedData } from "../proposals/index.js";
import { tallyItemPack } from "../proposals/item-pack.js";

const VIEW = "11111111-1111-4111-8111-111111111111";
const DOC = "22222222-2222-4222-8222-222222222222";

/** A stored whiteboard request: its envelope, as the gate files it. */
const stored = (
  id: string,
  changeType: string,
  data: Record<string, unknown>
) => ({
  id,
  proposalType: changeType,
  targetType: "whiteboard",
  data: { targetType: "whiteboard", changeType, data },
});

const update = stored("r1", "update_shapes", {
  viewId: VIEW,
  documentId: DOC,
  update: [
    { shapeId: "shape:a", x: 40, y: 60 },
    { shapeId: "shape:b", w: 300, props: { text: "New" } },
  ],
  shapeCount: 2,
});
const removal = stored("r2", "delete_shapes", {
  viewId: VIEW,
  documentId: DOC,
  shapeIds: ["shape:c"],
  shapeCount: 1,
});

describe("boardChangeOf: a board change, read from its request", () => {
  it("a patch per shape is a change, its patch the after", () => {
    expect(boardChangeOf(update)).toEqual({
      action: "update_shapes",
      viewId: VIEW,
      documentId: DOC,
      fields: [
        {
          path: "shape:a",
          op: "change",
          after: { x: 40, y: 60 },
          drift: "unknown",
          requestId: "r1",
        },
        {
          path: "shape:b",
          op: "change",
          after: { w: 300, props: { text: "New" } },
          drift: "unknown",
          requestId: "r1",
        },
      ],
    });
  });

  it("a piece that goes into another section says which, and is applied there", () => {
    // Revert: `"parentId"` in `patchOf`, or `BoardShapeChangeSchema` (to the
    // caller's `BoardShapeUpdateSchema`, which drops it).
    const move = { shapeId: "shape:a", parentId: "shape:s", x: 24, y: 24 };
    const data = { viewId: VIEW, update: [move] };
    expect(boardChangeOf(stored("m", "update_shapes", data))?.fields).toEqual([
      expect.objectContaining({
        path: "shape:a",
        after: { parentId: "shape:s", x: 24, y: 24 },
      }),
    ]);
    expect(boardChangeItemsOf("update_shapes", data).update).toEqual([move]);
  });

  it("a removal names each shape it removes, with no after", () => {
    expect(boardChangeOf(removal)?.fields).toEqual([
      { path: "shape:c", op: "remove", drift: "unknown", requestId: "r2" },
    ]);
  });

  it("reads the projected request, a list row's envelope and a dotted type", () => {
    const projected = {
      id: "r3",
      proposalType: "whiteboard.delete_shapes",
      targetType: "whiteboard",
      request: { data: { viewId: VIEW, shapeIds: ["shape:z"] } },
    };
    expect(boardChangeOf(projected)?.fields.map((f) => f.path)).toEqual([
      "shape:z",
    ]);
    expect(boardChangeOf(projected)?.documentId).toBeNull();
  });

  it("is not one: a placement, another kind, no board, no shape", () => {
    expect(
      boardChangeOf(
        stored("p", "place", { viewId: VIEW, resources: [{ kind: "note" }] })
      )
    ).toBeNull();
    expect(boardChangeOf({ ...update, targetType: "document" })).toBeNull();
    expect(
      boardChangeOf(stored("x", "update_shapes", { update: [] }))
    ).toBeNull();
    expect(
      boardChangeOf(
        stored("x", "update_shapes", {
          viewId: VIEW,
          update: [{ shapeId: "a", x: 1 }, { shapeId: "shape:b" }],
        })
      )
    ).toBeNull();
    expect(
      boardChangeOf(
        stored("x", "delete_shapes", { viewId: VIEW, shapeIds: ["c", 7] })
      )
    ).toBeNull();
  });

  it("names a shape once, and leaves out what is not a shape id", () => {
    const twice = stored("r4", "delete_shapes", {
      viewId: VIEW,
      shapeIds: ["shape:c", "shape:c", "binding:x"],
    });
    expect(boardChangeOf(twice)?.fields.map((f) => f.path)).toEqual([
      "shape:c",
    ]);
  });
});

describe("proposedBoardState: every request waiting on the board", () => {
  it("the decided one first, then the others on the same board", () => {
    const otherBoard = stored("r9", "delete_shapes", {
      viewId: "33333333-3333-4333-8333-333333333333",
      shapeIds: ["shape:q"],
    });
    const state = proposedBoardState(removal, [update, removal, otherBoard]);
    expect(state?.op).toBe("update");
    expect(state?.requestId).toBe("r2");
    expect(state?.fields.map((f) => [f.path, f.op, f.requestId])).toEqual([
      ["shape:c", "remove", "r2"],
      ["shape:a", "change", "r1"],
      ["shape:b", "change", "r1"],
    ]);
  });

  it("null when the decided request is not a board change", () => {
    expect(
      proposedBoardState(stored("p", "place", { viewId: VIEW }), [update])
    ).toBeNull();
  });
});

/** A request with the reviewer's per-shape decisions on its envelope. */
const leaving = <T extends { data: Record<string, unknown> }>(
  row: T,
  ...refs: string[]
): T => ({
  ...row,
  data: {
    ...row.data,
    dispositions: Object.fromEntries(
      refs.map((ref) => [ref, { status: "reject" }])
    ),
  },
});

describe("proposalItemRefs: what the per-item doors may leave out", () => {
  it("a board change's shapes, by their ids", () => {
    expect(proposalItemRefs(update)).toEqual(["shape:a", "shape:b"]);
    expect(proposalItemRefs(removal)).toEqual(["shape:c"]);
  });

  it("a shape the change does not touch is not one (a stale or foreign id)", () => {
    expect(proposalItemRefs(update)).not.toContain("shape:c");
    expect(proposalItemRefs(update)).not.toContain("a");
  });

  it("an item pack keeps its own refs; a composite has none (unchecked)", () => {
    expect(
      proposalItemRefs({
        proposalType: "update_pack",
        targetType: "entity",
        data: { data: { schema: 1, batchId: "b", items: [{ ref: "e1" }] } },
      })
    ).toEqual(["e1"]);
    expect(
      proposalItemRefs({
        proposalType: "cleanup_pack",
        targetType: "pod_hygiene",
        data: { items: [{ ref: "c1" }, { ref: "c2" }] },
      })
    ).toEqual(["c1", "c2"]);
    expect(
      proposalItemRefs({
        proposalType: "create",
        targetType: "entity",
        data: { operations: [{ op: "create_entity" }] },
      })
    ).toEqual([]);
  });

  it("a placement is not a board change: no shape refs", () => {
    expect(
      proposalItemRefs(
        stored("p", "place", { viewId: VIEW, resources: [{ kind: "note" }] })
      )
    ).toEqual([]);
  });
});

describe("a shape left out (slice 2)", () => {
  it("is not drawn for its request; the rest of it is", () => {
    const state = proposedBoardState(leaving(update, "shape:a"));
    expect(state?.fields.map((f) => f.path)).toEqual(["shape:b"]);
  });

  it("every shape left out: the state draws none of it", () => {
    expect(proposedBoardState(leaving(removal, "shape:c"))?.fields).toEqual([]);
  });

  it("two requests on one board: leaving a shape out of one keeps the other's", () => {
    const alsoA = stored("r5", "update_shapes", {
      viewId: VIEW,
      update: [{ shapeId: "shape:a", x: 1 }],
    });
    const state = proposedBoardState(leaving(update, "shape:a"), [alsoA]);
    expect(state?.fields.map((f) => [f.path, f.requestId])).toEqual([
      ["shape:b", "r1"],
      ["shape:a", "r5"],
    ]);
  });

  it("a put-back shape (its disposition removed) is drawn again", () => {
    const back = { ...update, data: { ...update.data, dispositions: {} } };
    expect(proposedBoardState(back)?.fields.map((f) => f.path)).toEqual([
      "shape:a",
      "shape:b",
    ]);
  });

  it("the scorecard reads it as a partial approval, not an endorsement", () => {
    expect(isPartiallyApprovedData(leaving(update, "shape:a").data)).toBe(true);
    expect(isPartiallyApprovedData(update.data)).toBe(false);
  });

  it("its tally: kept N of M once the outcomes are recorded", () => {
    const approved = {
      ...leaving(update, "shape:a").data,
      outcomes: {
        "shape:a": { outcome: "skipped_by_reviewer", at: "t" },
        "shape:b": { outcome: "applied", at: "t" },
      },
    };
    const tally = tallyItemPack(approved, proposalItemRefs(update));
    expect([tally.applied, tally.total, tally.rejected]).toEqual([1, 2, 1]);
    expect(keptOfItems({ ...update, data: approved })).toEqual({
      kept: 1,
      of: 2,
    });
  });

  it("kept N of M is said only when approval recorded a shape left out", () => {
    // Approved whole (no outcomes), or left out but not yet approved.
    expect(keptOfItems(update)).toBeNull();
    expect(keptOfItems(leaving(update, "shape:a"))).toBeNull();
    // Not an item list at all.
    expect(
      keptOfItems(stored("p", "place", { viewId: VIEW, resources: [] }))
    ).toBeNull();
  });
});

describe("boardChangeItemsOf: ONE reading of a board change's shapes", () => {
  const messy = stored("r9", "update_shapes", {
    viewId: VIEW,
    update: [
      { shapeId: "shape:a", x: 10 },
      { shapeId: "shape:nothing" },
      { shapeId: "shape:a", x: 99 },
      { shapeId: "shape:b", w: -5 },
      { shapeId: "shape:c", props: { text: "Hi" } },
    ],
  });

  it("a patch-less entry is no item, a shape is named once (its first entry), what it cannot read is counted", () => {
    expect(boardChangeItemsOf("update_shapes", messy.data.data)).toEqual({
      action: "update_shapes",
      update: [
        { shapeId: "shape:a", x: 10 },
        { shapeId: "shape:c", props: { text: "Hi" } },
      ],
      unreadable: 1,
    });
    expect(
      boardChangeItemsOf("delete_shapes", {
        shapeIds: ["shape:c", "shape:c", "binding:x", 7, "shape:"],
      })
    ).toEqual({ action: "delete_shapes", remove: ["shape:c"], unreadable: 3 });
  });

  it("the doors' refs, the board's fields and kept N of M are exactly its shapes", () => {
    const items = boardChangeItemsOf("update_shapes", messy.data.data);
    const ids =
      items.action === "update_shapes"
        ? items.update.map((u) => u.shapeId)
        : [];
    expect(proposalItemRefs(messy)).toEqual(ids);
    expect(boardChangeOf(messy)?.fields.map((f) => f.path)).toEqual(ids);
    expect(
      keptOfItems({
        ...messy,
        data: {
          ...messy.data,
          outcomes: {
            "shape:a": { outcome: "applied", at: "2026-12-17T00:00:00.000Z" },
            "shape:c": {
              outcome: "skipped_by_reviewer",
              at: "2026-12-17T00:00:00.000Z",
            },
          },
        },
      })
    ).toEqual({ kept: 1, of: 2 });
  });
});

describe("duplicateShapeIds", () => {
  it("names each repeated id once, in order of first repeat", () => {
    expect(
      duplicateShapeIds(["shape:a", "shape:b", "shape:a", "shape:b", "shape:a"])
    ).toEqual(["shape:a", "shape:b"]);
  });
  it("is empty when every id is listed once", () => {
    expect(duplicateShapeIds(["shape:a", "shape:b"])).toEqual([]);
    expect(duplicateShapeIds([])).toEqual([]);
  });
});
