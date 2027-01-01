/**
 * The personalities a marketplace TEMPLATE brings, through the REAL
 * `runMarketInstall` / `applyMarketInstall` (founder, 26 Dec 2026, option A:
 * "The install approval covers it. One card showing each personality's full
 * words. Marketplace templates only, pod-wide. An API key install never
 * writes one."):
 *
 *   1. the request an agent files carries each personality WHOLE (slug, name,
 *      words, skills): what the card shows and all an approval may write;
 *   2. an install by a key alone (the `market.install` verb: a person's key,
 *      no click, no approval) writes none, and says so per personality;
 *   3. an agent's call writes none, whatever mode it names;
 *   4. an approval writes, given exactly what its card showed; a request
 *      filed before cards showed them gives an empty list;
 *   5. a pod admin's own click writes, with no card to match.
 *
 * Real: the market source rule, the catalog row read, the filing, the
 * presence rule, the personalities parser. Stand-ins: the database rows, the
 * official-digest check, the body schema, the template applier, and the
 * personalities WRITER (`installPackagePersonalities`, proved on PGlite by
 * `personalities/package-personalities.pglite.test.ts`).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as Database from "@synap/database";
import { cpCatalogCache } from "@synap/database/schema";

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  admin: false,
  propose: vi.fn(async (_input: Record<string, unknown>) => ({ id: "p-1" })),
  applyTemplate: vi.fn(async (_input: Record<string, unknown>) => ({
    workspaceId: "ws-1",
    outcome: "created",
    layerOne: { created: true },
    layer2: { status: "skipped" },
    warning: null,
  })),
  install: vi.fn(async (_input: Record<string, unknown>) => ({
    added: [{ slug: "pack-reviewer", name: "Reviewer" }],
    skipped: [],
  })),
}));

vi.mock("../template-apply/index.js", () => ({
  applyTemplate: h.applyTemplate,
}));
vi.mock("../../routers/hub-protocol/rest/packages.js", () => ({
  PackageApplySchema: {
    safeParse: (data: unknown) => ({ success: true, data }),
  },
}));
vi.mock("./official-catalog-trust.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertOfficialDefinition: async () => undefined,
}));
vi.mock("./resolve-workspace-template.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The catalog's own definition of the template, as the card reads it.
  resolveWorkspaceTemplate: async () => ({
    packageDefinition: h.row?.definition,
    version: "1.0.0",
  }),
}));
vi.mock("../personalities/personalities.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  installPackagePersonalities: h.install,
}));
vi.mock("../cells/install-cell-from-definition.js", () => ({
  installCellFromDefinition: vi.fn(),
}));
vi.mock("../workspace-creation-service.js", () => ({
  createWorkspaceFromDefinitionIdempotent: vi.fn(),
}));
vi.mock("./create-from-definition.js", () => ({
  assertPackageKeysAllowed: async () => undefined,
  createCapabilityFromDefinition: vi.fn(),
  loadCapabilityTemplate: vi.fn(),
}));
vi.mock("./cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: vi.fn(),
}));
vi.mock("../../utils/permission-check.js", () => ({
  createPendingProposal: h.propose,
}));
vi.mock("../../utils/tier-check.js", () => ({
  assertPackageTierAccess: async () => undefined,
}));
vi.mock("../../utils/workspace-role.js", () => ({
  isPodAdmin: async () => h.admin,
  getWorkspaceRole: async () => "owner",
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof Database>();
  return {
    ...actual,
    db: {
      select: (fields?: unknown) => {
        let table: unknown;
        const chain = {
          from: (t: unknown) => {
            table = t;
            return chain;
          },
          innerJoin: () => chain,
          where: () => chain,
          limit: async () =>
            table === cpCatalogCache && !fields && h.row ? [h.row] : [],
        };
        return chain;
      },
    },
    readMarketplaceSources: async () => ({
      sources: [],
      official: null,
      status: {},
    }),
    getWorkspaceMembership: vi.fn(async () => ({ role: "owner" })),
  };
});

import { applyMarketInstall, runMarketInstall } from "./marketplace-install.js";

const REVIEWER = {
  slug: "pack-reviewer",
  name: "Reviewer",
  instructions: "Read every change twice.\nSay what breaks, then why.",
  skills: ["review-checklist", "rules/no-silent-fallback"],
};
const PLANNER = { slug: "pack-planner", name: "Planner" };

const DEV_DEF = {
  workspaceName: "Dev",
  profiles: [{ slug: "change", displayName: "Change" }],
  personalities: [REVIEWER, PLANNER],
};

beforeEach(() => {
  h.propose.mockClear();
  h.applyTemplate.mockClear();
  h.install.mockClear();
  h.admin = false;
  h.row = {
    id: "row-1",
    source: "synap",
    kind: "template",
    slug: "dev",
    name: "Dev",
    description: "Ship code with a reviewer.",
    version: "1.0.0",
    tier: null,
    vendor: "Synap",
    definition: DEV_DEF,
    listing: null,
    retiredAt: null,
    replacedBySlug: null,
  };
});

/** Each personality as the card carries it: whole, defaults filled. */
const WHOLE = [
  REVIEWER,
  { ...PLANNER, instructions: "", skills: [] as string[] },
];

describe("the request an agent files for a template that brings personalities", () => {
  it("carries each personality whole: slug, name, full words, skills", async () => {
    const out = await runMarketInstall({
      kind: "template",
      slug: "dev",
      userId: "user-1",
      workspaceId: null,
      agentUserId: "agent-1",
    });
    expect(out.status).toBe("proposed");
    const data = (h.propose.mock.calls[0]![0] as { data: object }).data;
    expect(data).toHaveProperty("personalities", WHOLE);
    expect(h.applyTemplate).not.toHaveBeenCalled();
    expect(h.install).not.toHaveBeenCalled();
  });

  it("a template that brings none adds no key", async () => {
    h.row = { ...h.row!, definition: { workspaceName: "Dev" } };
    await runMarketInstall({
      kind: "template",
      slug: "dev",
      userId: "user-1",
      workspaceId: null,
      agentUserId: "agent-1",
    });
    const data = (h.propose.mock.calls[0]![0] as { data: object }).data;
    expect(data).not.toHaveProperty("personalities");
  });
});

describe("who an install writes personalities for", () => {
  it("a key's install (the market.install verb: no click, no approval) writes none, and says so", async () => {
    // A pod admin's key: it installs directly, as the verb passes it (no
    // `enableOnInstall`: the door cannot see a person's presence).
    h.admin = true;
    const out = await runMarketInstall({
      kind: "template",
      slug: "dev",
      userId: "user-1",
      workspaceId: null,
      agentUserId: null,
    });
    expect(out.status).toBe("installed");
    expect(h.applyTemplate).toHaveBeenCalledTimes(1);
    expect(h.install).not.toHaveBeenCalled();
    const result = (out as { result: Record<string, unknown> }).result;
    expect(result.personalities).toEqual({
      added: [],
      skipped: [
        { slug: "pack-reviewer", name: "Reviewer", reason: "no-person" },
        { slug: "pack-planner", name: "Planner", reason: "no-person" },
      ],
    });
  });

  it("an agent's call writes none, whatever mode it names", async () => {
    const result = await applyMarketInstall({
      kind: "template",
      slug: "dev",
      userId: "user-1",
      workspaceId: null,
      agentUserId: "agent-1",
      enableOnInstall: "all",
    });
    expect(h.install).not.toHaveBeenCalled();
    expect(
      (result.personalities as { skipped: { reason: string }[] }).skipped.map(
        (s) => s.reason
      )
    ).toEqual(["no-person", "no-person"]);
  });

  it("an approval writes, given exactly the words its card showed", async () => {
    const result = await applyMarketInstall({
      kind: "template",
      slug: "dev",
      userId: "admin-1",
      workspaceId: null,
      proposedListingSha256: null,
      enableOnInstall: "reads",
      shownPersonalities: WHOLE,
    });
    expect(h.install).toHaveBeenCalledTimes(1);
    expect(h.install.mock.calls[0]![0]).toEqual({
      personalities: DEV_DEF.personalities,
      packageSlug: "dev",
      packageVersion: "1.0.0",
      actorUserId: "admin-1",
      shown: WHOLE,
    });
    expect(result.personalities).toEqual({
      added: [{ slug: "pack-reviewer", name: "Reviewer" }],
      skipped: [],
    });
  });

  it("a pod admin's own click writes, with no card to match", async () => {
    await applyMarketInstall({
      kind: "template",
      slug: "dev",
      userId: "admin-1",
      workspaceId: null,
      enableOnInstall: "all",
    });
    expect(h.install).toHaveBeenCalledTimes(1);
    expect(h.install.mock.calls[0]![0]).not.toHaveProperty("shown");
  });

  it("a template that brings none reports nothing about them", async () => {
    h.row = { ...h.row!, definition: { workspaceName: "Dev" } };
    const result = await applyMarketInstall({
      kind: "template",
      slug: "dev",
      userId: "admin-1",
      workspaceId: null,
      enableOnInstall: "all",
    });
    expect(h.install).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("personalities");
  });
});
