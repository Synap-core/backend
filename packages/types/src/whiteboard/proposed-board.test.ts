/**
 * A pending board change read as the board's cell draws it
 * (`boardChangeOf` / `proposedBoardState`): one field per shape, the patch
 * as `after`, a removal as `remove`; a placement, another kind or an
 * unreadable payload is not one; every request waiting on the same board is
 * carried, each field named by its request.
 */
import { describe, expect, it } from "vitest";
import { boardChangeOf, proposedBoardState } from "./proposed-board.js";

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
