/**
 * MCP `synap_update_automation` — the edit twin of `synap_create_automation`
 * (knowledge 8685eecb: no MCP tool could edit an automation's steps).
 *
 * It owns no write: every edit goes to the ONE governed door
 * (`hubAutomationsRouter.updateAutomation` → `automationsRouter.update`), with
 * the agent's reason, and the door's answers come back as outcomes an agent
 * can act on (proposed, invalid, not_found).
 */
import { describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const { capabilityHandlers } = await import("./capability.js");

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function run(
  args: Record<string, unknown>,
  updateAutomation: (input: Record<string, unknown>) => Promise<unknown>,
  scopes = ["mcp.read", "mcp.write"]
) {
  return capabilityHandlers.synap_update_automation!({
    toolName: "synap_update_automation",
    args,
    userId: "user-1",
    apiKeyScopes: scopes,
    agentUserId: "agent-1",
    requestedWorkspaceId: "ws-1",
    caller: { automations: { updateAutomation } },
  } as never);
}

const answer = (out: unknown) =>
  JSON.parse((out as { content: Array<{ text: string }> }).content[0]!.text);

describe("synap_update_automation", () => {
  it("sends the change and the reason to the governed door, and returns its proposal", async () => {
    const door = vi.fn(async (_input: Record<string, unknown>) => ({
      status: "proposed",
      proposalId: "p-1",
      message: "Automation change proposed for review",
    }));
    const flow = {
      nodes: [
        { id: "t", type: "trigger", position: { x: 0, y: 0 }, data: {} },
        {
          id: "s",
          type: "output",
          position: { x: 0, y: 150 },
          data: { outputType: "notification", config: { message: "hi" } },
        },
      ],
      edges: [{ id: "e1", source: "t", target: "s" }],
    };
    const out = await run(
      { id: ID, flowDefinition: flow, reasoning: "Say hi, not hello." },
      door
    );
    expect(door).toHaveBeenCalledTimes(1);
    expect(door.mock.calls[0]![0]).toMatchObject({
      userId: "user-1",
      workspaceId: "ws-1",
      id: ID,
      flowDefinition: flow,
      reasoning: "Say hi, not hello.",
    });
    expect(answer(out)).toMatchObject({
      status: "proposed",
      proposalId: "p-1",
    });
  });

  it("refuses a blank id, a blank name and an empty change without calling the door", async () => {
    const door = vi.fn(async () => ({}));
    expect(answer(await run({ id: " " }, door)).error).toMatch(/id/);
    expect(answer(await run({ id: ID, name: " " }, door)).error).toMatch(
      /name cannot be blank/
    );
    expect(answer(await run({ id: ID }, door)).error).toMatch(
      /Nothing to change/
    );
    expect(door).not.toHaveBeenCalled();
  });

  it("a refused definition comes back as `invalid` with what to fix; an unknown id as `not_found`", async () => {
    const invalid = await run({ id: ID, status: "paused" }, async () => {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: 'Capability node "s" names verb "nope", which does not exist.',
      });
    });
    expect(answer(invalid)).toEqual({
      status: "invalid",
      error: 'Capability node "s" names verb "nope", which does not exist.',
    });
    const missing = await run({ id: ID, status: "paused" }, async () => {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Automation not found",
      });
    });
    expect(answer(missing)).toMatchObject({ status: "not_found" });
  });

  it("needs the write scope", async () => {
    const door = vi.fn(async () => ({}));
    await expect(
      run({ id: ID, status: "paused" }, door, ["mcp.read"])
    ).rejects.toThrow();
    expect(door).not.toHaveBeenCalled();
  });
});
