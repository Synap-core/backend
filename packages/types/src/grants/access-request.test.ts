import { describe, expect, it } from "vitest";
import {
  REQUEST_PERMISSIONS_MAX,
  accessRequestTitleKey,
  grantsWithPermissions,
  levelsAbove,
  missingPermissions,
  normalizeRequestPermissions,
  permissionLevel,
  requestLines,
  requestPermissionsKey,
  requestedAreaLevels,
} from "./access-request.js";

describe("normalizeRequestPermissions", () => {
  it("keeps valid patterns, sorted and deduplicated, a covered one dropped", () => {
    expect(
      normalizeRequestPermissions([
        " tool.read ",
        "agent.read",
        "agent.read",
        "entity.note.read",
        "entity.read",
      ])
      // Spelled canonically (`entity.read` reads `entity.*.read`).
    ).toEqual(["agent.read", "entity.*.read", "tool.read"]);
  });

  it("never carries full access or an invalid pattern", () => {
    expect(
      normalizeRequestPermissions(["*", "", "not a pattern!", "agent.read"])
    ).toEqual(["agent.read"]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: 60 }, (_, i) => `entity.k${i}.read`);
    expect(normalizeRequestPermissions(many)).toHaveLength(
      REQUEST_PERMISSIONS_MAX
    );
  });

  it("one set, one key, whatever the order", () => {
    expect(requestPermissionsKey(["tool.read", "agent.read"])).toBe(
      requestPermissionsKey(["agent.read", "tool.read", "agent.read"])
    );
  });
});

describe("lines and levels", () => {
  it("a read needs See, a write Change, a delete or a gate verb Full", () => {
    expect(permissionLevel("agent.read")).toBe("see");
    expect(permissionLevel("document.update")).toBe("change");
    expect(permissionLevel("entity.note.delete")).toBe("full");
    expect(permissionLevel("proposal.approve")).toBe("full");
  });

  it("the Mac's two refusals are two lines in one area", () => {
    const lines = requestLines(["tool.read", "agent.read"]);
    expect(lines.map((l) => [l.permission, l.area, l.level])).toEqual([
      ["agent.read", "agents", "see"],
      ["tool.read", "agents", "see"],
    ]);
    expect(requestedAreaLevels(["tool.read", "agent.read"])).toEqual({
      agents: "see",
    });
    expect(accessRequestTitleKey(["tool.read", "agent.read"])).toBe("see");
    expect(accessRequestTitleKey(["agent.read", "document.update"])).toBe(
      "change"
    );
  });

  it("levelsAbove keeps only what would rise", () => {
    expect(
      levelsAbove(
        { agents: "see", records: "change" },
        { agents: "none", records: "full" }
      )
    ).toEqual({ agents: "see" });
  });
});

describe("what Allow writes", () => {
  it("only the permissions the key does not hold yet", () => {
    expect(
      missingPermissions(
        ["agent.read", "entity.note.read"],
        ["entity.read", "tool.read"]
      )
    ).toEqual(["agent.read"]);
  });

  it("each grant keeps its places and gains the permissions", () => {
    const grants = [
      { permissions: ["entity.read"], workspaceIds: ["ws-1"], label: "a" },
      { permissions: ["document.read"], workspaceIds: null, label: "b" },
    ];
    const out = grantsWithPermissions(grants, ["agent.read"]);
    expect(out).toEqual([
      expect.objectContaining({ workspaceIds: ["ws-1"], label: "a" }),
      expect.objectContaining({ workspaceIds: null, label: "b" }),
    ]);
    expect([...out[0]!.permissions].sort()).toEqual([
      "agent.read",
      "entity.read",
    ]);
    expect([...out[1]!.permissions].sort()).toEqual([
      "agent.read",
      "document.read",
    ]);
  });

  it("a key with no grant gets one with no narrowing", () => {
    expect(grantsWithPermissions([], ["agent.read"])).toEqual([
      { permissions: ["agent.read"] },
    ]);
  });
});
