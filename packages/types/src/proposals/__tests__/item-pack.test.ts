import { describe, it, expect } from "vitest";
import {
  DELETE_PACK_SCHEMA,
  hasAppliedItems,
  outcomesAfterRestore,
  readDeletePack,
  readItemPackRefs,
  removedByDeletePack,
  readUpdatePackItems,
  tallyItemPack,
} from "../item-pack.js";

const item = (ref: string) => ({
  ref,
  id: ref,
  subject: { kind: "note", name: ref },
  patch: { title: "x" },
  before: { title: ref },
});

/** An update pack as the gate stores it: inside the request-shaped envelope. */
const stored = {
  changeType: "update_pack",
  data: { schema: 1, batchId: "b", items: [item("a"), item("b"), { ref: 3 }] },
  dispositions: { b: { status: "reject" } },
  outcomes: {
    a: { outcome: "applied", at: "2026-10-13T00:00:00Z" },
    b: { outcome: "skipped_by_reviewer", at: "2026-10-13T00:00:00Z" },
  },
};

describe("item pack model", () => {
  it("reads an update pack's items from the envelope and counts what it cannot read", () => {
    const read = readUpdatePackItems(stored);
    expect(read.batchId).toBe("b");
    expect(read.items.map((i) => i.ref)).toEqual(["a", "b"]);
    expect(read.unreadable).toBe(1);
  });

  it("names the refs a per-item door may act on — cleanup (top level) and update (nested)", () => {
    expect(readItemPackRefs(stored)).toEqual(["a", "b"]);
    expect(readItemPackRefs({ items: [{ ref: "close_session:1" }] })).toEqual([
      "close_session:1",
    ]);
    // A plain proposal whose nested data has items is not a pack.
    expect(readItemPackRefs({ data: { items: [{ ref: "x" }] } })).toEqual([]);
    // A join's kept writes are its items.
    expect(
      readItemPackRefs({ deferredWrites: [{ ref: "dw1" }, { ref: "dw2" }] })
    ).toEqual(["dw1", "dw2"]);
  });

  it("tallies rejected, to-apply and recorded outcomes", () => {
    expect(tallyItemPack(stored, ["a", "b"])).toEqual({
      total: 2,
      rejected: 1,
      toApply: 1,
      applied: 1,
      refused: 0,
    });
  });
});

describe("a removal of many records", () => {
  const AT = "2026-12-29T00:00:00.000Z";
  const removal = {
    changeType: "delete_pack",
    data: {
      schema: DELETE_PACK_SCHEMA,
      batchId: "b",
      filedAt: AT,
      total: 3,
      kinds: [{ kind: "note", count: 3 }],
      items: [{ ref: "a", name: "A", kind: "note" }, { ref: "b" }, { ref: 3 }],
    },
    outcomes: {
      a: { outcome: "applied", at: AT },
      b: { outcome: "refused", reason: "changed", at: AT },
    },
  };

  it("is read from the envelope, its records left out one by one, and never as an update pack", () => {
    // The counts are its records', never the stored ones, while it has them.
    expect(readDeletePack(removal)).toMatchObject({
      total: 2,
      kinds: [
        { kind: null, count: 1 },
        { kind: "note", count: 1 },
      ],
      items: [
        { ref: "a", name: "A", kind: "note" },
        { ref: "b", name: null, kind: null },
      ],
      unreadable: 1,
    });
    const { items: _left, ...lean } = removal.data;
    expect(readDeletePack(lean)).toMatchObject({
      total: 3,
      kinds: [{ kind: "note", count: 3 }],
    });
    expect(readItemPackRefs(removal)).toEqual(["a", "b"]);
    expect(readUpdatePackItems(removal).batchId).toBeNull();
    expect(readDeletePack(stored)).toBeNull();
  });

  it("undo takes exactly what was removed; put back to review it starts afresh", () => {
    expect(removedByDeletePack(removal)).toEqual([{ id: "a", at: AT }]);
    const undone = outcomesAfterRestore(removal, {
      restored: ["a"],
      userId: "u",
      reopen: false,
    });
    expect(undone.a).toMatchObject({
      outcome: "reverted",
      appliedAt: AT,
      revertedBy: "u",
    });
    expect(undone.b).toEqual(removal.outcomes.b);
    // One purged since cannot come back: Undo is not offered for it for ever.
    const purged = {
      ...removal,
      outcomes: outcomesAfterRestore(removal, {
        restored: [],
        lost: ["a"],
        userId: "u",
        reopen: false,
      }),
    };
    expect(removedByDeletePack(purged)).toEqual([]);
    expect(hasAppliedItems(purged)).toBe(false);
    expect(
      outcomesAfterRestore(removal, {
        restored: ["a"],
        userId: "u",
        reopen: true,
      })
    ).toEqual({});
  });
});
