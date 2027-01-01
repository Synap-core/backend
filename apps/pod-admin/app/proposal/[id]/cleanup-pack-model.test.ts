/**
 * The cleanup pack review's ONE derivation (`cleanup-pack-model.ts`): each
 * item's decision, mark and door, read from the pod's own doors. The rules
 * a reviewer must be able to trust, each pinned:
 *   - "keep it as it is" (`accepted`) is not "leave out", and neither applies;
 *   - an item only a person's approval applies is marked;
 *   - Undo is offered only on an applied item whose action has an undo;
 *   - a pack whose items cannot be read is a FAILED read, never empty.
 */
import { describe, expect, it } from "vitest";
import { describeCleanupAction } from "@synap-core/types/pod-hygiene";
import { humanizeToken } from "@synap-core/types/vocabulary";
import {
  PACK_ROWS_SHOWN,
  decisionWrite,
  deriveCleanupPackReview,
  isCleanupPack,
  rowOutcomeState,
  shownGroups,
} from "./cleanup-pack-model";
import {
  PACK_IDS,
  kindItem,
  linkItem,
  mergeItem,
  packData,
  sessionItem,
  widenItem,
} from "./cleanup-pack-fixture";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const AT = "2026-12-01T00:00:00.000Z";

const derive = (data: unknown, status = "pending") =>
  deriveCleanupPackReview({ status, data }, NOW);

const rowOf = (review: ReturnType<typeof derive>, ref: string) => {
  const row = review.rows.find((r) => r.ref === ref);
  if (!row) throw new Error(`no row ${ref}`);
  return row;
};

describe("isCleanupPack", () => {
  it("is the exact pair the pod files a pack with", () => {
    expect(
      isCleanupPack({ targetType: "pod_hygiene", proposalType: "cleanup_pack" })
    ).toBe(true);
    expect(
      isCleanupPack({ targetType: "entity", proposalType: "cleanup_pack" })
    ).toBe(false);
    expect(
      isCleanupPack({ targetType: "pod_hygiene", proposalType: "update_pack" })
    ).toBe(false);
  });
});

describe("each item's decision while the pack waits", () => {
  const data = packData([mergeItem, widenItem, kindItem], {
    dispositions: {
      [widenItem.ref]: { status: "reject" },
      [kindItem.ref]: { status: "reject", reasonCode: "accepted" },
    },
  });

  it("reads apply, leave out and keep as it is from the dispositions", () => {
    const review = derive(data);
    expect(rowOf(review, mergeItem.ref).decision).toBe("apply");
    expect(rowOf(review, widenItem.ref).decision).toBe("leave_out");
    expect(rowOf(review, kindItem.ref).decision).toBe("keep");
  });

  it("counts what approving applies: neither a left-out nor a kept item", () => {
    const review = derive(data);
    expect(review).toMatchObject({
      decidable: true,
      applied: false,
      total: 3,
      leftOut: 1,
      kept: 1,
      willApply: 1,
      readFailed: false,
    });
  });

  it("marks the item only a person's approval applies, and no other", () => {
    const review = derive(data);
    expect(rowOf(review, widenItem.ref).humanOnly).toBe(true);
    expect(rowOf(review, mergeItem.ref).humanOnly).toBe(false);
    expect(rowOf(review, kindItem.ref).humanOnly).toBe(false);
  });

  it("says why: the caption ends with the analysis claim, the facts keep unmeasured as null", () => {
    const row = rowOf(derive(data), mergeItem.ref);
    expect(row.reasonLine).toBe(
      "Duplicate of Acme Corp · Same email and website"
    );
    expect(row.origin).toBe("analysis");
    expect(row.facts).toEqual([
      { key: "shared_email", label: humanizeToken("shared_email"), value: 1 },
      { key: "open_deals", label: humanizeToken("open_deals"), value: null },
    ]);
  });

  it("opens the subject through the one door; a kind has no page here", () => {
    const review = derive(data);
    expect(rowOf(review, mergeItem.ref).href).toBe(
      `/open/entity/${PACK_IDS.LOSER}`
    );
    expect(rowOf(review, kindItem.ref).href).toBeNull();
  });

  it("groups by action, headed by the one heading door", () => {
    const review = derive(
      packData([sessionItem(1), mergeItem, sessionItem(2)])
    );
    expect(review.groups.map((g) => [g.action, g.heading])).toEqual([
      ["close_session", describeCleanupAction("close_session", 2)],
      ["merge_entities", describeCleanupAction("merge_entities", 1)],
    ]);
  });
});

describe("a change of decision calls the pod's per-item door", () => {
  it.each([
    ["apply", "leave_out", { door: "rejectItem" }],
    ["apply", "keep", { door: "rejectItem", reasonCode: "accepted" }],
    ["leave_out", "keep", { door: "rejectItem", reasonCode: "accepted" }],
    ["keep", "leave_out", { door: "rejectItem" }],
    ["leave_out", "apply", { door: "restoreItem" }],
    ["keep", "apply", { door: "restoreItem" }],
    ["apply", "apply", null],
  ] as const)("%s → %s", (from, to, write) => {
    expect(decisionWrite(from, to)).toEqual(write);
  });
});

describe("once the pack was applied", () => {
  const outcomes = {
    [mergeItem.ref]: { outcome: "applied", at: AT },
    [kindItem.ref]: { outcome: "applied", at: AT },
    [widenItem.ref]: {
      outcome: "refused",
      reason: "Only a person's approval can apply this",
      at: AT,
    },
  };
  const data = packData([mergeItem, widenItem, kindItem], { outcomes });

  it("offers Undo on an applied item whose action has an undo, and no other", () => {
    const review = derive(data, "approved");
    expect(review.applied).toBe(true);
    expect(rowOf(review, mergeItem.ref).canUndo).toBe(true);
    // Applied, but a retired kind has no undo door.
    expect(rowOf(review, kindItem.ref).canUndo).toBe(false);
    // Refused: nothing to undo.
    expect(rowOf(review, widenItem.ref).canUndo).toBe(false);
  });

  it("an auto-approved pack is applied too", () => {
    expect(rowOf(derive(data, "auto_approved"), mergeItem.ref).canUndo).toBe(
      true
    );
  });

  it("an item being undone, or undone, offers no second Undo", () => {
    for (const outcome of ["reverting", "reverted"]) {
      const review = derive(
        packData([mergeItem], {
          outcomes: { [mergeItem.ref]: { outcome, at: AT, appliedAt: AT } },
        }),
        "approved"
      );
      const row = rowOf(review, mergeItem.ref);
      expect(row.canUndo).toBe(false);
      expect(rowOutcomeState(row)).toBe(outcome);
    }
  });

  it("a pack that was not applied offers no Undo, whatever its rows say", () => {
    for (const status of ["pending", "rejected", "approval_failed"]) {
      expect(rowOf(derive(data, status), mergeItem.ref).canUndo).toBe(false);
    }
  });

  it("a left-out item with no outcome reads skipped; an applied one with none is still applying", () => {
    const review = derive(
      packData([mergeItem, kindItem], {
        dispositions: { [kindItem.ref]: { status: "reject" } },
      }),
      "approved"
    );
    expect(rowOutcomeState(rowOf(review, kindItem.ref))).toBe(
      "skipped_by_reviewer"
    );
    expect(rowOutcomeState(rowOf(review, mergeItem.ref))).toBeNull();
  });
});

describe("unreadable is not empty", () => {
  it("a pack whose every item fails to read is a failed read, counted", () => {
    const review = derive(packData([{ ref: "x", action: "merge_entities" }]));
    expect(review.readFailed).toBe(true);
    expect(review.unreadable).toBe(1);
    expect(review.total).toBe(0);
  });

  it("a pack with no items array is a failed read", () => {
    expect(derive({ schema: 3 }).readFailed).toBe(true);
    expect(derive(null).readFailed).toBe(true);
  });

  it("one unreadable item beside readable ones is counted, the rest read", () => {
    const review = derive(packData([mergeItem, { broken: true }]));
    expect(review.readFailed).toBe(false);
    expect(review.unreadable).toBe(1);
    expect(review.total).toBe(1);
  });
});

describe("shownGroups", () => {
  it("caps the rows across groups, in group order", () => {
    const review = derive(
      packData([
        ...Array.from({ length: 4 }, (_, i) => sessionItem(i + 1)),
        mergeItem,
        kindItem,
      ])
    );
    const shown = shownGroups(review.groups, PACK_ROWS_SHOWN);
    expect(shown.flatMap((g) => g.rows).length).toBe(PACK_ROWS_SHOWN);
    // Group order is the pack's action order (CLEANUP_PACK_ACTIONS), not the
    // items' order: retire_profile (v2) is drawn before merge_entities (v3).
    expect(shown.map((g) => [g.action, g.rows.length])).toEqual([
      ["close_session", 4],
      ["retire_profile", 1],
    ]);
  });
});

describe("a link item reads as a link", () => {
  it("carries its verb, its target as a door and its doubt; the caption is the claim only", () => {
    const item = linkItem(1);
    const row = rowOf(derive(packData([item])), item.ref);
    expect(row.link).toEqual({
      verb: humanizeToken("relates_to"),
      target: {
        id: "99999999-9999-4999-8999-000000000001",
        name: "Target 1",
        href: expect.stringContaining("99999999-9999-4999-8999-000000000001"),
      },
      doubtful: false,
    });
    // The line says the verb and the target: the caption says them no more.
    expect(row.reasonLine).toBe("Quote 1: the note is about the target");
  });

  it("marks an unconfirmed link doubtful and says so in words", () => {
    const item = linkItem(2, "inconclusive");
    const row = rowOf(derive(packData([item])), item.ref);
    expect(row.link?.doubtful).toBe(true);
    expect(row.reasonLine).toBe(
      "not confirmed: Quote 2: the note is about the target"
    );
  });

  it("gives every other action no link and keeps its caption", () => {
    const row = rowOf(derive(packData([mergeItem])), mergeItem.ref);
    expect(row.link).toBeNull();
    expect(row.reasonLine).toContain("Duplicate of Acme Corp");
  });
});
