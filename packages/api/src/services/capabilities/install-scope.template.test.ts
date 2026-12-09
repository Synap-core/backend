/**
 * A template install is a pod admin's (finding e5d12f7d; founder, 8 Dec
 * 2026: "It is a request: a pod admin approves it"), and a pod-wide skill is
 * a pod admin's to publish (finding 2b18ca69), both read through the one
 * install rule (`install-scope.ts`).
 *
 * The discriminating rows: a space OWNER (any member may create a space) is
 * refused a template install and the approval of one, and a skill scoped
 * `pod` reaches the pod even when its row names a space.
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
  assertMayInstallTemplate,
  installProposalScope,
  mayInstallTemplate,
  proposalInstallsPackage,
  skillScopeReach,
  workspaceWriteAppliesTemplate,
} from "./install-scope.js";
import { holdsSkillAuthority } from "../skills/skill-write-authority.js";

beforeEach(() => {
  h.podAdmin = false;
  h.spaceRole = undefined;
});

const TEMPLATE_BODY = {
  name: "CRM",
  definition: { profiles: [{ slug: "deal" }], _meta: { slug: "crm" } },
  packageSlug: "crm",
  source: "packages.apply",
};

describe("which workspace writes apply a template", () => {
  it("a create or update with a definition with content, a package, or from the apply door", () => {
    expect(workspaceWriteAppliesTemplate("create", TEMPLATE_BODY)).toBe(true);
    // Nested, as a filed proposal stores it.
    expect(
      workspaceWriteAppliesTemplate("create", { data: TEMPLATE_BODY })
    ).toBe(true);
    expect(
      workspaceWriteAppliesTemplate("create", {
        name: "X",
        definition: { capabilities: [{ key: "notes" }] },
      })
    ).toBe(true);
    expect(
      workspaceWriteAppliesTemplate("create", {
        name: "X",
        definition: {},
        templateId: "crm",
      })
    ).toBe(true);
    expect(
      workspaceWriteAppliesTemplate("update", {
        id: "ws",
        operation: "template_update",
        definition: { _meta: { slug: "crm" } },
        source: "packages.apply",
      })
    ).toBe(true);
    expect(
      workspaceWriteAppliesTemplate("adopt", {
        workspaceId: "ws",
        templateSlug: "crm",
      })
    ).toBe(true);
    // The stored `workspace.create` spelling and an untyped row read alike.
    expect(
      workspaceWriteAppliesTemplate("workspace.create", TEMPLATE_BODY)
    ).toBe(true);
    expect(workspaceWriteAppliesTemplate(null, TEMPLATE_BODY)).toBe(true);
  });

  it("a plain create and the other updates do not", () => {
    expect(
      workspaceWriteAppliesTemplate("create", {
        name: "Scratch",
        definition: {},
        source: "mcp.synap_create_workspace",
      })
    ).toBe(false);
    expect(
      workspaceWriteAppliesTemplate("create", {
        name: "Scratch",
        definition: { workspaceName: "Scratch", description: "mine" },
      })
    ).toBe(false);
    // The intake's blank space (`create_workspace_blank`): empty lists and
    // its key bring nothing.
    expect(
      workspaceWriteAppliesTemplate("create", {
        definition: {
          workspaceName: "Scratch",
          description: "",
          proposalId: "arch-blank-1",
          profiles: [],
          views: [],
          extends: [],
        },
      })
    ).toBe(false);
    expect(
      workspaceWriteAppliesTemplate("update", { id: "ws", name: "Renamed" })
    ).toBe(false);
    expect(
      workspaceWriteAppliesTemplate("update", {
        id: "ws",
        operation: "retire_into",
        plan: {},
      })
    ).toBe(false);
    expect(workspaceWriteAppliesTemplate("delete", TEMPLATE_BODY)).toBe(false);
  });
});

describe("who installs a template", () => {
  it("a pod admin only; a space owner is refused, and refused to approve", async () => {
    h.spaceRole = "owner";
    expect(await mayInstallTemplate("member")).toBe(false);
    await expect(assertMayInstallTemplate("member")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      assertMayInstallTemplate("member", "approve")
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("approve a template install"),
    });
    h.podAdmin = true;
    expect(await mayInstallTemplate("admin")).toBe(true);
    await expect(assertMayInstallTemplate("admin")).resolves.toBeUndefined();
  });
});

describe("template proposals on the install rung", () => {
  const row = (over: Record<string, unknown>) => ({
    workspaceId: null as string | null,
    targetType: "workspace",
    targetId: null,
    proposalType: "create",
    data: { data: TEMPLATE_BODY },
    ...over,
  });

  it("a template create, a template update and an adopt are installs, decided pod-wide", () => {
    for (const p of [
      row({}),
      row({
        workspaceId: "ws",
        proposalType: "update",
        data: {
          data: {
            id: "ws",
            operation: "template_update",
            definition: { _meta: { slug: "crm" } },
            source: "packages.apply",
          },
        },
      }),
      row({
        workspaceId: "ws",
        proposalType: "adopt",
        data: { workspaceId: "ws", templateSlug: "crm" },
      }),
    ]) {
      expect(proposalInstallsPackage(p)).toBe(true);
      expect(installProposalScope(p)).toEqual({ scope: "pod" });
    }
  });

  it("a plain create, a rename and another subject are not", () => {
    expect(
      proposalInstallsPackage(
        row({ data: { data: { name: "Scratch", definition: {} } } })
      )
    ).toBe(false);
    expect(
      proposalInstallsPackage(
        row({
          workspaceId: "ws",
          proposalType: "update",
          data: { id: "ws", name: "Renamed" },
        })
      )
    ).toBe(false);
    expect(proposalInstallsPackage(row({ targetType: "entity" }))).toBe(false);
  });
});

describe("a skill's reach is its scope, not the space its row names", () => {
  it("pod, and no scope (the column default), reach the pod", () => {
    expect(skillScopeReach("pod")).toBe("pod");
    expect(skillScopeReach(undefined)).toBe("pod");
    expect(skillScopeReach(null)).toBe("pod");
    expect(skillScopeReach("workspace")).toBe("space");
    expect(skillScopeReach("user")).toBe("space");
  });

  it("a space owner holds a space skill, never a pod skill bound to their space", async () => {
    h.spaceRole = "owner";
    expect(
      await holdsSkillAuthority("member", { workspaceId: "ws", scope: "pod" })
    ).toBe(false);
    expect(
      await holdsSkillAuthority("member", {
        workspaceId: "ws",
        scope: undefined,
      })
    ).toBe(false);
    expect(
      await holdsSkillAuthority("member", {
        workspaceId: "ws",
        scope: "workspace",
      })
    ).toBe(true);
    h.spaceRole = "admin";
    expect(
      await holdsSkillAuthority("member", {
        workspaceId: "ws",
        scope: "workspace",
      })
    ).toBe(false);
    h.podAdmin = true;
    expect(
      await holdsSkillAuthority("admin", { workspaceId: "ws", scope: "pod" })
    ).toBe(true);
  });
});
