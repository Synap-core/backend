/**
 * A pod admin acts on a person's account only when that person does not
 * outrank them (`accountsAbove`, `assertAccountNotAbove`). On a managed pod
 * the operator is an admin and the client is the owner: the operator must
 * never delete, reset or strip the owner's account.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPodAdmins } = vi.hoisted(() => ({ mockPodAdmins: vi.fn() }));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  podAdmins: mockPodAdmins,
}));

import { accountsAbove, assertAccountNotAbove } from "./workspace-role.js";

const ROLES = new Map([
  ["owner-1", "owner"],
  ["admin-1", "admin"],
  ["admin-2", "admin"],
]);

describe("accountsAbove", () => {
  it("an admin is below the owner, level with an admin, above a member", () => {
    expect(
      accountsAbove(ROLES, "admin-1", ["owner-1", "admin-2", "member-1"])
    ).toEqual(["owner-1"]);
  });

  it("the owner has no one above them", () => {
    expect(
      accountsAbove(ROLES, "owner-1", ["admin-1", "admin-2", "member-1"])
    ).toEqual([]);
  });

  it("a person absent from the roles (not a pod admin) is below every admin", () => {
    expect(accountsAbove(ROLES, "member-1", ["admin-1", "owner-1"])).toEqual([
      "admin-1",
      "owner-1",
    ]);
  });
});

describe("assertAccountNotAbove", () => {
  beforeEach(() => {
    mockPodAdmins.mockReset().mockResolvedValue({
      admins: [...ROLES].map(([userId, role]) => ({ userId, role })),
    });
  });

  it("refuses an admin acting on the owner's account", async () => {
    await expect(
      assertAccountNotAbove("admin-1", "owner-1")
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets the owner act on an admin, and an admin on another admin", async () => {
    await expect(
      assertAccountNotAbove("owner-1", "admin-1")
    ).resolves.toBeUndefined();
    await expect(
      assertAccountNotAbove("admin-1", "admin-2")
    ).resolves.toBeUndefined();
    // The roles were really read (non-vacuity).
    expect(mockPodAdmins).toHaveBeenCalledTimes(2);
  });

  it("a FAILED role read throws, never reads as 'not above'", async () => {
    mockPodAdmins.mockRejectedValue(new Error("connection terminated"));
    await expect(assertAccountNotAbove("admin-1", "owner-1")).rejects.toThrow(
      "connection terminated"
    );
  });
});
