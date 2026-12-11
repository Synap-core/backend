import { describe, it, expect } from "vitest";
import { MEMBER_ROLES } from "../grants/member-roles.js";
import { resolveMemberRoleLabel } from "./index.js";

describe("resolveMemberRoleLabel — a person's role, one word everywhere", () => {
  it("names every member role in English and French", () => {
    expect(MEMBER_ROLES.map((r) => resolveMemberRoleLabel(r))).toEqual([
      "Owner",
      "Admin",
      "Editor",
      "Viewer",
    ]);
    expect(MEMBER_ROLES.map((r) => resolveMemberRoleLabel(r, "fr"))).toEqual([
      "Propriétaire",
      "Admin",
      "Éditeur",
      "Lecteur",
    ]);
  });

  it("humanizes a role it does not know, never leaks the token", () => {
    expect(resolveMemberRoleLabel("pod_admin")).toBe("Pod admin");
    // An inherited object key is not a role either.
    expect(resolveMemberRoleLabel("constructor")).toBe("Constructor");
  });
});
