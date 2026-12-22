/**
 * synap_list_profiles — multi-workspace branch (C7).
 *
 * A workspace whose profile read FAILS must be named in `workspacesFailed`,
 * never folded into "that workspace has no profiles" (its kinds silently
 * missing from the answer). The other workspaces' profiles still return.
 *
 * Also pins the stability floor: workspace ids are read in sorted order, so
 * the first-wins dedupe picks the same row whatever order membership returns.
 * (Which twin SHOULD win is a pending ontology decision — not asserted here
 * beyond "stable".)
 *
 * And the label: a row's `workspaceId` is the kind's own home, never the space
 * it happened to be read through.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { getUserMemberWorkspaceIds, listProfiles } = vi.hoisted(() => ({
  getUserMemberWorkspaceIds: vi.fn(),
  listProfiles: vi.fn(),
}));

vi.mock("../../hub-protocol/rest/_shared.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../hub-protocol/rest/_shared.js")
  >()),
  getUserMemberWorkspaceIds,
}));

vi.mock("../../../utils/relation-types.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../utils/relation-types.js")
  >()),
  listEffectiveRelationTypes: vi.fn(async () => []),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  getDb: vi.fn(async () => ({})),
}));

import { readHandlers } from "./read.js";
import type { McpToolContext } from "./shared.js";

function makeCtx(): McpToolContext {
  return {
    toolName: "synap_list_profiles",
    args: {},
    userId: "user-1",
    apiKeyScopes: ["mcp.read"],
    caller: {
      profiles: { listProfiles },
    } as unknown as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: false,
  };
}

function payloadOf(
  result: Awaited<
    ReturnType<NonNullable<typeof readHandlers.synap_list_profiles>>
  >
) {
  const block = result.content?.[0];
  if (!block || block.type !== "text") throw new Error("expected text");
  return JSON.parse(block.text) as {
    profiles: Array<{ id?: string; slug: string; workspaceId?: string | null }>;
    workspacesFailed?: Array<{ workspaceId: string; error: string }>;
  };
}

describe("synap_list_profiles — multi-workspace failures + stable order", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listProfiles.mockImplementation(
      async ({ workspaceId }: { workspaceId: string }) => {
        if (workspaceId === "ws-c") throw new Error("profiles read timed out");
        if (workspaceId === "ws-a") return { profiles: [{ slug: "task" }] };
        return { profiles: [{ slug: "task" }, { slug: "deal" }] };
      }
    );
  });

  it("names the failed workspace and still returns the others' profiles", async () => {
    getUserMemberWorkspaceIds.mockResolvedValue(["ws-b", "ws-c", "ws-a"]);
    const payload = payloadOf(
      await readHandlers.synap_list_profiles!(makeCtx())
    );

    expect(payload.workspacesFailed).toEqual([
      { workspaceId: "ws-c", error: "profiles read timed out" },
    ]);
    expect(payload.profiles.map((p) => p.slug).sort()).toEqual([
      "deal",
      "task",
    ]);
  });

  it("the first-wins row does not depend on membership order", async () => {
    // Two DIFFERENT rows share the slug: the id says which one won.
    listProfiles.mockImplementation(
      async ({ workspaceId }: { workspaceId: string }) => ({
        profiles: [{ id: `task-of-${workspaceId}`, slug: "task", workspaceId }],
      })
    );
    for (const order of [
      ["ws-b", "ws-a"],
      ["ws-a", "ws-b"],
    ]) {
      getUserMemberWorkspaceIds.mockResolvedValue(order);
      const payload = payloadOf(
        await readHandlers.synap_list_profiles!(makeCtx())
      );
      expect(payload.profiles.map((p) => p.id)).toEqual(["task-of-ws-a"]);
      expect(payload.workspacesFailed).toBeUndefined();
    }
  });

  it.each([{}, { detail: "full" as const }])(
    "labels a kind with its real home, or null, not the space it was read through (%o)",
    async (args) => {
      // Every space lists both: a pod-wide kind homed in ws-b, a base kind.
      listProfiles.mockImplementation(async () => ({
        profiles: [
          { id: "p1", slug: "recipe", workspaceId: "ws-b" },
          { id: "p2", slug: "task", workspaceId: null },
        ],
      }));
      getUserMemberWorkspaceIds.mockResolvedValue(["ws-a", "ws-b"]);
      const payload = payloadOf(
        await readHandlers.synap_list_profiles!({ ...makeCtx(), args })
      );
      expect(
        payload.profiles.map(({ slug, workspaceId }) => ({ slug, workspaceId }))
      ).toEqual([
        { slug: "recipe", workspaceId: "ws-b" },
        { slug: "task", workspaceId: null },
      ]);
    }
  );

  it("gathers only ACTIVE workspaces: an archived one is neither read nor reported", async () => {
    const archived = new Set(["ws-old"]);
    getUserMemberWorkspaceIds.mockImplementation(
      async (_u: string, opts?: { activeOnly?: boolean }) =>
        ["ws-a", "ws-old"].filter(
          (id) => !(opts?.activeOnly && archived.has(id))
        )
    );
    listProfiles.mockImplementation(
      async ({ workspaceId }: { workspaceId: string }) => {
        if (workspaceId === "ws-old")
          throw new Error("This workspace has been archived.");
        return { profiles: [{ slug: "task" }] };
      }
    );
    const payload = payloadOf(
      await readHandlers.synap_list_profiles!(makeCtx())
    );
    expect(payload.workspacesFailed).toBeUndefined();
    expect(listProfiles).toHaveBeenCalledTimes(1);
    expect(listProfiles.mock.calls[0]![0]).toMatchObject({
      workspaceId: "ws-a",
    });
  });
});
