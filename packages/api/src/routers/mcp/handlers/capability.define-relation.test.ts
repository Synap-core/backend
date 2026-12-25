/**
 * MCP `synap_define_relation`: a relation type in an EXISTING space.
 *
 * It owns no write: it calls the ONE governed door (`relationDefs.create`, the
 * door Hub REST `POST /relation-defs` uses), so a proposal comes back as
 * `proposed` and the door's refusals come back as outcomes an agent can act on.
 * The door's own governance is pinned in `routers/relation-defs.governance.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const { capabilityHandlers } = await import("./capability.js");

function run(
  args: Record<string, unknown>,
  create: (input: Record<string, unknown>) => Promise<unknown>,
  { scopes = ["mcp.read", "mcp.write"], workspace = "ws-1" } = {}
) {
  return capabilityHandlers.synap_define_relation!({
    toolName: "synap_define_relation",
    args,
    userId: "user-1",
    apiKeyScopes: scopes,
    agentUserId: "agent-1",
    requestedWorkspaceId: workspace,
    caller: { relationDefs: { create } },
  } as never);
}

const answer = (out: unknown) =>
  JSON.parse((out as { content: Array<{ text: string }> }).content[0]!.text);

describe("synap_define_relation", () => {
  it("sends the type to the governed door, the inverse label as a ui hint, and returns its answer", async () => {
    const door = vi.fn(async (_input: Record<string, unknown>) => ({
      status: "proposed",
      proposalId: "p-1",
    }));
    const out = await run(
      {
        workspaceId: "ws-ignored",
        slug: "supports",
        displayName: "soutient",
        inverseLabel: "soutenue par",
        description: "A backs B",
        isDirectional: true,
      },
      door
    );
    expect(door).toHaveBeenCalledTimes(1);
    // The confined workspace wins over the model-supplied one.
    expect(door.mock.calls[0]![0]).toEqual({
      userId: "user-1",
      workspaceId: "ws-1",
      slug: "supports",
      displayName: "soutient",
      description: "A backs B",
      isDirectional: true,
      uiHints: { inverseLabel: "soutenue par" },
    });
    expect(answer(out)).toMatchObject({
      status: "proposed",
      proposalId: "p-1",
    });
  });

  it("sends nothing the caller did not state (no uiHints, no direction)", async () => {
    const door = vi.fn(async (_input: Record<string, unknown>) => ({
      status: "created",
    }));
    await run({ workspaceId: "ws-1", slug: "same_as", displayName: "x" }, door);
    expect(Object.keys(door.mock.calls[0]![0]).sort()).toEqual([
      "displayName",
      "slug",
      "userId",
      "workspaceId",
    ]);
  });

  it("refuses a malformed slug or a blank name without calling the door", async () => {
    const door = vi.fn(async () => ({}));
    expect(
      answer(
        await run(
          { workspaceId: "ws-1", slug: "Bad Slug", displayName: "x" },
          door
        )
      ).status
    ).toBe("invalid");
    expect(
      answer(
        await run({ workspaceId: "ws-1", slug: "ok", displayName: "  " }, door)
      ).error
    ).toMatch(/displayName/);
    expect(door).not.toHaveBeenCalled();
  });

  it("a refusal by the door comes back as `invalid` with what to fix", async () => {
    const out = await run(
      { workspaceId: "ws-1", slug: "ok", displayName: "ok" },
      async () => {
        throw new TRPCError({ code: "BAD_REQUEST", message: "nope" });
      }
    );
    expect(answer(out)).toEqual({ status: "invalid", error: "nope" });
  });

  it("needs the write scope", async () => {
    const door = vi.fn(async () => ({}));
    await expect(
      run({ workspaceId: "ws-1", slug: "ok", displayName: "ok" }, door, {
        scopes: ["mcp.read"],
      })
    ).rejects.toThrow();
    expect(door).not.toHaveBeenCalled();
  });
});
