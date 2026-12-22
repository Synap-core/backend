import { describe, it, expect } from "vitest";
import {
  PROPOSAL_STATUSES,
  STATUS_ATTENTION,
  isSessionBookkeeping,
  resolveProposalAttention,
  type ProposalAttention,
  type ProposalStatusValue,
} from "../attention.js";

/** An ordinary agent receipt — the shape `checkPermissionOrPropose` files. */
const ENTITY_RECEIPT = {
  proposalType: "entity.create",
  targetType: "entity",
};

describe("resolveProposalAttention — every status", () => {
  const EXPECTED: Record<ProposalStatusValue, ProposalAttention> = {
    pending: "decide",
    approval_failed: "decide",
    auto_approved: "notice",
    approved: "history",
    rejected: "history",
    reverted: "history",
    withdrawn: "history",
    expired: "history",
  };

  it.each(Object.entries(EXPECTED))("%s → %s", (status, attention) => {
    expect(resolveProposalAttention({ status, ...ENTITY_RECEIPT })).toBe(
      attention
    );
  });

  it("every stored status is classified, both directions", () => {
    // That PROPOSAL_STATUSES is exactly the DB enum is proven at compile time on
    // the database side (`packages/database/src/wire-parity/proposals.ts`:
    // the runtime const is `as const`, so its value set IS its literal type).
    const stored = [...PROPOSAL_STATUSES].sort();
    expect(Object.keys(STATUS_ATTENTION).sort()).toEqual(stored);
    // Non-vacuity: the table above covers the whole enum.
    expect(Object.keys(EXPECTED).sort()).toEqual(stored);
    expect(stored.length).toBeGreaterThanOrEqual(8);
  });

  it("an unknown status is never guessed into a bucket", () => {
    expect(resolveProposalAttention({ status: "validated" })).toBeNull();
    expect(
      resolveProposalAttention({ status: "some_future_status" })
    ).toBeNull();
    expect(resolveProposalAttention({ status: undefined })).toBeNull();
    expect(resolveProposalAttention({ status: null })).toBeNull();
    // Prototype keys are not statuses.
    expect(resolveProposalAttention({ status: "toString" })).toBeNull();
  });
});

describe("session bookkeeping — the discriminating pairs", () => {
  it("an auto-approved SESSION create is history; an ENTITY create is a notice", () => {
    expect(
      resolveProposalAttention({
        status: "auto_approved",
        proposalType: "focus_session.create",
        targetType: "focus_session",
      })
    ).toBe("history");
    expect(
      resolveProposalAttention({
        status: "auto_approved",
        proposalType: "entity.create",
        targetType: "entity",
      })
    ).toBe("notice");
  });

  it("reads both proposalType shapes: dotted receipt and bare verb", () => {
    for (const proposalType of [
      "focus_session.update",
      "update",
      "focus_session.create",
      "create",
    ]) {
      expect(
        resolveProposalAttention({
          status: "auto_approved",
          proposalType,
          targetType: "focus_session",
        })
      ).toBe("history");
    }
  });

  it("a session-targeted GATE is not bookkeeping — targetType alone is not enough", () => {
    for (const proposalType of [
      "playbook.stage_gate",
      "dev.plan_approval",
      "dev.deploy_approval",
      // Another kind's update, dotted, on a session target: not session bookkeeping.
      "entity.update",
    ]) {
      expect(
        isSessionBookkeeping({
          status: "auto_approved",
          proposalType,
          targetType: "focus_session",
        })
      ).toBe(false);
      expect(
        resolveProposalAttention({
          status: "auto_approved",
          proposalType,
          targetType: "focus_session",
        })
      ).toBe("notice");
    }
  });

  it("bookkeeping never demotes a DECISION — a pending session create is still decide", () => {
    expect(
      resolveProposalAttention({
        status: "pending",
        proposalType: "create",
        targetType: "focus_session",
      })
    ).toBe("decide");
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        proposalType: "focus_session.update",
        targetType: "focus_session",
      })
    ).toBe("decide");
  });

  it("an entity update verb on an entity target is not bookkeeping", () => {
    expect(
      isSessionBookkeeping({
        status: "auto_approved",
        proposalType: "update",
        targetType: "entity",
      })
    ).toBe(false);
  });
});

describe("resolveProposalAttention — a failed approval handed off (decision A1)", () => {
  const stamped = (owner: string) => ({
    failure: {
      errorClass: "missing_field",
      handling: {
        owner,
        why: owner === "person" ? "loop_cap" : "returned",
        at: "2026-12-03T10:00:00.000Z",
        errorId: "f-1",
        errorClass: "missing_field",
        returns: { missing_field: 1 },
      },
    },
  });

  it("the AI holds it: out of the person's decisions", () => {
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        data: stamped("ai"),
      })
    ).toBe("notice");
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        data: stamped("system"),
      })
    ).toBe("notice");
  });

  it("the person holds it, or nothing says: still a decision", () => {
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        data: stamped("person"),
      })
    ).toBe("decide");
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        data: { failure: { errorClass: "missing_field" } },
      })
    ).toBe("decide");
    expect(resolveProposalAttention({ status: "approval_failed" })).toBe(
      "decide"
    );
  });

  it("a malformed stamp never takes it out of the count", () => {
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        data: { failure: { handling: { owner: "ai" } } },
      })
    ).toBe("decide");
  });

  it("only a failed row reads the stamp", () => {
    expect(
      resolveProposalAttention({ status: "pending", data: stamped("ai") })
    ).toBe("decide");
  });
});

describe("resolveProposalAttention: failed approval handed back to an ended session", () => {
  const data = {
    failure: {
      handling: {
        owner: "ai",
        why: "returned",
        at: "2026-12-18T10:00:00.000Z",
        errorId: "e1",
        errorClass: "conflict",
        returns: { conflict: 1 },
      },
    },
  };
  it("is a notice while the session lives, a decision once it ended", () => {
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        data,
        sessionStatus: "active",
      })
    ).toBe("notice");
    expect(
      resolveProposalAttention({
        status: "approval_failed",
        data,
        sessionStatus: "closed",
      })
    ).toBe("decide");
  });
});
