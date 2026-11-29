import { describe, expect, it } from "vitest";
import {
  ACCESS_AREAS,
  accessArea,
  accessLevelMark,
  areaLevelLabel,
  areaLevelOf,
  areaLevels,
  areaLevelsOfPermissions,
  areaOfSubject,
  ceilingRaiseFor,
  clipToCeiling,
  describeAccessChange,
  levelMapOf,
  raiseAreaLevels,
  setAreaLevel,
  setAreaLevels,
  type AccessSource,
} from "./access-areas.js";
import { AGENT_GRANT_CATALOG } from "./agent.js";
import { GRANT_SUBJECT_GROUPS } from "./sections.js";
import { resolveHolderAccess } from "./holder.js";

const KEY: AccessSource = { kind: "key", id: "k1", name: "claude-code@Mac" };
const LIMITS: AccessSource = { kind: "limits", id: "a1", name: "claude-code" };
const MAC: AccessSource = { kind: "computer", id: "m1", name: "Mac" };

const level = (perms: string[], id: Parameters<typeof accessArea>[0]) =>
  areaLevelOf(perms, accessArea(id));

describe("ACCESS_AREAS", () => {
  it("every subject an agent or key can be given sits in exactly one area", () => {
    for (const spec of AGENT_GRANT_CATALOG) {
      const homes = ACCESS_AREAS.filter((a) =>
        a.subjects.some((s) => s.subject === spec.subject)
      );
      expect(
        homes.map((h) => h.id),
        spec.subject
      ).toHaveLength(1);
    }
  });

  it("is the sections' groups in order, then Secrets", () => {
    expect(ACCESS_AREAS.map((a) => a.id)).toEqual([
      "records",
      "content",
      "work",
      "activity",
      "schema",
      "agents",
      "secrets",
    ]);
    for (const a of ACCESS_AREAS.filter((x) => x.id !== "secrets"))
      expect(a.label).toBe(
        GRANT_SUBJECT_GROUPS.find((g) => g.id === a.id)!.label
      );
    expect(accessArea("agents").label).toBe("Agents and tools");
    expect(areaOfSubject("vault")).toBe("secrets");
    expect(areaOfSubject("tool")).toBe("agents");
    expect(areaOfSubject("nope")).toBeNull();
  });

  it("folds approving into Full: Work's gate is proposal.approve, Records' are merge, archive, purge", () => {
    expect(accessArea("work").gates).toEqual(["proposal.approve"]);
    expect(accessArea("records").gates).toEqual([
      "entity.*.merge",
      "entity.*.archive",
      "entity.*.purge",
    ]);
  });
});

describe("level words and marks", () => {
  it("None / See / Change / Full come from the vocabulary, in French too", () => {
    expect(
      ["none", "see", "change", "full"].map((l) => areaLevelLabel(l as never))
    ).toEqual(["None", "See", "Change", "Full"]);
    expect(areaLevelLabel("see", "fr")).toBe("Voir");
    expect(areaLevelLabel("full", "fr")).toBe("Total");
  });

  it("a mark is a shape first; only Full is red; unread is never None", () => {
    expect(accessLevelMark("none")).toEqual({ glyph: "○", tone: "muted" });
    expect(accessLevelMark("see").glyph).toBe("◔");
    expect(accessLevelMark("change").glyph).toBe("◑");
    expect(accessLevelMark("full")).toEqual({ glyph: "●", tone: "danger" });
    expect(accessLevelMark("unread").glyph).toBe("◌");
    expect(accessLevelMark("unread")).not.toEqual(accessLevelMark("none"));
  });
});

describe("areaLevelOf", () => {
  it("reads see, change and full exactly, with partial for some kinds", () => {
    expect(level([], "records")).toEqual({ level: "none", partial: false });
    expect(level(["entity.read"], "records")).toEqual({
      level: "see",
      partial: true, // roles (facet) are not read
    });
    expect(level(["entity.read", "facet.read"], "records")).toEqual({
      level: "see",
      partial: false,
    });
    expect(level(["entity.note.read"], "records").level).toBe("see");
    expect(level(["entity.note.create"], "records")).toEqual({
      level: "change",
      partial: true,
    });
    expect(level(["entity", "facet"], "records")).toEqual({
      level: "change",
      partial: false,
    });
  });

  it("Full needs every delete AND every gate verb of the area", () => {
    expect(level(["entity", "facet"], "records").level).toBe("change");
    expect(
      level(
        [
          "entity",
          "facet",
          "entity.*.merge",
          "entity.*.archive",
          "entity.*.purge",
        ],
        "records"
      ).level
    ).toBe("full");
    expect(level(["*"], "secrets").level).toBe("full");
    expect(level(["vault"], "secrets").level).toBe("change");
  });

  it("an agent always reads: its limits never read as None", () => {
    expect(
      areaLevelOf([], accessArea("agents"), { alwaysAllowed: ["read"] }).level
    ).toBe("see");
  });

  it("an unparseable pattern grants nothing", () => {
    expect(level(["not a permission"], "records").level).toBe("none");
  });
});

describe("setAreaLevel", () => {
  it("replaces only the area's patterns, and reads back at the level set", () => {
    const start = ["entity.read", "document.read"];
    const next = setAreaLevel(start, "agents", "see");
    expect(next).toEqual(expect.arrayContaining(["agent.read", "tool.read"]));
    // Other areas are kept (in the canonical spelling: `entity.*.read`).
    expect(next).toEqual(
      expect.arrayContaining(["entity.*.read", "document.read"])
    );
    expect(areaLevelsOfPermissions(next)).toMatchObject({
      records: "see",
      content: "see",
      agents: "see",
    });
    for (const l of ["none", "see", "change", "full"] as const)
      expect(
        areaLevelOf(setAreaLevel(start, "work", l), accessArea("work")).level
      ).toBe(l);
  });

  it("from full access, narrows: every other area stays Full, never wider", () => {
    const next = setAreaLevel(["*"], "secrets", "none");
    expect(next).not.toContain("*");
    const levels = areaLevelsOfPermissions(next);
    expect(levels.secrets).toBe("none");
    expect(levels.records).toBe("full");
    expect(levels.agents).toBe("full");
  });

  it("setAreaLevels and raiseAreaLevels: a raise never lowers", () => {
    const p = setAreaLevels([], { records: "change", agents: "see" });
    expect(areaLevelsOfPermissions(p)).toMatchObject({
      records: "change",
      agents: "see",
      content: "none",
    });
    const raised = raiseAreaLevels(p, { records: "see", agents: "change" });
    expect(areaLevelsOfPermissions(raised)).toMatchObject({
      records: "change",
      agents: "change",
    });
  });
});

describe("areaLevels — the meet of its layers, each area with its source", () => {
  it("a key alone: each area from the key, places from its grant", () => {
    const areas = areaLevels({
      holder: "key",
      layers: [
        {
          source: KEY,
          scopes: [
            {
              permissions: ["entity.read", "facet.read"],
              workspaceIds: ["ws-a"],
            },
          ],
        },
      ],
    });
    const records = areas.find((a) => a.area === "records")!;
    expect(records).toMatchObject({
      level: "see",
      source: KEY,
      clippedBy: null,
    });
    expect(records.places).toEqual([{ kind: "spaces", ids: ["ws-a"] }]);
    const secrets = areas.find((a) => a.area === "secrets")!;
    expect(secrets).toMatchObject({ level: "none", source: null, places: [] });
  });

  it("the Mac case: the agent's limits and key allow See in Agents and tools; the Mac holds it at None", () => {
    const areas = areaLevels({
      holder: "agent",
      layers: [
        {
          source: LIMITS,
          scopes: [{ permissions: ["entity"] }],
          alwaysAllowed: ["read"],
        },
        {
          source: KEY,
          scopes: [{ permissions: ["entity", "agent.read", "tool.read"] }],
        },
      ],
      ceiling: { source: MAC, scopes: [{ permissions: ["entity", "facet"] }] },
    });
    const agents = areas.find((a) => a.area === "agents")!;
    expect(agents.level).toBe("none");
    expect(agents.source).toEqual(MAC);
    expect(agents.clippedBy).toEqual({ source: MAC, wanted: "see" });
    const records = areas.find((a) => a.area === "records")!;
    expect(records.level).toBe("change");
    expect(records.clippedBy).toBeNull();
  });

  it("the binding own layer is the source: limits that write less than the key", () => {
    const areas = areaLevels({
      holder: "agent",
      layers: [
        {
          source: LIMITS,
          scopes: [{ permissions: ["entity.read"] }],
          alwaysAllowed: ["read"],
        },
        { source: KEY, scopes: [{ permissions: ["entity"] }] },
      ],
    });
    expect(areas.find((a) => a.area === "records")).toMatchObject({
      level: "see",
      source: LIMITS,
    });
  });

  it("a layer with no scopes lets nothing through", () => {
    const areas = areaLevels({
      holder: "key",
      layers: [{ source: KEY, scopes: [] }],
    });
    expect(areas.every((a) => a.level === "none" && a.source === null)).toBe(
      true
    );
  });
});

describe("clipToCeiling", () => {
  it("cuts each scope to the computer's and names the areas it took", () => {
    const { effective, clipped } = clipToCeiling(
      [{ permissions: ["entity", "agent.read"], source: KEY }],
      [{ permissions: ["entity.read"] }],
      "agent"
    );
    expect(effective).toHaveLength(1);
    expect(effective[0]!.permissions).toEqual(["entity.read"]);
    expect(effective[0]!.source).toEqual(KEY);
    expect(clipped).toEqual(["records", "agents"]);
  });

  it("disjoint places share nothing", () => {
    const { effective } = clipToCeiling(
      [{ permissions: ["entity"], workspaceIds: ["ws-a"] }],
      [{ permissions: ["entity"], workspaceIds: ["ws-b"] }],
      "key"
    );
    expect(effective).toEqual([]);
  });
});

describe("describeAccessChange — the sentence above Save", () => {
  it("nothing changed says so", () => {
    expect(
      describeAccessChange({ records: "see" }, { records: "see" })
    ).toEqual([{ key: "none" }]);
  });

  it("gains and losses by level, the computer's limit, then the same key", () => {
    const lines = describeAccessChange(
      { records: "change", agents: "none", secrets: "see", work: "full" },
      { records: "change", agents: "see", secrets: "none", work: "change" },
      {
        ceilingRaise: { computer: MAC, levels: { agents: "see" } },
        sameKey: true,
      }
    );
    expect(lines).toEqual([
      { key: "addSee", areas: ["agents"] },
      { key: "loseFull", areas: ["work"] },
      { key: "loseSee", areas: ["secrets"] },
      { key: "ceiling", computer: MAC, level: "see", areas: ["agents"] },
      { key: "sameKey" },
    ]);
  });

  it("ceilingRaiseFor: only the areas the computer holds below the wanted level", () => {
    expect(
      ceilingRaiseFor(
        { agents: "see", records: "change" },
        { agents: "none", records: "full" }
      )
    ).toEqual({ agents: "see" });
  });

  it("levelMapOf fills every area, None by default", () => {
    const m = levelMapOf([{ area: "records", level: "see" }]);
    expect(m.records).toBe("see");
    expect(m.secrets).toBe("none");
  });
});

describe("resolveHolderAccess — areas and sources", () => {
  it("a key's lines and areas name the key", () => {
    const h = resolveHolderAccess({
      kind: "key",
      id: "k1",
      name: "claude-code@Mac",
      limits: {
        source: "grants",
        access: "granted",
        grants: [
          { permissions: ["entity.read"], workspaceIds: null, expiresAt: null },
        ],
      },
    });
    expect(h.lines.every((l) => l.source?.kind === "key")).toBe(true);
    expect(h.areas.find((a) => a.area === "records")).toMatchObject({
      level: "see",
      source: { kind: "key", id: "k1" },
    });
  });

  it("a computer and a device read as a key; a member's source is a role", () => {
    const grants = [
      { permissions: ["entity.read"], workspaceIds: null, expiresAt: null },
    ];
    const computer = resolveHolderAccess({
      kind: "computer",
      id: "m1",
      name: "Mac",
      limits: { source: "grants", access: "granted", grants },
    });
    expect(computer.posture).toBeNull();
    expect(computer.state).toBe("limited");
    const device = resolveHolderAccess({
      kind: "device",
      id: "m1",
      name: "Mac",
      limits: { source: "grants", access: "granted", grants },
      source: MAC,
    });
    expect(device.areas.find((a) => a.area === "records")?.source).toEqual(MAC);
    const member = resolveHolderAccess({
      kind: "member",
      id: "u1",
      name: "Léa",
      limits: {
        source: "grants",
        access: "granted",
        grants: [{ permissions: ["*"], expiresAt: null }],
      },
      source: { kind: "role", role: "admin", id: null, name: "Admin" },
    });
    expect(member.state).toBe("full");
    expect(member.areas.every((a) => a.source?.kind === "role")).toBe(true);
  });

  it("a hosted agent's computer narrows the sentence and clips the area", () => {
    const h = resolveHolderAccess({
      kind: "agent",
      id: "a1",
      name: "claude-code",
      limits: {
        source: "capabilities",
        capabilities: ["entity.create", "agent.update"],
      },
      ceiling: {
        source: MAC,
        grants: [
          {
            permissions: ["entity.read", "entity.create"],
            workspaceIds: null,
            expiresAt: null,
          },
        ],
      },
    });
    const agents = h.areas.find((a) => a.area === "agents")!;
    expect(agents.level).toBe("none");
    expect(agents.clippedBy).toEqual({ source: MAC, wanted: "change" });
    expect(h.tiers.change).not.toBeNull();
  });

  it("an ended holder touches nothing in every area", () => {
    const h = resolveHolderAccess({
      kind: "key",
      name: "old",
      limits: { source: "grants", access: "ended", grants: [] },
    });
    expect(h.state).toBe("ended");
    expect(h.areas.every((a) => a.level === "none")).toBe(true);
  });
});

describe("areaLevels — the level in each place", () => {
  it("names each place at the level the scopes reaching it give", () => {
    const areas = areaLevels({
      holder: "key",
      layers: [
        {
          source: KEY,
          scopes: [
            { permissions: ["entity", "facet"], workspaceIds: ["ws-a"] },
            { permissions: ["entity.read", "facet.read"] },
          ],
        },
      ],
    });
    const records = areas.find((a) => a.area === "records")!;
    expect(records.level).toBe("change");
    expect(records.placeLevels).toEqual([
      {
        place: { kind: "spaces", ids: ["ws-a"] },
        level: "change",
        partial: false,
      },
      { place: { kind: "unbounded" }, level: "see", partial: false },
    ]);
    // In step with `places`, and empty at None.
    expect(records.placeLevels!.map((p) => p.place)).toEqual(records.places);
    const secrets = areas.find((a) => a.area === "secrets")!;
    expect(secrets.placeLevels).toEqual([]);
  });

  it("two scopes on one place read as their union", () => {
    const areas = areaLevels({
      holder: "key",
      layers: [
        {
          source: KEY,
          scopes: [
            { permissions: ["entity.read"], workspaceIds: ["ws-a"] },
            { permissions: ["facet.read"], workspaceIds: ["ws-a"] },
          ],
        },
      ],
    });
    const records = areas.find((a) => a.area === "records")!;
    expect(records.placeLevels).toEqual([
      {
        place: { kind: "spaces", ids: ["ws-a"] },
        level: records.level,
        partial: records.partial,
      },
    ]);
    // Alone, entity.read is only some of Records; with facet.read, all of See.
    expect(records.level).toBe("see");
    expect(records.partial).toBe(false);
  });
});
