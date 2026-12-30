import { describe, expect, it } from "vitest";
import { inviteRoleOptions, type PickerRole } from "./team-role-options";

const role = (
  id: string,
  systemKey: string | null,
  base: string | null = "viewer",
  forPeople = true
): PickerRole => ({ id, name: id, systemKey, base, forPeople });

describe("the roles an invite offers", () => {
  it("Member first (the default), then Viewer, Editor, Admin, then the pod's own roles by name; never Owner nor a role for keys", () => {
    const rows = [
      role("Zebra crew", null, "editor"),
      role("admin", "admin", "admin"),
      role("owner", "owner", "owner"),
      role("viewer", "viewer"),
      role("Agent reader", null, null, false),
      role("editor", "editor", "editor"),
      role("Accountant", null, "viewer"),
      role("member", "member"),
    ];
    expect(inviteRoleOptions(rows).map((r) => r.id)).toEqual([
      "member",
      "viewer",
      "editor",
      "admin",
      "Accountant",
      "Zebra crew",
    ]);
  });

  it("CONTROL: with no Member row, the first offer is Viewer", () => {
    expect(
      inviteRoleOptions([
        role("editor", "editor", "editor"),
        role("viewer", "viewer"),
      ])[0]!.id
    ).toBe("viewer");
  });
});
