/**
 * The seat's team role narrows `mayApprove`'s seat rung through
 * `proposal.approve`, and never widens it.
 */
import { describe, expect, it } from "vitest";
import { APPROVE_ACT, mayApprove } from "./who-may-approve.js";

const base = {
  rung: "policy",
  policy: "any_editor",
  inSpace: true,
  ownsIt: false,
  viewerIsPodAdmin: false,
} as const;

describe("a team role narrows the seat rung, never widens it", () => {
  it("the act is the one in the role vocabulary", () => {
    expect(APPROVE_ACT).toBe("proposal.approve");
  });

  it("an editor admitted by any_editor stays admitted with no answer or goes ahead", () => {
    expect(mayApprove({ ...base, seat: { role: "editor" } })).toBe("seat");
    expect(
      mayApprove({ ...base, seat: { role: "editor", roleApproves: true } })
    ).toBe("seat");
  });

  it("a role that says never takes the seat out", () => {
    expect(
      mayApprove({ ...base, seat: { role: "editor", roleApproves: false } })
    ).toBeNull();
  });

  it("a role cannot widen: a viewer seat stays out whatever its role says", () => {
    expect(
      mayApprove({ ...base, seat: { role: "viewer", roleApproves: true } })
    ).toBeNull();
  });

  it("the narrowing is the seat's only: owning it or being a pod admin still admits", () => {
    expect(
      mayApprove({
        ...base,
        seat: { role: "editor", roleApproves: false },
        viewerIsPodAdmin: true,
      })
    ).toBe("pod-admin-role");
  });
});
