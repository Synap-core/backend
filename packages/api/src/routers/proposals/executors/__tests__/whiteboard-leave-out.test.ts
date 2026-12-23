/**
 * A board change decided shape by shape (plan b24e4f1a, Track 1 slice 2):
 * a shape the reviewer left out (`proposals.rejectItem`, ref = the shape id)
 * is taken out BEFORE the one board write, the kept ones land together, and
 * each shape's outcome is recorded (`applied` / `skipped_by_reviewer`).
 * Approved whole, the write and the row are exactly as before (no outcomes).
 * Every shape left out: no write, approved with no effect.
 *
 * The shapes left out are read from the row HELD for the approval, never from
 * the row as the approval loaded it: a `rejectItem` that landed in between
 * counts. The shapes are read the doors' way (`proposalItemRefs`).
 *
 * The executor runs for real; the board write (`applyShapeChanges`), the
 * approver floor, the held row, the outcomes write and the status flip are
 * stubbed: the api suite has no realtime server and no Postgres here (the
 * hold itself, a door that comes during the write: the pglite twin).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { proposalItemRefs } from "@synap-core/types/whiteboard";

const writes: Array<{ update?: unknown[]; remove?: unknown[] }> = [];
const floors: string[] = [];
const outcomesWritten: Array<Record<string, { outcome: string }>> = [];
const flips: string[] = [];
/** The hold's statements, in order: the shared apply lock must come first. */
const holdOrder: string[] = [];
/** The row as the approval's hold reads it; null = as the approval loaded it. */
const held: { row: { status: string; data: unknown } | null } = { row: null };
let loaded: { status: string; data: unknown } | null = null;

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const tx = {
    execute: async () => {
      holdOrder.push("advisory-lock");
      return { rows: [] };
    },
    select: () => ({
      from: () => ({
        where: () => ({
          for: async (mode: string) => {
            if (mode !== "update") throw new Error(`not held: ${mode}`);
            holdOrder.push("row-hold");
            return [held.row ?? loaded];
          },
        }),
      }),
    }),
  };
  return {
    ...actual,
    db: { transaction: async (fn: (t: unknown) => unknown) => fn(tx) },
    transitionProposal: () => ({
      returning: async () => {
        flips.push("approved");
        return [{ id: "p-1" }];
      },
    }),
  };
});

vi.mock("../../../../services/whiteboards/place-on-board.js", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../services/whiteboards/place-on-board.js")
    >();
  return {
    ...actual,
    resolveBoardForApprover: async (viewId: string) => {
      floors.push(viewId);
      return { roomId: "room", documentId: "doc" };
    },
    applyShapeChanges: async (input: {
      update?: unknown[];
      remove?: unknown[];
    }) => {
      writes.push({ update: input.update, remove: input.remove });
      return { target: "live", shapeIds: [] };
    },
  };
});

vi.mock("../../../../services/proposals/item-pack.js", async (orig) => ({
  ...(await orig<
    typeof import("../../../../services/proposals/item-pack.js")
  >()),
  recordItemOutcomes: async (
    _id: string,
    outcomes: Record<string, { outcome: string }>
  ) => {
    outcomesWritten.push(outcomes);
  },
}));

import { proposalExecRegistry } from "../../execution-registry.js";
import type { ProposalExecutorArgs } from "../../execution-registry.js";
import { registerWhiteboardExecutors } from "../whiteboard.js";

registerWhiteboardExecutors();

const VIEW = "11111111-1111-4111-8111-111111111111";

function dispositionsOf(leftOut: string[]) {
  return leftOut.length > 0
    ? {
        dispositions: Object.fromEntries(
          leftOut.map((ref) => [ref, { status: "reject" }])
        ),
      }
    : {};
}

function args(
  proposalType: "update_shapes" | "delete_shapes",
  inner: Record<string, unknown>,
  leftOut: string[] = []
): ProposalExecutorArgs {
  const a = {
    proposal: {
      id: "p-1",
      targetType: "whiteboard",
      targetId: "doc",
      proposalType,
      workspaceId: "ws-1",
      sessionId: null,
      projectId: null,
      agentUserId: "agent-1",
      subjectUserId: "human-1",
      sourceMessageId: null,
      data: {
        targetType: "whiteboard",
        changeType: proposalType,
        data: inner,
        ...dispositionsOf(leftOut),
      },
    },
    payload: null,
    userId: "human-1",
    input: { proposalId: "p-1" },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: {
      db: null,
      emitProposalReviewed: () => {},
      reportProposalOutcome: () => {},
    } as unknown as ProposalExecutorArgs["deps"],
  } as ProposalExecutorArgs;
  loaded = { status: "pending", data: a.proposal.data };
  return a;
}

function run(key: string, a: ProposalExecutorArgs) {
  const ex = proposalExecRegistry.resolveExact(key);
  if (!ex) throw new Error(`executor not registered: ${key}`);
  return ex.execute(a);
}

const UPDATE = {
  viewId: VIEW,
  update: [
    { shapeId: "shape:a", x: 10, y: 20 },
    { shapeId: "shape:b", w: 300 },
    { shapeId: "shape:gone", x: 1 },
  ],
};
const REMOVE = { viewId: VIEW, shapeIds: ["shape:a", "shape:b"] };

beforeEach(() => {
  writes.length = 0;
  floors.length = 0;
  outcomesWritten.length = 0;
  flips.length = 0;
  holdOrder.length = 0;
  held.row = null;
  loaded = null;
});

describe("whiteboard/update_shapes: a shape left out", () => {
  it("approved whole: every shape in the one write, no outcomes written", async () => {
    const result = await run(
      "whiteboard/update_shapes",
      args("update_shapes", UPDATE)
    );
    expect(writes).toHaveLength(1);
    expect(
      (writes[0]!.update as Array<{ shapeId: string }>).map((u) => u.shapeId)
    ).toEqual(["shape:a", "shape:b", "shape:gone"]);
    expect(outcomesWritten).toEqual([]);
    expect(flips).toEqual(["approved"]);
    expect(result).toEqual({ success: true });
  });

  it("takes the shared apply lock BEFORE the row hold (the order that keeps item-pack approvals and doors deadlock-free)", async () => {
    await run("whiteboard/update_shapes", args("update_shapes", UPDATE));
    expect(holdOrder).toEqual(["advisory-lock", "row-hold"]);
  });

  it("a left-out shape is not written; the kept ones land in ONE write", async () => {
    await run(
      "whiteboard/update_shapes",
      args("update_shapes", UPDATE, ["shape:b"])
    );
    expect(writes).toHaveLength(1);
    expect(
      (writes[0]!.update as Array<{ shapeId: string }>).map((u) => u.shapeId)
    ).toEqual(["shape:a", "shape:gone"]);
    expect(flips).toEqual(["approved"]);
  });

  it("records each shape's outcome, the left-out one skipped_by_reviewer", async () => {
    await run(
      "whiteboard/update_shapes",
      args("update_shapes", UPDATE, ["shape:b"])
    );
    expect(outcomesWritten).toHaveLength(1);
    const o = outcomesWritten[0]!;
    expect(
      Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.outcome]))
    ).toEqual({
      "shape:a": "applied",
      "shape:b": "skipped_by_reviewer",
      "shape:gone": "applied",
    });
  });

  it("a stale shape left out is never sent, so it cannot refuse the rest", async () => {
    await run(
      "whiteboard/update_shapes",
      args("update_shapes", UPDATE, ["shape:gone"])
    );
    expect(
      (writes[0]!.update as Array<{ shapeId: string }>).map((u) => u.shapeId)
    ).toEqual(["shape:a", "shape:b"]);
  });

  it("a disposition for a shape the change does not touch changes nothing", async () => {
    await run(
      "whiteboard/update_shapes",
      args("update_shapes", UPDATE, ["shape:elsewhere"])
    );
    expect(writes[0]!.update).toHaveLength(3);
    expect(outcomesWritten).toEqual([]);
  });

  it("every shape left out: no write, the approver's floor still held, approved with no effect", async () => {
    const result = await run(
      "whiteboard/update_shapes",
      args("update_shapes", UPDATE, ["shape:a", "shape:b", "shape:gone"])
    );
    expect(writes).toEqual([]);
    expect(floors).toEqual([VIEW]);
    expect(flips).toEqual(["approved"]);
    expect(result).toMatchObject({
      success: true,
      effect: { applied: "none" },
    });
    expect(Object.values(outcomesWritten[0]!).map((v) => v.outcome)).toEqual([
      "skipped_by_reviewer",
      "skipped_by_reviewer",
      "skipped_by_reviewer",
    ]);
  });
});

describe("whiteboard/delete_shapes: a shape left out", () => {
  it("approved whole: every shape removed, no outcomes written", async () => {
    await run("whiteboard/delete_shapes", args("delete_shapes", REMOVE));
    expect(writes[0]!.remove).toEqual(["shape:a", "shape:b"]);
    expect(outcomesWritten).toEqual([]);
  });

  it("a left-out shape is kept on the board", async () => {
    await run(
      "whiteboard/delete_shapes",
      args("delete_shapes", REMOVE, ["shape:a"])
    );
    expect(writes[0]!.remove).toEqual(["shape:b"]);
    expect(
      Object.fromEntries(
        Object.entries(outcomesWritten[0]!).map(([k, v]) => [k, v.outcome])
      )
    ).toEqual({ "shape:a": "skipped_by_reviewer", "shape:b": "applied" });
  });
});

describe("a shape left out WHILE the approval runs", () => {
  it("a rejectItem that landed after the approval loaded the row is honoured: the shape is not written", async () => {
    const a = args("update_shapes", UPDATE);
    // The approval loaded the row with nothing left out; the reviewer then
    // left shape:b out (`rejectItem`, committed) before the row was held.
    held.row = {
      status: "pending",
      data: {
        ...(a.proposal.data as Record<string, unknown>),
        ...dispositionsOf(["shape:b"]),
      },
    };
    await run("whiteboard/update_shapes", a);
    expect(
      (writes[0]!.update as Array<{ shapeId: string }>).map((u) => u.shapeId)
    ).toEqual(["shape:a", "shape:gone"]);
    expect(
      Object.fromEntries(
        Object.entries(outcomesWritten[0]!).map(([k, v]) => [k, v.outcome])
      )
    ).toEqual({
      "shape:a": "applied",
      "shape:b": "skipped_by_reviewer",
      "shape:gone": "applied",
    });
    expect(flips).toEqual(["approved"]);
  });

  it("a restoreItem that landed meanwhile puts the shape back in the write", async () => {
    const a = args("delete_shapes", REMOVE, ["shape:a"]);
    held.row = {
      status: "pending",
      data: {
        ...(a.proposal.data as Record<string, unknown>),
        dispositions: {},
      },
    };
    await run("whiteboard/delete_shapes", a);
    expect(writes[0]!.remove).toEqual(["shape:a", "shape:b"]);
    expect(outcomesWritten).toEqual([]);
  });

  it("decided meanwhile: nothing is written; approved already reads as such, anything else is refused", async () => {
    const a = args("update_shapes", UPDATE);
    held.row = { status: "approved", data: a.proposal.data };
    await expect(run("whiteboard/update_shapes", a)).resolves.toEqual({
      success: true,
      alreadyApproved: true,
    });
    held.row = { status: "rejected", data: a.proposal.data };
    await expect(run("whiteboard/update_shapes", a)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(writes).toEqual([]);
    expect(flips).toEqual([]);
  });
});

describe("one reading of a board change's shapes (the doors' and approval's)", () => {
  const MESSY = {
    viewId: VIEW,
    update: [
      { shapeId: "shape:a", x: 10 },
      { shapeId: "shape:nothing" },
      { shapeId: "shape:a", x: 99 },
      { shapeId: "shape:b", w: 300 },
    ],
  };

  it("approval writes exactly the shapes the doors may leave out: a patch-less entry is none, a shape once", async () => {
    const a = args("update_shapes", MESSY);
    await run("whiteboard/update_shapes", a);
    const written = writes[0]!.update as Array<{ shapeId: string; x?: number }>;
    expect(written.map((u) => u.shapeId)).toEqual(["shape:a", "shape:b"]);
    expect(written.map((u) => u.shapeId)).toEqual(proposalItemRefs(a.proposal));
    // The first entry of a shape is the one the board drew for the reviewer.
    expect(written[0]!.x).toBe(10);
  });

  it("kept N of M matches what was written: outcomes name every ref and only those", async () => {
    const a = args("update_shapes", MESSY, ["shape:b"]);
    await run("whiteboard/update_shapes", a);
    expect(Object.keys(outcomesWritten[0]!)).toEqual(
      proposalItemRefs(a.proposal)
    );
  });

  it("an entry it cannot read refuses the approval, nothing written", async () => {
    await expect(
      run(
        "whiteboard/update_shapes",
        args("update_shapes", {
          viewId: VIEW,
          update: [
            { shapeId: "shape:a", x: 1 },
            { shapeId: "shape:b", w: -5 },
          ],
        })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      run(
        "whiteboard/delete_shapes",
        args("delete_shapes", { viewId: VIEW, shapeIds: ["shape:a", 7] })
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toEqual([]);
    expect(flips).toEqual([]);
  });
});
