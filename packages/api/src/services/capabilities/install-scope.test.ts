/**
 * Where an install lands (finding 15f4851e): the reach of each kind and
 * package, the scope a named space gives it, who may install there, and the
 * door check of `capabilities.install` / Hub `/capabilities/apply`.
 *
 * The discriminating rows: a space OWNER (any member may create a space)
 * installing something that reaches the pod is refused, where the old rule
 * (`personInstallsDirectly(user, namedSpace)`) let them install.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  podAdmin: false,
  spaceRole: undefined as string | undefined,
}));

vi.mock("../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => h.podAdmin,
  getWorkspaceRole: async () => h.spaceRole,
}));

import {
  assertMayApplyCapabilityDefinition,
  capabilityInstallReach,
  effectiveInstallScope,
  installProposalScope,
  installReachOf,
  mayInstallAt,
  proposalInstallsPackage,
  requestAddsCatalogCapability,
  skillInstallReach,
} from "./install-scope.js";

beforeEach(() => {
  h.podAdmin = false;
  h.spaceRole = undefined;
});

const spaceCap = {
  key: "notes",
  skills: [{ name: "a", scope: "workspace" }],
  tools: [{ name: "t" }],
};

describe("install reach", () => {
  it("by kind: automation, view, cell stay in a space; bundle, agent, template reach the pod", () => {
    for (const kind of ["automation", "view", "cell"]) {
      expect(installReachOf(kind, null), kind).toBe("space");
    }
    for (const kind of ["renderer-bundle", "agent", "template", "new-kind"]) {
      expect(installReachOf(kind, spaceCap), kind).toBe("pod");
    }
  });

  it("a capability reaches the pod with one pod-scoped skill (the default) or one dependency", () => {
    expect(capabilityInstallReach(spaceCap)).toBe("space");
    // Wrapped as the CP serves it.
    expect(capabilityInstallReach({ capability: spaceCap })).toBe("space");
    expect(capabilityInstallReach({ key: "t", tools: [{ name: "t" }] })).toBe(
      "space"
    );
    expect(
      capabilityInstallReach({ ...spaceCap, skills: [{ name: "a" }] })
    ).toBe("pod");
    expect(
      capabilityInstallReach({
        ...spaceCap,
        skills: [...spaceCap.skills, { name: "b", scope: "pod" }],
      })
    ).toBe("pod");
    // A scope the pod does not know is read as the pod's, as a skill's is.
    expect(
      capabilityInstallReach({
        ...spaceCap,
        skills: [{ name: "a", scope: "anywhere" }],
      })
    ).toBe("pod");
    expect(
      capabilityInstallReach({
        capability: spaceCap,
        dependencies: [{ slug: "other", kind: "capability" }],
      })
    ).toBe("pod");
    expect(capabilityInstallReach({ ...spaceCap, extends: "base" })).toBe(
      "pod"
    );
    // A package that cannot be read is pod-wide.
    expect(capabilityInstallReach(null)).toBe("pod");
  });

  it("a skill reaches the pod unless it is a space's or the person's own", () => {
    expect(skillInstallReach({ skill: { scope: "workspace" } })).toBe("space");
    expect(skillInstallReach({ scope: "user" })).toBe("space");
    expect(skillInstallReach({ skill: { name: "x" } })).toBe("pod");
    expect(skillInstallReach({ skill: { scope: "pod" } })).toBe("pod");
  });

  it("a space install lands in the space only when it stays there", () => {
    expect(effectiveInstallScope("space", "ws-1")).toEqual({
      scope: "space",
      workspaceId: "ws-1",
    });
    expect(effectiveInstallScope("pod", "ws-1")).toEqual({ scope: "pod" });
    expect(effectiveInstallScope("space", null)).toEqual({ scope: "pod" });
  });
});

describe("who may install where", () => {
  it("a pod admin anywhere; a space owner or admin inside the space only", async () => {
    const pod = { scope: "pod" } as const;
    const space = { scope: "space", workspaceId: "ws-1" } as const;
    h.spaceRole = "owner";
    expect(await mayInstallAt("u", pod)).toBe(false);
    expect(await mayInstallAt("u", space)).toBe(true);
    h.spaceRole = "admin";
    expect(await mayInstallAt("u", space)).toBe(true);
    h.spaceRole = "editor";
    expect(await mayInstallAt("u", space)).toBe(false);
    h.podAdmin = true;
    expect(await mayInstallAt("u", pod)).toBe(true);
  });

  it("capabilities.install / /capabilities/apply: a space owner applies a pod-reaching definition only as a pod admin", async () => {
    h.spaceRole = "owner";
    const podCap = { ...spaceCap, skills: [{ name: "a" }] };
    await expect(
      assertMayApplyCapabilityDefinition({
        userId: "u",
        definition: podCap,
        workspaceId: "ws-1",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      assertMayApplyCapabilityDefinition({
        userId: "u",
        definition: spaceCap,
        workspaceId: "ws-1",
      })
    ).resolves.toBeUndefined();
    // With no space, even a space capability lands pod-wide.
    await expect(
      assertMayApplyCapabilityDefinition({
        userId: "u",
        definition: spaceCap,
        workspaceId: null,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    h.spaceRole = "editor";
    await expect(
      assertMayApplyCapabilityDefinition({
        userId: "u",
        definition: spaceCap,
        workspaceId: "ws-1",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    h.podAdmin = true;
    await expect(
      assertMayApplyCapabilityDefinition({
        userId: "u",
        definition: podCap,
        workspaceId: null,
      })
    ).resolves.toBeUndefined();
  });
});

describe("install proposals", () => {
  it("names the proposals that install a package", () => {
    expect(
      proposalInstallsPackage({ proposalType: "capability.install" })
    ).toBe(true);
    expect(
      proposalInstallsPackage({
        proposalType: undefined,
        targetType: "capability",
        targetId: "market:cell:x",
      })
    ).toBe(true);
    expect(
      proposalInstallsPackage({
        proposalType: "request",
        targetType: "installation",
        data: { data: { catalog: { slug: "x" } } },
      })
    ).toBe(true);
    expect(
      proposalInstallsPackage({
        proposalType: "request",
        targetType: "installation",
        data: { data: { capabilityKey: "x" } },
      })
    ).toBe(false);
    expect(
      proposalInstallsPackage({ proposalType: "update", targetType: "entity" })
    ).toBe(false);
  });

  it("reads a catalog addition at either level", () => {
    expect(requestAddsCatalogCapability({ catalog: { slug: "x" } })).toBe(true);
    expect(
      requestAddsCatalogCapability({ data: { catalog: { slug: "x" } } })
    ).toBe(true);
    expect(requestAddsCatalogCapability({ data: {} })).toBe(false);
    expect(requestAddsCatalogCapability(null)).toBe(false);
  });

  it("a proposal lands in its space only when its stamp or kind keeps it there", () => {
    const at = (data: unknown, workspaceId: string | null = "ws-1") =>
      installProposalScope({
        workspaceId,
        data,
        proposalType: "capability.install",
        targetType: "capability",
      }).scope;
    expect(at({ kind: "automation" })).toBe("space");
    expect(at({ kind: "capability", installReach: "space" })).toBe("space");
    expect(at({ kind: "capability" })).toBe("pod");
    expect(at({ kind: "agent", installReach: "space" })).toBe("pod");
    expect(at({ kind: "automation" }, null)).toBe("pod");
    expect(
      installProposalScope({
        workspaceId: "ws-1",
        data: { kind: "automation" },
        targetType: "installation",
        proposalType: "request",
      }).scope
    ).toBe("pod");
  });
});
