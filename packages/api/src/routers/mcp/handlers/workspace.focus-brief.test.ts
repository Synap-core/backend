/**
 * `synap_set_workspace_focus` SERVES the space brief — DB-independent (the
 * DB-backed `__tests__/workspace-focus.test.ts` needs Postgres).
 *
 * Why: the focus reply used to say only "Focused on Brand Library", and the
 * agent went on to file brand assets as generic `file` entities. The brief's
 * CONTENT is pinned in `space-brief.test.ts`; this pins that the reply
 * CARRIES it, built for the RESOLVED workspace with the caller's own
 * caller/scopes — and that clearing a focus carries none.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { runWithGrant, type KeyGrant } from "@synap/database";

const h = vi.hoisted(() => ({
  briefCalls: [] as Array<Record<string, unknown>>,
  /** The ids the handler's last `inArray` asked for: the mocked select honours them. */
  askedIds: [] as string[],
}));

vi.mock("../../hub-protocol/rest/_shared.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../hub-protocol/rest/_shared.js")
  >()),
  getUserMemberWorkspaceIds: async () => ["ws-brand", "ws-crm"],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const rows = [
    { id: "ws-brand", name: "Brand Library" },
    { id: "ws-crm", name: "CRM" },
  ];
  return {
    ...actual,
    inArray: (col: never, ids: string[]) => {
      h.askedIds = ids;
      return actual.inArray(col, ids);
    },
    db: {
      select: () => ({
        from: () => ({
          where: () =>
            Promise.resolve(rows.filter((r) => h.askedIds.includes(r.id))),
        }),
      }),
    },
  };
});

vi.mock("../../../services/agent-identity-service.js", async (orig) => ({
  ...(await orig<
    typeof import("../../../services/agent-identity-service.js")
  >()),
  setAgentFocusWorkspace: async () => "agent" as const,
}));

vi.mock("../../../services/discover/space-brief.js", () => ({
  buildSpaceBrief: async (p: Record<string, unknown>) => {
    h.briefCalls.push(p);
    return { workspaceId: p.workspaceId, name: "Brand Library", more: "m" };
  },
}));

import { workspaceHandlers } from "./workspace.js";
import type { McpToolContext } from "./shared.js";

const CALLER = { marker: "caller" } as unknown as McpToolContext["caller"];

const focus = async (workspace: string) => {
  const res = await workspaceHandlers.synap_set_workspace_focus!({
    toolName: "synap_set_workspace_focus",
    args: { workspace },
    userId: "u1",
    agentUserId: "agent-1",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    caller: CALLER,
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: false,
  } as McpToolContext);
  const block = res.content?.[0] as { text: string };
  return JSON.parse(block.text) as Record<string, unknown>;
};

beforeEach(() => {
  h.briefCalls = [];
});

describe("synap_set_workspace_focus serves the space brief", () => {
  it("a focused reply carries the brief of the RESOLVED workspace", async () => {
    const reply = await focus("brand");
    expect(reply.status).toBe("focused");
    expect(reply.workspaceId).toBe("ws-brand");
    expect(reply.brief).toEqual({
      workspaceId: "ws-brand",
      name: "Brand Library",
      more: "m",
    });
    expect(h.briefCalls).toHaveLength(1);
    expect(h.briefCalls[0]).toMatchObject({
      workspaceId: "ws-brand",
      userId: "u1",
      scopes: ["mcp.read", "mcp.write"],
    });
    expect(h.briefCalls[0]!.caller).toBe(CALLER);
  });

  it("clearing the focus carries no brief", async () => {
    const reply = await focus("none");
    expect(reply.status).toBe("cleared");
    expect(reply).not.toHaveProperty("brief");
    expect(h.briefCalls).toHaveLength(0);
  });
});

describe("synap_set_workspace_focus under a key's grant", () => {
  const grantOn = (...spaces: string[]) =>
    ({
      scopes: [
        {
          permissions: ["entity.read"],
          workspaceIds: spaces,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    }) as unknown as KeyGrant;
  const projectOnly = {
    scopes: [
      {
        permissions: ["entity.read"],
        workspaceIds: null,
        projectIds: ["p1"],
        entityIds: null,
      },
    ],
    clientId: null,
  } as unknown as KeyGrant;

  it("a space outside the grant is refused exactly as one that does not exist, and no brief is built", async () => {
    const refused = await runWithGrant(grantOn("ws-brand"), () => focus("crm"));
    const ghost = await runWithGrant(grantOn("ws-brand"), () =>
      focus("zzz-nothing")
    );
    expect(refused.error).toMatch(/No workspace named "crm"/);
    expect(String(ghost.error).replace("zzz-nothing", "crm")).toBe(
      refused.error
    );
    // The candidates are the granted spaces only, the same for both.
    expect(refused.candidates).toEqual([
      { id: "ws-brand", name: "Brand Library" },
    ]);
    expect(ghost.candidates).toEqual(refused.candidates);
    expect(JSON.stringify(refused)).not.toContain("CRM");
    expect(h.briefCalls).toHaveLength(0);
  });

  it("a space the grant names focuses, with its brief", async () => {
    const reply = await runWithGrant(grantOn("ws-brand"), () => focus("brand"));
    expect(reply.status).toBe("focused");
    expect(h.briefCalls).toHaveLength(1);
  });

  it("a grant naming no space says so, not 'a fresh pod'", async () => {
    const reply = await runWithGrant(projectOnly, () => focus("brand"));
    expect(reply.error).toMatch(/grant names no space/);
    expect(h.briefCalls).toHaveLength(0);
  });
});
