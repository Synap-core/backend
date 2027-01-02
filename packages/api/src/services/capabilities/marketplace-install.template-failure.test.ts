/**
 * A workspace template's install request, end to end through the REAL
 * `runMarketInstall` / `applyMarketInstall` (report 7aed31fc, 2026-12-17):
 *
 *   1. the request an agent files names the package: the catalog row's
 *      `name` and `description` land on its data, and the ONE title reader
 *      (`proposalHeading`) then reads "Install the Finance space" — it read
 *      "Install Tool";
 *   2. an approved install whose template apply stops before its space
 *      exists throws the SAME error (class, message: the Hub and tRPC doors
 *      map it by `instanceof`), marked with the template, so the approval's
 *      classified sentence names the template, the step and the kind — it
 *      read "Couldn't apply — an internal error occurred."
 *
 * Real: the market source rule, the catalog row read, the definition
 * resolution, the filing, the classifier, the title reader. Stand-ins: the
 * database rows, the official-digest check (its network), the body schema and
 * the template applier (which throws the producers' real errors).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as Database from "@synap/database";
import { cpCatalogCache } from "@synap/database/schema";
import { proposalHeading } from "@synap-core/types/proposals/readings";

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  propose: vi.fn(async (_input: Record<string, unknown>) => ({ id: "p-1" })),
  applyTemplate: vi.fn(
    async (_input: Record<string, unknown>): Promise<never> => {
      throw new Error("unset");
    }
  ),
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
  // The signed-index check reaches the network: admitted here.
  assertOfficialDefinition: async () => undefined,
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
  isPodAdmin: async () => false,
  getWorkspaceRole: async () => "owner",
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof Database>();
  return {
    ...actual,
    db: {
      // A whole-row read of the cache is the catalog lookup.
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
import { DependencyResolutionError } from "../workspace-materialization-service.js";
import {
  classifyThrownFailure,
  safeFailureSentence,
} from "../../routers/proposals/failure-classification.js";

const FINANCE_DEF = {
  workspaceName: "Finance",
  profiles: [{ slug: "revenue-stream", displayName: "Revenue stream" }],
  entityLinks: [
    { sourceProfileSlug: "revenue-stream", targetProfileSlug: "company" },
  ],
};

function financeRow(over: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    source: "synap",
    kind: "template",
    slug: "finance",
    name: "Finance",
    description: "Revenue, invoices and cash flow,\n in one space.",
    version: "1.4.0",
    tier: null,
    vendor: "Synap",
    definition: FINANCE_DEF,
    listing: null,
    retiredAt: null,
    replacedBySlug: null,
    ...over,
  };
}

beforeEach(() => {
  h.propose.mockClear();
  h.applyTemplate.mockReset();
  h.row = financeRow();
});

describe("the request an agent files for a workspace template", () => {
  it("carries the catalog's name and one-line description", async () => {
    const out = await runMarketInstall({
      kind: "template",
      slug: "finance",
      userId: "user-1",
      workspaceId: null,
      agentUserId: "agent-1",
    });
    expect(out.status).toBe("proposed");
    const filed = h.propose.mock.calls[0]![0] as {
      proposalType: string;
      targetType: string;
      data: Record<string, unknown>;
    };
    expect(filed.proposalType).toBe("capability.install");
    // Every key it carried before keeps its value (pod admin, the CLI and MCP
    // read them); `name` and `description` are added.
    expect(filed.data).toMatchObject({
      slug: "finance",
      kind: "template",
      version: "1.4.0",
      source: "synap",
      listingSha256: null,
      installReach: "pod",
      params: {},
      name: "Finance",
      description: "Revenue, invoices and cash flow, in one space.",
    });
    // Nothing was applied: an agent proposes.
    expect(h.applyTemplate).not.toHaveBeenCalled();
  });

  it("is titled by the space it makes, through the ONE title reader", async () => {
    await runMarketInstall({
      kind: "template",
      slug: "finance",
      userId: "user-1",
      workspaceId: null,
      agentUserId: "agent-1",
    });
    const filed = h.propose.mock.calls[0]![0] as {
      targetType: string;
      targetId: string;
      proposalType: string;
      data: Record<string, unknown>;
    };
    const heading = proposalHeading(
      {
        targetType: filed.targetType,
        targetId: filed.targetId,
        targetName: null,
        proposalType: filed.proposalType,
      },
      filed.data
    );
    expect(heading.heading).toBe("Install the Finance space");
    expect(heading.title).toBe("Install the Finance space");
    expect(heading.generic).toBe(false);
  });

  it("a row with no description adds no empty key", async () => {
    h.row = financeRow({ description: null });
    await runMarketInstall({
      kind: "template",
      slug: "finance",
      userId: "user-1",
      workspaceId: null,
      agentUserId: "agent-1",
    });
    const data = (h.propose.mock.calls[0]![0] as { data: object }).data;
    expect(data).toHaveProperty("name", "Finance");
    expect(data).not.toHaveProperty("description");
  });
});

describe("an approved install whose template apply stops before the space exists", () => {
  const approve = () =>
    applyMarketInstall({
      kind: "template",
      slug: "finance",
      userId: "user-1",
      workspaceId: null,
      proposedListingSha256: null,
      enableOnInstall: "reads",
    });

  it("throws the SAME error, marked: the approval sentence names template, step, kind", async () => {
    const thrown = new Error(
      "Workspace creation failed at step 'relations[revenue-stream->company]': " +
        "Profile slug 'company' was not found in profileMap after profile creation — this is a bug"
    );
    h.applyTemplate.mockRejectedValueOnce(thrown);
    const err = await approve().catch((e: unknown) => e);
    expect(err).toBe(thrown);
    expect((err as Error).message).toMatch(
      /^Workspace creation failed at step/
    );
    const meta = classifyThrownFailure(err);
    expect(meta.errorClass).toBe("unknown");
    expect(safeFailureSentence(err, meta)).toBe(
      'Couldn\'t install the template "Finance" — it stopped at step relations ' +
        '(revenue-stream → company): the kind "company" wasn\'t found on this pod. ' +
        "Try again once Synap is updated, or report it to Synap."
    );
  });

  it("a DependencyResolutionError keeps its class for the doors that map it", async () => {
    const thrown = new DependencyResolutionError(
      "Definition validation failed for 'crm' (1 error):\n" +
        "  • entityLink: targetProfileSlug 'offer' not in definition.profiles or system profiles"
    );
    h.applyTemplate.mockRejectedValueOnce(thrown);
    const err = await approve().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DependencyResolutionError);
    expect(safeFailureSentence(err, classifyThrownFailure(err))).toBe(
      'Couldn\'t install the template "Finance" — "crm", a template it depends on, ' +
        'names the kind "offer", which this pod doesn\'t have. ' +
        "Try again once Synap is updated, or report it to Synap."
    );
  });

  it("non-vacuity: without the mark the same error reads the old constant", async () => {
    const thrown = new DependencyResolutionError("whatever");
    expect(safeFailureSentence(thrown, classifyThrownFailure(thrown))).toBe(
      "Couldn't apply — an internal error occurred."
    );
  });
});
