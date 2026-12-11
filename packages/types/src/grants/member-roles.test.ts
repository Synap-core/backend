import { describe, expect, it } from "vitest";
import { areaLevelsOfPermissions } from "./access-areas.js";
import {
  MEMBER_ROLES,
  isMemberRole,
  memberRolePermissions,
} from "./member-roles.js";

describe("a person's role as access", () => {
  it("owner and admin hold everything; editor changes and viewer sees every area but Secrets", () => {
    expect(memberRolePermissions("owner")).toEqual(["*"]);
    expect(memberRolePermissions("admin")).toEqual(["*"]);
    expect(areaLevelsOfPermissions(memberRolePermissions("editor"))).toEqual({
      records: "change",
      content: "change",
      work: "change",
      // Activity offers no delete and no gate verb: changing it is all of it.
      activity: "full",
      schema: "change",
      agents: "change",
      secrets: "none",
    });
    expect(areaLevelsOfPermissions(memberRolePermissions("viewer"))).toEqual({
      records: "see",
      content: "see",
      work: "see",
      activity: "see",
      schema: "see",
      agents: "see",
      secrets: "none",
    });
  });

  it("an unknown role never widens: it reads as a viewer", () => {
    expect(memberRolePermissions("superuser")).toEqual(
      memberRolePermissions("viewer")
    );
  });

  it("lists the four roles, highest first", () => {
    expect(MEMBER_ROLES).toEqual(["owner", "admin", "editor", "viewer"]);
    expect(isMemberRole("editor")).toBe(true);
    expect(isMemberRole("member")).toBe(false);
  });
});
