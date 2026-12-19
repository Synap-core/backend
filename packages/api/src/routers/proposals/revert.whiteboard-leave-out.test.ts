/**
 * Undo after a board change decided shape by shape (plan b24e4f1a, Track 1
 * slice 2): a board change records no before-state, so the pod cannot take
 * it back, approved whole or with a shape left out. The decided line
 * ("Approved by you") therefore offers no Undo in either case
 * (`decidedLine`: Undo only while `revertable === true`): leaving a shape
 * out does not make a change look undoable that is not.
 */

import { describe, expect, it } from "vitest";
import { revertableForRow } from "./revert.js";

const row = (
  proposalType: "update_shapes" | "delete_shapes",
  status: string,
  extra: Record<string, unknown> = {}
) => ({
  status,
  targetType: "whiteboard",
  targetId: "22222222-2222-4222-8222-222222222222",
  proposalType,
  data: {
    targetType: "whiteboard",
    changeType: proposalType,
    data: {
      viewId: "11111111-1111-4111-8111-111111111111",
      shapeIds: ["shape:a", "shape:b"],
      update: [{ shapeId: "shape:a", x: 1 }],
    },
    ...extra,
  },
});

const PARTIAL = {
  dispositions: { "shape:b": { status: "reject" } },
  outcomes: {
    "shape:a": { outcome: "applied", at: "2026-12-17T00:00:00.000Z" },
    "shape:b": {
      outcome: "skipped_by_reviewer",
      at: "2026-12-17T00:00:00.000Z",
    },
  },
};

describe("a board change's Undo, with a shape left out", () => {
  for (const type of ["update_shapes", "delete_shapes"] as const) {
    it(`${type}: not revertable approved whole, nor with a shape left out`, () => {
      expect(revertableForRow(row(type, "approved"))).toBe(false);
      expect(revertableForRow(row(type, "approved", PARTIAL))).toBe(false);
    });

    it(`${type}: pending, it reads not undoable with or without a shape left out`, () => {
      expect(revertableForRow(row(type, "pending"))).toBe(false);
      expect(revertableForRow(row(type, "pending", PARTIAL))).toBe(false);
    });
  }
});
