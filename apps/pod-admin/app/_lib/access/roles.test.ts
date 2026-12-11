import { describe, expect, it } from "vitest";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
  aiDefaultCapabilities,
  setAreaLevels,
  type GrantRole,
} from "@synap-core/types/grants";
import { createT } from "@synap-core/types/i18n";
import { ACCESS_CATALOGS } from "./copy";
import { andList, areaWord } from "./access-view";
import { ROLES_CATALOGS } from "./roles-copy";
import {
  agentsByRole,
  builtInRoles,
  exceptionCounts,
  isBuiltInRole,
  levelsSummary,
  memberRoleViews,
  nextRoleName,
  orderedRoles,
  roleHref,
  roleLevels,
  roleLine,
  roleName,
  roleNever,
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
  it("lead with Standard, the role every new agent starts with, under its product name", () => {
    const roles = builtInRoles();
    expect(roles.map((r) => r.id)).toEqual([
      AI_READ_PROPOSE_ROLE_ID,
      "read-only-site",
      "full-access",
    ]);
    expect(roles.map((r) => roleName(t, r))).toEqual([
      "Standard",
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
      "Reads everything and changes things. Never deletes or approves."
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

  it("never: the areas it does not reach, and deleting or approving where it is below Full", () => {
    const standard = roleLevels(builtInRoles()[0]!);
    const never = roleNever(t, standard, words);
    expect(never[0]).toBe("Delete or approve");
    expect(never).toContain("Secrets");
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

describe("who holds a role, where today's data proves it", () => {
  const roles = orderedRoles([stored({ id: "r1" })]);
  const agent = (id: string, capabilities: unknown) => ({
    id,
    name: id,
    agentMetadata: capabilities === undefined ? null : { capabilities },
  });

  it("an agent whose limits equal a role's permissions holds it; one changed away holds none", () => {
    const by = agentsByRole(
      [
        agent("a", aiDefaultCapabilities()),
        agent("b", ["document.update", "document.read"]),
        agent("c", ["entity.note.create"]),
        // No stored limits: unrestricted, which is Full access.
        agent("d", []),
      ],
      roles
    );
    expect(by.get(AI_READ_PROPOSE_ROLE_ID)?.map((a) => a.id)).toEqual(["a"]);
    expect(by.get("r1")?.map((a) => a.id)).toEqual(["b"]);
    expect(by.get("full-access")?.map((a) => a.id)).toEqual(["d"]);
    expect([...by.values()].flat().map((a) => a.id)).not.toContain("c");
  });

  it("matches by value, whatever the order the limits were stored in", () => {
    expect(roleOfAgent([...aiDefaultCapabilities()].reverse(), roles)?.id).toBe(
      AI_READ_PROPOSE_ROLE_ID
    );
  });

  it("people's roles come from their primary role, every role listed even when no one holds it", () => {
    const views = memberRoleViews([
      { id: "p1", name: "Ines", email: "i@x", primaryRole: "admin" },
      { id: "p2", name: "Lea", email: "l@x", primaryRole: "editor" },
      { id: "p3", name: "Marc", email: "m@x", primaryRole: "editor" },
    ]);
    expect(views.map((v) => [v.role, v.holders.map((h) => h.id)])).toEqual([
      ["owner", []],
      ["admin", ["p1"]],
      ["editor", ["p2", "p3"]],
      ["viewer", []],
    ]);
    expect(views[2]!.levels.secrets).toBe("none");
    expect(views[1]!.levels.secrets).toBe("full");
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
