import { describe, expect, it } from "vitest";
import { memberRolePermissions } from "./member-roles.js";
import {
  ANSWERED_ROLE_ACTS,
  ROLE_ACTS,
  answerWithin,
  baseOfSystemKey,
  defaultRoleAnswer,
  roleAnswer,
  seatRoleOfBase,
  systemKeyOfSeatRole,
  systemRolePermissions,
  teamRoleBase,
} from "./team-roles.js";

describe("a team role's base: the lowest member role whose permissions cover it", () => {
  it("each system row's permissions derive its own base (Member sits on Viewer)", () => {
    expect(teamRoleBase(memberRolePermissions("viewer"))).toBe("viewer");
    expect(teamRoleBase(memberRolePermissions("member"))).toBe("viewer");
    expect(teamRoleBase(memberRolePermissions("editor"))).toBe("editor");
    expect(teamRoleBase(memberRolePermissions("admin"))).toBe("admin");
    expect(teamRoleBase(memberRolePermissions("owner"))).toBe("admin");
  });

  it("a role that only reads sits on Viewer; one that changes a kind on Editor", () => {
    expect(teamRoleBase(["entity.job.read", "entity.client.read"])).toBe(
      "viewer"
    );
    expect(
      teamRoleBase([
        "entity.job.read",
        "entity.job.create",
        "entity.job.update",
      ])
    ).toBe("editor");
    expect(teamRoleBase([])).toBe("viewer");
  });

  it("deleting a record sits on Editor, which asks first for it: a copy of Editor stays an Editor", () => {
    expect(teamRoleBase(["entity.job.delete"])).toBe("editor");
    expect(teamRoleBase(systemRolePermissions("editor"))).toBe("editor");
    expect(systemRolePermissions("editor")).toEqual([
      ...memberRolePermissions("editor"),
      "entity.*.delete",
    ]);
    expect(systemRolePermissions("viewer")).toEqual(
      memberRolePermissions("viewer")
    );
  });

  it("anything else Editor lacks sits on Admin; never on Owner", () => {
    expect(teamRoleBase(["document.delete"])).toBe("admin");
    expect(teamRoleBase(["secret.read"])).toBe("admin");
    expect(teamRoleBase(["*"])).toBe("admin");
  });
});

describe("what a role answers", () => {
  it("the defaults are what the role checks did before (pinned: never looser by a release)", () => {
    const table = Object.fromEntries(
      (["owner", "admin", "editor", "viewer"] as const).map((base) => [
        base,
        Object.fromEntries(
          ROLE_ACTS.map((act) => [act, defaultRoleAnswer(base, act)])
        ),
      ])
    );
    expect(table.owner!["record.delete"]).toBe("goes_ahead");
    expect(table.admin!["record.delete"]).toBe("asks_first");
    expect(table.editor!["record.delete"]).toBe("asks_first");
    expect(table.viewer!["record.delete"]).toBe("asks_first");
    expect(table.editor!["record.change"]).toBe("goes_ahead");
    expect(new Set(Object.values(table.viewer!))).toEqual(
      new Set(["asks_first"])
    );
  });

  it("a role's own answer wins over its base's; an act it does not name takes the base's", () => {
    const role = {
      base: "editor" as const,
      acts: { "record.delete": "never" as const },
    };
    expect(roleAnswer(role, "record.delete")).toBe("never");
    expect(roleAnswer(role, "record.change")).toBe("goes_ahead");
    expect(roleAnswer({ base: "editor", acts: {} }, "record.delete")).toBe(
      "asks_first"
    );
  });

  it("an owner is never limited, whatever is stored", () => {
    expect(
      roleAnswer(
        {
          base: "owner",
          systemKey: "owner",
          acts: { "record.delete": "never" },
        },
        "record.delete"
      )
    ).toBe("goes_ahead");
  });

  it("a stored word that is no answer reads as never", () => {
    expect(
      roleAnswer(
        { base: "editor", acts: { "record.delete": "yes" as never } },
        "record.delete"
      )
    ).toBe("never");
  });

  it("answers order from the strictest", () => {
    expect(answerWithin("never", "asks_first")).toBe(true);
    expect(answerWithin("goes_ahead", "asks_first")).toBe(false);
    expect(answerWithin("asks_first", "asks_first")).toBe(true);
  });

  it("only acts a check reads may be answered today", () => {
    expect(ANSWERED_ROLE_ACTS).toEqual(["record.delete"]);
  });
});

describe("seats and system rows", () => {
  it("a base is written into the seat's role in the words of its place", () => {
    expect(seatRoleOfBase("editor", "space")).toBe("editor");
    expect(seatRoleOfBase("admin", "space")).toBe("admin");
    expect(seatRoleOfBase("admin", "project")).toBeNull();
    expect(seatRoleOfBase("viewer", "project")).toBe("viewer");
    expect(seatRoleOfBase("editor", "pod")).toBe("member");
    expect(seatRoleOfBase("admin", "pod")).toBe("admin");
  });

  it("a seat that points nowhere holds the system row of its role; an unknown role is Viewer", () => {
    expect(systemKeyOfSeatRole("member", "pod")).toBe("member");
    expect(systemKeyOfSeatRole("editor", "space")).toBe("editor");
    expect(systemKeyOfSeatRole("guest", "project")).toBe("viewer");
    expect(systemKeyOfSeatRole("superuser", "space")).toBe("viewer");
    expect(baseOfSystemKey("member")).toBe("viewer");
    expect(baseOfSystemKey("owner")).toBe("owner");
  });
});
