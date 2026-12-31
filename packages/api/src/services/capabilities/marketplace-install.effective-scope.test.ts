/**
 * `runMarketInstall` decides on where the install LANDS (finding 15f4851e),
 * through the real capability applier step, with only its writes stubbed:
 *   - a space owner installs a capability whose skills stay in their space;
 *   - the same owner's install of a capability that reaches the pod (a
 *     pod-scoped skill, the default; or a dependency) is a request, stamped
 *     `installReach: "pod"`, and nothing is written;
 *   - an agent template filed into a space the member owns is a request;
 *   - a pod admin installs a pod-reaching capability directly;
 *   - the approval backstop (`assertApproverMayInstall`) refuses a space
 *     owner approving a pod-reaching install, and admits a space one.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  podAdmin: false,
  spaceRole: "owner" as string | undefined,
  propose: vi.fn(async (_input: Record<string, unknown>) => ({ id: "p-1" })),
  applied: vi.fn(async (_def: unknown) => ({
    capabilityKey: "notes",
    created: { tools: [], skills: [] },
    proposals: [],
  })),
}));

vi.mock("../../utils/permission-check.js", () => ({
  createPendingProposal: h.propose,
}));
vi.mock("../../utils/tier-check.js", () => ({
  assertPackageTierAccess: async () => undefined,
}));
vi.mock("../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => h.podAdmin,
  getWorkspaceRole: async () => h.spaceRole,
}));
vi.mock("./create-from-definition.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createCapabilityFromDefinition: h.applied,
}));
vi.mock("./market-sources.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const source = {
    id: "synap",
    name: "Synap",
    official: true,
    trust: "official",
    cacheKey: "synap",
  };
  return {
    ...actual,
    resolveMarketSource: async () => source,
    marketSourceGate: async () => ({
      trust: "official",
      agentsMayPropose: true,
    }),
  };
});
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // No catalog row: the supplied definition is the package.
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    }),
  },
  getWorkspaceMembership: async () =>
    h.spaceRole ? { role: h.spaceRole } : null,
}));

vi.mock("../installed-template-space.js", () => ({
  composeBaseSpace: async () => ({ id: "ws-base", name: "My music" }),
}));

import {
  assertApproverMayInstall,
  runMarketInstall,
} from "./marketplace-install.js";

const spaceCap = {
  key: "notes",
  name: "Notes",
  skills: [{ name: "notes-skill", scope: "workspace", body: "x" }],
  tools: [],
};
const podCap = { ...spaceCap, skills: [{ name: "notes-skill", body: "x" }] };

const install = (definition: Record<string, unknown>, kind = "capability") =>
  runMarketInstall({
    kind: kind as "capability",
    slug: "notes",
    userId: "member",
    workspaceId: "ws-own",
    definition,
  });

beforeEach(() => {
  h.podAdmin = false;
  h.spaceRole = "owner";
  h.propose.mockClear();
  h.applied.mockClear();
});

describe("a member who owns a space", () => {
  it("installs a capability that stays in their space", async () => {
    const out = await install(spaceCap);
    expect(out.status).toBe("installed");
    expect(h.applied).toHaveBeenCalledTimes(1);
    expect(h.propose).not.toHaveBeenCalled();
  });

  it.each([
    ["a pod-scoped skill (the default)", podCap],
    [
      "a dependency",
      {
        capability: spaceCap,
        dependencies: [{ slug: "base", kind: "capability" }],
      },
    ],
  ])(
    "asks for a capability that reaches the pod through %s",
    async (_why, definition) => {
      const out = await install(definition);
      expect(out).toMatchObject({ status: "proposed", proposalId: "p-1" });
      expect(h.applied).not.toHaveBeenCalled();
      expect(h.propose.mock.calls[0]![0]).toMatchObject({
        workspaceId: "ws-own",
        proposalType: "capability.install",
        data: { kind: "capability", installReach: "pod" },
      });
    }
  );

  it("an editor of the space asks even for a space capability, stamped space", async () => {
    h.spaceRole = "editor";
    const out = await install(spaceCap);
    expect(out.status).toBe("proposed");
    expect(h.propose.mock.calls[0]![0]).toMatchObject({
      data: { installReach: "space" },
    });
  });

  it("an agent's install is a request stamped with its reach", async () => {
    const out = await runMarketInstall({
      kind: "capability",
      slug: "notes",
      userId: "member",
      workspaceId: "ws-own",
      agentUserId: "agent-1",
      definition: podCap,
    });
    expect(out.status).toBe("proposed");
    expect(h.propose.mock.calls[0]![0]).toMatchObject({
      agentUserId: "agent-1",
      data: { installReach: "pod" },
    });
  });
});

describe("a pod admin", () => {
  it("installs a capability that reaches the pod directly", async () => {
    h.podAdmin = true;
    h.spaceRole = undefined;
    const out = await install(podCap);
    expect(out.status).toBe("installed");
    expect(h.applied).toHaveBeenCalledTimes(1);
  });
});

describe("the approval backstop", () => {
  const approve = (kind: string, workspaceId: string | null) =>
    assertApproverMayInstall({
      userId: "member",
      kind: kind as "agent",
      slug: "x",
      workspaceId,
    });

  it("refuses a space owner approving what reaches the pod", async () => {
    await expect(approve("agent", "ws-own")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(approve("renderer-bundle", "ws-own")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(approve("automation", null)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("admits a space owner for what stays in their space, and a pod admin for anything", async () => {
    await expect(approve("automation", "ws-own")).resolves.toBeUndefined();
    h.podAdmin = true;
    await expect(approve("agent", null)).resolves.toBeUndefined();
  });
});

describe("what a template request says it makes", () => {
  // The catalog's shape: `_meta` is the slug only, and an extension's
  // `workspaceName` is its BASE space's.
  const template = {
    _meta: { slug: "notes" },
    workspaceName: "Music",
    dependencies: [],
  };
  const file = async (definition: Record<string, unknown>) => {
    await runMarketInstall({
      kind: "template",
      slug: "notes",
      userId: "member",
      workspaceId: null,
      agentUserId: "agent-1",
      definition,
    });
    return h.propose.mock.calls[0]![0].data as Record<string, unknown>;
  };

  it("an extension: the space it is added to, never the base's name as its own", async () => {
    const data = await file({
      ...template,
      dependencies: [{ slug: "music", relation: "compose" }],
    });
    expect(data.addsTo).toBe("My music");
    expect(data).not.toHaveProperty("name");
    expect(data).not.toHaveProperty("suite");
  });

  it("a suite, named by its definition when the catalog has no row yet", async () => {
    const data = await file({
      ...template,
      _meta: { slug: "notes", tags: ["suite"] },
    });
    expect(data).toMatchObject({ suite: true, name: "Music" });
    expect(data).not.toHaveProperty("addsTo");
  });
});
