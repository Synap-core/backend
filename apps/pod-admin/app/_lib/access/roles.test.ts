import { describe, expect, it } from "vitest";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
  setAreaLevels,
  type GrantRole,
} from "@synap-core/types/grants";
import { createT } from "@synap-core/types/i18n";
import { ACCESS_CATALOGS } from "./copy";
import { andList, areaWord } from "./access-view";
import { ROLES_CATALOGS } from "./roles-copy";
import {
  heldRoleLabel,
  heldRoles,
  holdersByRole,
  holdersCountLabel,
  builtInRoles,
  exceptionCounts,
  isBuiltInRole,
  levelsSummary,
  nextRoleName,
  orderedRoles,
  podRoleViews,
  spaceRoleViews,
  roleHref,
  roleLevels,
  roleLine,
  roleName,
  roleChangesAnything,
  roleNever,
  roleWhere,
  roleOfAgent,
} from "./roles";

const t = createT("en", ROLES_CATALOGS);
const ta = createT("en", ACCESS_CATALOGS);
const words = {
  area: (id: Parameters<typeof areaWord>[1]) => areaWord(ta, id),
  and: (items: string[]) => andList(ta, items),
};

const stored = (over: Partial<GrantRole> & { id: string }): GrantRole => ({
  name: "Content writer",
  description: "",
  grant: { permissions: ["document.read", "document.update"] },
  stored: true,
  ...over,
});

describe("the built-in roles", () => {
  it("lead with Normal, the role every new agent starts with, under its product name", () => {
    const roles = builtInRoles();
    expect(roles.map((r) => r.id)).toEqual([
      AI_READ_PROPOSE_ROLE_ID,
      "agent-read-suggest",
      "read-only-site",
      "full-access",
    ]);
    expect(roles.map((r) => roleName(t, r))).toEqual([
      "Normal",
      "Read & suggest",
      "Read-only site",
      "Full access",
    ]);
    // Every preset the pod has is listed: a new one joins by existing.
    expect(roles).toHaveLength(GRANT_PRESETS.length);
    // Never the preset's system name.
    expect(roles.map((r) => roleName(t, r))).not.toContain(
      "AI — read & propose"
    );
  });

  it("are fixed; a stored role, even one carrying a preset's id, is custom", () => {
    expect(isBuiltInRole(builtInRoles()[0]!)).toBe(true);
    expect(isBuiltInRole(stored({ id: "full-access" }))).toBe(false);
    // A stored role keeps its own name, as written.
    expect(roleName(t, stored({ id: "full-access", name: "Mine" }))).toBe(
      "Mine"
    );
  });

  it("say in one line what they allow; a custom role says its description, else its levels", () => {
    const standard = builtInRoles()[0]!;
    expect(roleLine(t, standard, words)).toBe(
      "Reads everything and changes things, deletes with Undo. Never purges or approves."
    );
    expect(
      roleLine(t, stored({ id: "r1", description: "Brand posts" }), words)
    ).toBe("Brand posts");
    expect(roleLine(t, stored({ id: "r1" }), words)).toBe("Changes Content");
  });
});

describe("what a role allows and never allows", () => {
  it("words its levels highest first and leaves None out", () => {
    const perms = setAreaLevels([], {
      records: "full",
      content: "change",
      work: "change",
      activity: "see",
    });
    expect(
      levelsSummary(t, roleLevels({ grant: { permissions: perms } }), words)
    ).toBe("Everything in Records · Changes Content and Work · Sees Activity");
    expect(
      levelsSummary(t, roleLevels({ grant: { permissions: ["*"] } }), words)
    ).toBe("Everything");
    expect(
      levelsSummary(t, roleLevels({ grant: { permissions: [] } }), words)
    ).toBe("Allows nothing yet");
  });

  it("never: deleting or approving where it is below Full, never an area its None row already says", () => {
    const standard = roleLevels(builtInRoles()[0]!);
    const never = roleNever(t, standard, words);
    // Standard reaches no Secrets: that is its None row, not a Never chip.
    expect(standard.secrets).toBe("none");
    expect(never).toEqual(["Delete or approve"]);
    // Full access never refuses anything.
    expect(
      roleNever(t, roleLevels({ grant: { permissions: ["*"] } }), words)
    ).toEqual([]);
    // Full in one area, Change in another: only the second is named.
    const mixed = roleLevels({
      grant: {
        permissions: setAreaLevels([], { records: "full", content: "change" }),
      },
    });
    expect(roleNever(t, mixed, words)[0]).toBe("Delete or approve in Content");
  });
});

describe("where a role applies (read through parsePlace, never by hand)", () => {
  const and = words.and;
  const names = (id: string) => ({ ws1: "Brand", ws2: "Sillage" })[id];
  const grant = (over: object) => ({ permissions: ["entity.read"], ...over });
  it("says Everywhere with no chip for a role with no space", () => {
    expect(roleWhere(t, and, grant({ workspaceIds: null }), names)).toEqual({
      words: "Everywhere",
      chip: null,
    });
    expect(roleWhere(t, and, grant({}), names).chip).toBeNull();
  });
  it("names its spaces and marks the header when it is limited", () => {
    expect(roleWhere(t, and, grant({ workspaceIds: ["ws1"] }), names)).toEqual({
      words: "Brand",
      chip: "Brand only",
    });
    expect(
      roleWhere(t, and, grant({ workspaceIds: ["ws1", "ws2"] }), names).words
    ).toBe("Brand and Sillage");
  });
  it("counts spaces whose names it cannot read, never shows an id", () => {
    const r = roleWhere(t, and, grant({ workspaceIds: ["ws1", "ws9"] }), names);
    expect(r.words).toBe("2 spaces");
    expect(r.chip).not.toContain("ws9");
  });
  it("counts a role's projects", () => {
    expect(
      roleWhere(t, and, grant({ projectIds: ["p1", "p2"] }), names).words
    ).toBe("2 projects");
  });
});

describe("whether a role changes anything", () => {
  it("a read-only role has no writes (its page draws no Writes line); Standard does", () => {
    const byId = (id: string) => builtInRoles().find((r) => r.id === id)!;
    expect(roleChangesAnything(roleLevels(byId("read-only-site")))).toBe(false);
    expect(roleChangesAnything(roleLevels(byId(AI_READ_PROPOSE_ROLE_ID)))).toBe(
      true
    );
  });
});

describe("who holds a role", () => {
  const roles = orderedRoles([stored({ id: "r1" })]);

  const holds = { match: "value" as const, state: "holds" as const };
  const given = { match: "lineage" as const, state: "holds" as const };
  const READ = [
    {
      roleId: AI_READ_PROPOSE_ROLE_ID,
      match: "value" as const,
      holders: [
        { kind: "agent" as const, id: "a1", name: "Claude Code", ...holds },
        { kind: "key" as const, id: "k1", name: "CI", ...holds },
      ],
    },
    {
      roleId: "r1",
      match: "lineage" as const,
      holders: [
        { kind: "agent" as const, id: "a2", name: "Muse", ...given },
        // Listed twice: the first role read (built-in first) is kept.
        { kind: "agent" as const, id: "a1", name: "Claude Code", ...given },
      ],
    },
  ];

  it("an agent's role is the pod's answer, never a match made here", () => {
    expect(roleOfAgent(READ, "a1")).toEqual({
      roleId: AI_READ_PROPOSE_ROLE_ID,
      match: "value",
      state: "holds",
    });
    expect(roleOfAgent(READ, "a2")).toEqual({
      roleId: "r1",
      match: "lineage",
      state: "holds",
    });
    // An agent the read does not list holds no role (custom).
    expect(roleOfAgent(READ, "a9")).toBeUndefined();
    // A key with the same id is not the agent.
    expect(heldRoles(READ).get("key:k1")?.roleId).toBe(AI_READ_PROPOSE_ROLE_ID);
    expect(roleOfAgent(READ, "k1")).toBeUndefined();
  });

  it("names a built-in role plainly (a value match is how it is held); Same access as only for a custom one", () => {
    const standard = roles.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!;
    expect(heldRoleLabel(t, roleOfAgent(READ, "a1")!, standard)).toBe("Normal");
    const writer = roles.find((r) => r.id === "r1")!;
    // Made from it: its name.
    expect(heldRoleLabel(t, roleOfAgent(READ, "a2")!, writer)).toBe(
      "Content writer"
    );
    // Only the same access as a custom role: said so, never its name alone.
    expect(
      heldRoleLabel(t, { roleId: "r1", match: "value", state: "holds" }, writer)
    ).toBe("Same access as Content writer");
  });

  // T2 "honest holders" (founder decision D1, 22 Dec 2026): a role it was
  // given keeps its name once it has moved, said with how; never "Custom".
  // Reverting the state branches in `heldRoleLabel` reads "Normal" for both.
  it("a holder that moved from its role keeps the name, with how: customised or narrowed", () => {
    const normal = roles.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!;
    const writer = roles.find((r) => r.id === "r1")!;
    const moved = (state: "customised" | "narrowed") =>
      heldRoles([
        {
          roleId: AI_READ_PROPOSE_ROLE_ID,
          match: "lineage",
          holders: [
            { kind: "agent", id: "a1", name: null, match: "lineage", state },
          ],
        },
      ]).get("agent:a1")!;
    expect(moved("customised")).toEqual({
      roleId: AI_READ_PROPOSE_ROLE_ID,
      match: "lineage",
      state: "customised",
    });
    expect(heldRoleLabel(t, moved("customised"), normal)).toBe(
      "Normal · customised"
    );
    expect(heldRoleLabel(t, moved("narrowed"), normal)).toBe(
      "Normal · narrowed"
    );
    expect(
      heldRoleLabel(
        t,
        { roleId: "r1", match: "lineage", state: "customised" },
        writer
      )
    ).toBe("Content writer · customised");
    const tfr = createT("fr", ROLES_CATALOGS);
    expect(heldRoleLabel(tfr, moved("narrowed"), normal)).toBe(
      "Normal · restreint"
    );
    expect(heldRoleLabel(tfr, moved("customised"), normal)).toBe(
      "Normal · personnalisé"
    );
  });

  it("reads the pod's holders by role, and counts them by kind in one order", () => {
    const by = holdersByRole([
      {
        roleId: AI_READ_PROPOSE_ROLE_ID,
        match: "value" as const,
        holders: [
          { kind: "key" as const, id: "k1", name: "CI", ...holds },
          { kind: "agent" as const, id: "a1", name: "Claude Code", ...holds },
          { kind: "agent" as const, id: "a2", name: "Hermes", ...holds },
        ],
      },
    ]);
    const standard = by.get(AI_READ_PROPOSE_ROLE_ID)!;
    expect(standard.match).toBe("value");
    expect(holdersCountLabel(t, standard.holders)).toBe("2 agents · 1 key");
    expect(holdersCountLabel(t, [])).toBe("");
    // A role the read does not name holds no one.
    expect(by.get("r1")).toBeUndefined();
  });

  it("lists people under their pod role, never a space's role", () => {
    const person = (
      id: string,
      role: { source: string; role: string } | null
    ) => ({ id, name: id, role });
    const views = podRoleViews([
      person("ines", { source: "pod", role: "admin" }),
      person("lea", { source: "pod", role: "member" }),
      // A role in one space is not a pod role.
      person("marc", { source: "space", role: "owner" }),
      person("nobody", null),
    ]);
    expect(views.map((v) => [v.role, v.holders.map((h) => h.id)])).toEqual([
      ["owner", []],
      ["admin", ["ines"]],
      ["member", ["lea"]],
    ]);
    expect(views[1]!.levels?.secrets).toBe("full");
    // A member's access comes from their spaces: no one set of levels.
    expect(views[2]!.levels).toBeNull();
  });

  it("says what each role in a space allows", () => {
    const views = spaceRoleViews();
    expect(views.map((v) => v.role)).toEqual([
      "owner",
      "admin",
      "editor",
      "viewer",
    ]);
    expect(views[2]!.levels.secrets).toBe("none");
  });
});

describe("a new role and its page", () => {
  it("takes the first free name", () => {
    expect(nextRoleName(t, [])).toBe("New role");
    expect(nextRoleName(t, ["New role"])).toBe("New role 2");
    expect(nextRoleName(t, ["New role", "New role 2"])).toBe("New role 3");
  });

  it("opens at its own address under Roles", () => {
    expect(roleHref(AI_READ_PROPOSE_ROLE_ID)).toBe(
      "/permissions/roles/agent-read-propose"
    );
  });
});

describe("exceptions, counted", () => {
  it("reads each row as Never, Asks first or Goes ahead by the list's own rule", () => {
    expect(
      exceptionCounts([
        { verdict: "deny" },
        { verdict: "propose" },
        { verdict: "auto" },
        { verdict: "auto" },
        // An unknown verdict asks first, as the list draws it.
        { verdict: "weird" },
      ])
    ).toEqual({ never: 1, ask: 2, auto: 2 });
  });
});
