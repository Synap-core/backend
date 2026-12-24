/**
 * resolvePreflightComposeTarget — the preflight must see the SAME compose
 * target `materializeWorkspaceCore` will reconcile onto.
 *
 * The template vocabulary is fed through the REAL `collectBaseProfileSlugs`
 * (the publish validator's rule, from @synap-core/workspace-templates); only
 * the two pod reads — `findDependencySpace` and `resolveWorkspaceTemplate` —
 * are replaced.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { findBase, resolveTemplate, listed, stamped } = vi.hoisted(() => ({
  /** What an added source lists, and the spaces by the slug they carry. */
  listed: new Set<string>(),
  stamped: vi.fn(async (_slug: string): Promise<string | null> => null),
  findBase: vi.fn(),
  resolveTemplate: vi.fn(),
}));

vi.mock("./package-dependency-resolver.js", () => ({
  findDependencySpace: (
    dep: { slug: string; relation?: string },
    userId: string
  ) => findBase(dep.slug, userId, dep.relation === "compose"),
  sourceListsDependency: async (_kind: string, slug: string) =>
    listed.has(slug),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (w: { queryChunks?: unknown }) => {
      chain.asked = JSON.stringify(w, (k, v) =>
        k === "table" ? undefined : v
      );
      return chain;
    },
    asked: "",
    limit: async () => {
      const id = await stamped(chain.asked);
      return id ? [{ id }] : [];
    },
  };
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db: { select: () => chain },
  };
});
vi.mock("./capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: (...a: unknown[]) => resolveTemplate(...a),
}));

import { resolvePreflightComposeTarget } from "./preflight-compose-target.js";

const tpl = (
  profiles: string[],
  dependencies: Array<{ slug: string; relation: string; kind?: string }> = [],
  scope?: string
) => ({
  dependencies,
  workspaceDefinition: { profiles: profiles.map((slug) => ({ slug, scope })) },
});

const TEMPLATES: Record<string, ReturnType<typeof tpl>> = {
  // foundation composes onto `substrate`, and REQUIRES `research`.
  foundation: tpl(
    ["offer", "audience", "mission"],
    [
      { slug: "substrate", relation: "compose" },
      { slug: "research", relation: "require" },
    ]
  ),
  substrate: tpl(["pillar"]),
  // SHARED on purpose: the publish rule admits a require'd base's shared
  // profiles, so only a shared one discriminates "compose edges only".
  research: tpl(["hypothesis"], [], "shared"),
};

const businessModel = {
  dependencies: [
    { slug: "foundation", kind: "workspace", relation: "compose" },
  ],
};

beforeEach(() => {
  findBase.mockReset();
  resolveTemplate.mockReset();
  findBase.mockResolvedValue(null);
  resolveTemplate.mockImplementation(
    async (slug: string) => TEMPLATES[slug] ?? null
  );
});

describe("resolvePreflightComposeTarget", () => {
  it("--onto wins, exactly as materialize's precedence (no base lookup)", async () => {
    const t = await resolvePreflightComposeTarget({
      definition: businessModel,
      userId: "u1",
      targetWorkspaceId: "ws-onto",
    });
    expect(t).toEqual({ workspaceId: "ws-onto" });
    expect(findBase).not.toHaveBeenCalled();
  });

  it("an already-installed compose base → its workspace (editor+ lookup)", async () => {
    findBase.mockResolvedValue({ id: "ws-foundation" });
    const t = await resolvePreflightComposeTarget({
      definition: businessModel,
      userId: "u1",
    });
    expect(t).toEqual({ workspaceId: "ws-foundation" });
    expect(findBase).toHaveBeenCalledWith("foundation", "u1", true);
  });

  it("a not-yet-installed base → its compose-closure vocabulary, never require'd bases", async () => {
    const t = await resolvePreflightComposeTarget({
      definition: businessModel,
      userId: "u1",
    });
    const slugs = new Set(t?.baseProfileSlugs);
    expect(slugs).toEqual(new Set(["offer", "audience", "mission", "pillar"]));
    expect(slugs.has("hypothesis")).toBe(false);
  });

  it("a pack from an added source: its space is the one that source's template made, by its stamp", async () => {
    listed.add("choir");
    stamped.mockImplementation(async (asked) =>
      asked.includes("songs/choir") ? "ws-choir" : null
    );
    resolveTemplate.mockImplementation(
      async (slug: string, from?: { source?: string }) =>
        slug === "choir" && from?.source === "songs" ? tpl(["song"]) : null
    );
    // A space of the same subtype is not that template's.
    findBase.mockResolvedValue({ id: "ws-other" });
    const pack = {
      definition: {
        _meta: { tags: ["suite"] },
        dependencies: [{ slug: "choir", relation: "require" }],
      },
      userId: "u1",
      packageSlug: "songs/kit",
    };
    expect(
      await resolvePreflightComposeTarget({ ...pack, source: "songs" })
    ).toMatchObject({ workspaceId: "ws-choir" });
    stamped.mockResolvedValue(null);
    expect(
      await resolvePreflightComposeTarget({ ...pack, source: "songs" })
    ).toEqual({ baseProfileSlugs: ["song"], dependenciesFirst: true });
  });

  it("no compose dependency → undefined (the create door stays strict)", async () => {
    const t = await resolvePreflightComposeTarget({
      definition: {
        dependencies: [
          { slug: "foundation", kind: "workspace", relation: "require" },
        ],
      },
      userId: "u1",
    });
    expect(t).toBeUndefined();
    expect(findBase).not.toHaveBeenCalled();
  });
});

// Synap report ad4b96dc: an overlay of the official `crm` passed the preflight
// (ok:true), then the apply's dependency step refused crm itself (422: its
// `outreach-angle → offer` link, `offer` being foundation's, which crm
// `require`s). The base the chain ends on is the one the apply CREATES, so the
// preflight is handed it, with the kinds its own dependencies declare.
describe("resolvePreflightComposeTarget — the base the apply will create", () => {
  const CRM_TEMPLATES: Record<string, unknown> = {
    crm: {
      dependencies: [
        { slug: "foundation", kind: "workspace", relation: "require" },
      ],
      workspaceDefinition: {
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
      },
    },
    foundation: {
      dependencies: [],
      workspaceDefinition: {
        profiles: [
          {
            slug: "offer",
            displayName: "Offer",
            scope: "shared",
            entityScope: "pod",
          },
        ],
      },
    },
  };
  const overlay = {
    dependencies: [{ slug: "crm", kind: "workspace", relation: "compose" }],
  };

  it("returns the base definition and its dependencies' declarations", async () => {
    resolveTemplate.mockImplementation(
      async (slug: string) => CRM_TEMPLATES[slug] ?? null
    );
    const t = await resolvePreflightComposeTarget({
      definition: overlay,
      userId: "u1",
    });

    expect(t?.baseDefinition?.label).toBe("crm");
    expect(t?.baseDefinition?.definition).toBe(
      (CRM_TEMPLATES.crm as { workspaceDefinition: unknown })
        .workspaceDefinition
    );
    expect(t?.baseDefinition?.dependencyProfiles).toEqual([
      {
        slug: "offer",
        displayName: "Offer",
        scope: "shared",
        entityScope: "pod",
      },
    ]);
  });

  it("an installed base is reconciled onto, never created: no base definition", async () => {
    resolveTemplate.mockImplementation(
      async (slug: string) => CRM_TEMPLATES[slug] ?? null
    );
    findBase.mockResolvedValue({ id: "ws-crm" });
    const t = await resolvePreflightComposeTarget({
      definition: overlay,
      userId: "u1",
    });
    expect(t).toEqual({ workspaceId: "ws-crm" });
  });
});
