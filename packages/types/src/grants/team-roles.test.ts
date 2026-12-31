import { describe, expect, it } from "vitest";
import { accessArea, areaLevelOf } from "./access-areas.js";
import { memberRolePermissions } from "./member-roles.js";
import {
  ANSWERED_ROLE_ACTS,
  APPROVE_ACT,
  INTERACTION_ROLE_ACTS,
  NO_ASK_ROLE_ACTS,
  ROLE_ACTS,
  answerWithin,
  baseOfSystemKey,
  defaultRoleAnswer,
  maxRoleAnswer,
  roleAnswer,
  seatRoleOfBase,
  stricterAnswer,
  VIEWER_NEVER_ACTS,
  systemKeyOfSeatRole,
  systemRoleActs,
  systemRolePermissions,
  teamRoleBase,
  describedPermissions,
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
    // "Viewer can only view": a viewer never deletes a record.
    expect(table.viewer!["record.delete"]).toBe("never");
    expect(table.editor!["record.change"]).toBe("goes_ahead");
    // A viewer asks first for everything it may not do outright, except that
    // it never interacts; every other base goes ahead for an interaction.
    for (const act of ROLE_ACTS)
      expect(table.viewer![act]).toBe(
        (INTERACTION_ROLE_ACTS as readonly string[]).includes(act) ||
          act === "proposal.approve" ||
          act === "record.change" ||
          act === "record.delete"
          ? "never"
          : "asks_first"
      );
    // Approving: the space's policy picks the seats, the act only narrows.
    for (const base of ["owner", "admin", "editor"] as const)
      expect(table[base]!["proposal.approve"]).toBe("goes_ahead");
    for (const base of ["owner", "admin", "editor"] as const)
      for (const act of INTERACTION_ROLE_ACTS)
        expect(table[base]![act]).toBe("goes_ahead");
    // The old table's "manage": owners and admins.
    expect(table.owner!["space.manage"]).toBe("goes_ahead");
    expect(table.admin!["space.manage"]).toBe("goes_ahead");
    expect(table.editor!["space.manage"]).toBe("asks_first");
    expect(table.admin!["record.change"]).toBe("goes_ahead");
  });

  it("a viewer never interacts, the Member row (on the Viewer base) goes ahead; a default never loosens", () => {
    expect(INTERACTION_ROLE_ACTS).toEqual([
      "message.post",
      "comment.create",
      "session.start",
      "ask.answer",
    ]);
    for (const act of INTERACTION_ROLE_ACTS) {
      expect(roleAnswer({ base: "viewer", acts: {} }, act)).toBe("never");
      const viewerRow = { base: "viewer" as const, systemKey: "viewer" };
      expect(
        roleAnswer({ ...viewerRow, acts: systemRoleActs("viewer") }, act)
      ).toBe("never");
      expect(
        roleAnswer(
          {
            base: baseOfSystemKey("member"),
            systemKey: "member",
            acts: systemRoleActs("member"),
          },
          act
        )
      ).toBe("goes_ahead");
    }
    expect(systemRoleActs("member")).toEqual({
      "message.post": "goes_ahead",
      "comment.create": "goes_ahead",
      "session.start": "goes_ahead",
      "ask.answer": "goes_ahead",
    });
    expect(systemRoleActs("editor")).toEqual({ "record.delete": "asks_first" });
    for (const key of ["owner", "admin", "viewer"] as const)
      expect(systemRoleActs(key)).toEqual({});
    // Member asks first to change or delete a record; its base never does.
    for (const act of ["record.change", "record.delete"] as const)
      expect(
        roleAnswer({ base: "viewer", acts: {}, systemKey: "member" }, act)
      ).toBe("asks_first");
    expect(
      roleAnswer(
        { base: "viewer", acts: systemRoleActs("member") },
        "record.delete"
      )
    ).toBe("never");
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

  it("a role on Viewer never changes or deletes a record, whatever is stored", () => {
    const viewer = (said: "never" | "asks_first" | "goes_ahead") => ({
      base: "viewer" as const,
      acts: { "record.change": said },
    });
    expect(roleAnswer(viewer("goes_ahead"), "record.change")).toBe("never");
    expect(roleAnswer(viewer("asks_first"), "record.change")).toBe("never");
    expect(VIEWER_NEVER_ACTS).toEqual([
      "record.change",
      "record.delete",
      "proposal.approve",
    ]);
    // CONTROL: a viewer base still asks first for what it is not barred from.
    expect(roleAnswer(viewer("goes_ahead"), "space.manage")).toBe("asks_first");
    expect(roleAnswer(viewer("never"), "record.change")).toBe("never");
    // An Admin told to go ahead does.
    expect(
      roleAnswer(
        { base: "admin", acts: { "record.delete": "goes_ahead" } },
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

  it("a role never answers looser than its base can carry: stored data is clamped", () => {
    // A viewer base never changes or deletes a record, asks first for any
    // other record act at most, goes ahead for interaction.
    expect(maxRoleAnswer("viewer", "record.delete")).toBe("never");
    expect(maxRoleAnswer("viewer", "record.change")).toBe("never");
    expect(maxRoleAnswer("viewer", "record.restore")).toBe("asks_first");
    expect(maxRoleAnswer("viewer", "message.post")).toBe("goes_ahead");
    for (const base of ["owner", "admin", "editor"] as const)
      for (const act of ROLE_ACTS)
        expect(maxRoleAnswer(base, act)).toBe("goes_ahead");
    expect(
      roleAnswer(
        { base: "viewer", acts: { "record.delete": "goes_ahead" } },
        "record.delete"
      )
    ).toBe("never");
    // Below the max it is the role's own; the interaction acts keep their go-ahead.
    expect(
      roleAnswer(
        { base: "viewer", acts: { "record.delete": "never" } },
        "record.delete"
      )
    ).toBe("never");
    expect(
      roleAnswer(
        { base: "viewer", acts: { "comment.create": "goes_ahead" } },
        "comment.create"
      )
    ).toBe("goes_ahead");
    // An editor base may be let delete without asking (the owner's choice).
    expect(
      roleAnswer(
        { base: "editor", acts: { "record.delete": "goes_ahead" } },
        "record.delete"
      )
    ).toBe("goes_ahead");
  });

  it("answers order from the strictest", () => {
    expect(answerWithin("never", "asks_first")).toBe(true);
    expect(answerWithin("goes_ahead", "asks_first")).toBe(false);
    expect(answerWithin("asks_first", "asks_first")).toBe(true);
    expect(stricterAnswer("goes_ahead", "asks_first")).toBe("asks_first");
    expect(stricterAnswer("never", "asks_first")).toBe("never");
  });

  it("only acts a check reads may be answered today", () => {
    expect(ANSWERED_ROLE_ACTS).toEqual([
      "record.change",
      "record.delete",
      "message.post",
      "comment.create",
      "session.start",
      "ask.answer",
      "proposal.approve",
      "space.manage",
    ]);
  });

  it("approving is yes or no: a viewer base is at most never, asks_first is no answer", () => {
    expect(NO_ASK_ROLE_ACTS).toEqual([...INTERACTION_ROLE_ACTS, APPROVE_ACT]);
    expect(maxRoleAnswer("viewer", "proposal.approve")).toBe("never");
    expect(maxRoleAnswer("editor", "proposal.approve")).toBe("goes_ahead");
    expect(
      roleAnswer(
        { base: "viewer", acts: { "proposal.approve": "goes_ahead" } },
        "proposal.approve"
      )
    ).toBe("never");
  });
});

describe("what a role reads as in an area", () => {
  const content = (permissions: string[]) =>
    areaLevelOf(
      describedPermissions({ permissions, base: "editor" }),
      accessArea("content")
    );
  const seen = ["document.read", "view.read"];

  it("everything it says of the area: that level", () => {
    expect(content([...seen, "relation.read", "library.read"])).toEqual({
      level: "see",
      partial: false,
    });
  });

  it("links it says nothing of stay its base's: Change, only some", () => {
    expect(content(seen)).toEqual({ level: "change", partial: true });
  });

  it("nothing said of the area: its base's level", () => {
    expect(content(["entity.task.read"])).toEqual({
      level: "change",
      partial: false,
    });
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
    // The nearest seat wins, each read in the words of its place: a pod
    // member is the Member row, a space viewer the Viewer row.
    expect(systemKeyOfSeatRole("viewer", "space")).toBe("viewer");
    expect(systemKeyOfSeatRole("viewer", "project")).toBe("viewer");
    expect(systemKeyOfSeatRole("member", "space")).toBe("viewer");
    expect(baseOfSystemKey("member")).toBe("viewer");
    expect(baseOfSystemKey("owner")).toBe("owner");
  });
});
