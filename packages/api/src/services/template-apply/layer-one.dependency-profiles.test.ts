/**
 * Layer one hands the create door the kinds the definition's dependencies
 * declare (Synap report ad4b96dc). Every create through the template apply —
 * a top-level apply of the official `crm` (`applyTemplate`), and `crm` built
 * as a dependency or compose base by the dependency step
 * (`ensureWorkspaceDependencyPresent` 4c) — reaches
 * `createWorkspaceFromDefinition` here, create AND resume. What the create
 * door does with them is pinned on PGlite by @synap/database
 * `create-workspace-dependency-profiles.pglite.test.ts`.
 *
 * Replaced: the target lookup, the plan (to reach the resume), the create
 * core (captured), the template read, and the side doors after the create.
 * The dependency read itself is the real `resolveDependencyProfiles`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  createCalls: [] as Array<Record<string, unknown>>,
  target: { found: false } as Record<string, unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createWorkspaceFromDefinition: async (input: Record<string, unknown>) => {
    h.createCalls.push(input);
    return {
      workspaceId: "ws-crm",
      profileIds: [],
      viewIds: [],
      entityIds: [],
    };
  },
  withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
}));
vi.mock("./resolve-target.js", () => ({
  resolveTarget: async () => h.target,
}));
vi.mock("./plan.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  planTemplateApply: () => ({
    kind: "resume-layer1",
    completedSteps: ["workspace", "member"],
  }),
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) =>
    slug === "foundation"
      ? {
          dependencies: [],
          workspaceDefinition: {
            profiles: [
              { slug: "offer", displayName: "Offer", scope: "shared" },
            ],
          },
        }
      : null,
}));
vi.mock("../workspace-start-page.js", () => ({
  applyDeclaredStartPage: async () => undefined,
}));
vi.mock("./base-defaults.js", () => ({
  reconcileBaseDefaults: async () => undefined,
}));
vi.mock("@synap/jobs", () => ({
  getBoss: () => ({ send: async () => undefined }),
}));

import { applyLayerOne } from "./layer-one.js";

/** The official crm's shape: links foundation's `offer`, requires foundation. */
const CRM = {
  workspaceName: "CRM",
  profiles: [{ slug: "outreach-angle", displayName: "Outreach angle" }],
  entityLinks: [
    {
      sourceProfileSlug: "outreach-angle",
      targetProfileSlug: "offer",
      type: "about",
    },
  ],
  dependencies: [
    { slug: "foundation", kind: "workspace", relation: "require" },
  ],
};

const OFFER = { slug: "offer", displayName: "Offer", scope: "shared" };

beforeEach(() => {
  h.createCalls = [];
  h.target = { found: false };
});

describe("applyLayerOne — the dependencies' kinds reach the create door", () => {
  it("a fresh create (crm applied on its own, or built by the dependency step)", async () => {
    await applyLayerOne({
      definition: CRM as never,
      userId: "u1",
      packageSlug: "crm",
      createdBy: "provisioning",
    });

    expect(h.createCalls).toHaveLength(1);
    expect(h.createCalls[0]!.dependencyProfiles).toEqual([OFFER]);
  });

  it("a resumed create", async () => {
    h.target = {
      found: true,
      workspaceId: "ws-crm",
      state: { state: "building" },
      via: "key",
    };
    await applyLayerOne({
      definition: CRM as never,
      userId: "u1",
      packageSlug: "crm",
      createdBy: "provisioning",
    });

    expect(h.createCalls).toHaveLength(1);
    expect(h.createCalls[0]!.resumeFrom).toEqual({
      workspaceId: "ws-crm",
      completedSteps: ["workspace", "member"],
    });
    expect(h.createCalls[0]!.dependencyProfiles).toEqual([OFFER]);
  });
});
