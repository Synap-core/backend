/**
 * resolveDependencyProfiles — the declarations a definition's workspace
 * dependencies carry, for the create door's `dependencyProfiles` (Synap report
 * ad4b96dc: the official crm links foundation's `offer`, and `require`s
 * foundation). Only the template read (`resolveWorkspaceTemplate`) is
 * replaced; the "does this definition borrow anything" test is the database's
 * real `unresolvedProfileReferences`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { resolveTemplate } = vi.hoisted(() => ({ resolveTemplate: vi.fn() }));

vi.mock("./capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: (...a: unknown[]) => resolveTemplate(...a),
}));

import { resolveDependencyProfiles } from "./dependency-profiles.js";

const OFFER = { slug: "offer", displayName: "Offer", scope: "shared" };
const PILLAR = { slug: "pillar", displayName: "Pillar", scope: "shared" };

const TEMPLATES: Record<string, unknown> = {
  // foundation requires `substrate`, which requires foundation back (a cycle).
  foundation: {
    dependencies: [{ slug: "substrate", relation: "require" }],
    workspaceDefinition: { profiles: [OFFER] },
  },
  substrate: {
    dependencies: [
      { slug: "foundation", relation: "require" },
      { slug: "a-tool", kind: "capability", relation: "require" },
    ],
    workspaceDefinition: { profiles: [PILLAR] },
  },
};

const crmShaped = (links: Array<[string, string]>) => ({
  profiles: [{ slug: "outreach-angle", displayName: "Outreach angle" }],
  entityLinks: links.map(([s, t]) => ({
    sourceProfileSlug: s,
    targetProfileSlug: t,
    type: "about",
  })),
  dependencies: [
    { slug: "foundation", kind: "workspace", relation: "require" },
  ],
});

beforeEach(() => {
  resolveTemplate.mockReset();
  resolveTemplate.mockImplementation(
    async (slug: string) => TEMPLATES[slug] ?? null
  );
});

describe("resolveDependencyProfiles", () => {
  it("collects every workspace dependency's declarations, transitively, once per slug", async () => {
    const profiles = await resolveDependencyProfiles(
      crmShaped([["outreach-angle", "offer"]])
    );

    expect(profiles).toEqual([OFFER, PILLAR]);
    // The cycle back to foundation and the capability dependency read nothing.
    expect(resolveTemplate.mock.calls.map((c) => c[0])).toEqual([
      "foundation",
      "substrate",
    ]);
  });

  it("reads no template when the definition borrows nothing (declared + system slugs)", async () => {
    const profiles = await resolveDependencyProfiles(
      crmShaped([
        ["outreach-angle", "outreach-angle"],
        ["outreach-angle", "person"],
      ])
    );

    expect(profiles).toEqual([]);
    expect(resolveTemplate).not.toHaveBeenCalled();
  });

  it("a definition the schema refuses reads nothing (the preflight reports it)", async () => {
    const profiles = await resolveDependencyProfiles({
      profiles: "not-an-array",
      entityLinks: [{ sourceProfileSlug: "a", targetProfileSlug: "offer" }],
      dependencies: [{ slug: "foundation", relation: "require" }],
    });
    expect(profiles).toEqual([]);
    expect(resolveTemplate).not.toHaveBeenCalled();
  });

  it("an unresolvable dependency contributes nothing (the dependency step reports it)", async () => {
    resolveTemplate.mockResolvedValue(null);
    const profiles = await resolveDependencyProfiles(
      crmShaped([["outreach-angle", "offer"]])
    );
    expect(profiles).toEqual([]);
  });
});
