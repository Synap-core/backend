/**
 * `synap_configure_site` / `synap_get_site`: the agent's door to a project's site.
 *
 * The handlers are thin on purpose: they call the ONE site service (`configureSite`, `siteStatus`) the Hub REST doors
 * call. What is pinned here is what the door adds: the actor it builds (the person, the agent, the key's type, the
 * reasoning), a proposal that carries its review link, a service refusal that comes back as a tool error naming it,
 * a short id refused before any call, and a status that never carries a token.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  configureCalls: [] as Array<{ actor: Record<string, unknown>; req: Record<string, unknown> }>,
  statusCalls: [] as Array<{ actor: Record<string, unknown>; req: Record<string, unknown> }>,
  configureResult: { status: "proposed", proposalId: "11111111-1111-4111-8111-111111111111" } as Record<string, unknown>,
  configureError: null as Error | null,
  statusResult: null as Record<string, unknown> | null,
}));

vi.mock("../../../services/sharing/site-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  configureSite: async (actor: Record<string, unknown>, req: Record<string, unknown>) => {
    h.configureCalls.push({ actor, req });
    if (h.configureError) throw h.configureError;
    return h.configureResult;
  },
  siteStatus: async (actor: Record<string, unknown>, req: Record<string, unknown>) => {
    h.statusCalls.push({ actor, req });
    return h.statusResult;
  },
}));

import { siteHandlers } from "./sites.js";
import type { McpToolContext } from "./shared.js";

const PROJECT = "22222222-2222-4222-8222-222222222222";
const HOME = "33333333-3333-4333-8333-333333333333";
const CONFIG = { version: 1, collections: { essay: {} } };

function ctx(toolName: string, args: Record<string, unknown>, extra: Partial<McpToolContext> = {}): McpToolContext {
  return {
    toolName,
    args,
    userId: "person-1",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: "agent-1",
    keyType: "agent",
    ...extra,
  } as McpToolContext;
}
const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

beforeEach(() => {
  h.configureCalls.length = 0;
  h.statusCalls.length = 0;
  h.configureError = null;
  h.configureResult = { status: "proposed", proposalId: "11111111-1111-4111-8111-111111111111" };
  h.statusResult = null;
});

describe("synap_configure_site", () => {
  it("calls the site service as the person, the agent and the key's type, with the reasoning", async () => {
    const res = await siteHandlers.synap_configure_site!(
      ctx("synap_configure_site", { projectId: PROJECT, config: CONFIG, reasoning: "Show my essays" }),
    );
    expect(res.isError).toBeFalsy();
    expect(h.configureCalls).toHaveLength(1);
    expect(h.configureCalls[0]!.actor).toMatchObject({
      userId: "person-1",
      agentUserId: "agent-1",
      keyType: "agent",
      reasoning: "Show my essays",
    });
    expect(h.configureCalls[0]!.req).toEqual({ projectId: PROJECT, homeWorkspaceId: null, config: CONFIG });
  });

  it("passes the home space of a pod-wide project", async () => {
    await siteHandlers.synap_configure_site!(ctx("synap_configure_site", { projectId: PROJECT, homeWorkspaceId: HOME, config: CONFIG }));
    expect(h.configureCalls[0]!.req).toMatchObject({ homeWorkspaceId: HOME });
  });

  it("a proposal comes back with its review link (success, never an error)", async () => {
    const res = await siteHandlers.synap_configure_site!(ctx("synap_configure_site", { projectId: PROJECT, config: CONFIG }));
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(text(res as never));
    expect(body.status).toBe("proposed");
    expect(body.proposalId).toBe("11111111-1111-4111-8111-111111111111");
    expect(body.reviewUrl).toMatch(/\/open\/11111111-1111-4111-8111-111111111111$/);
  });

  it("a refusal the service words is a tool error that carries its words", async () => {
    h.configureError = new TRPCError({ code: "FORBIDDEN", message: "This workspace's exposure policy does not allow publishing a project as a site." });
    const res = await siteHandlers.synap_configure_site!(ctx("synap_configure_site", { projectId: PROJECT, config: CONFIG }));
    expect(res.isError).toBe(true);
    expect(text(res as never)).toContain("exposure policy does not allow publishing a project as a site");
  });

  it("an error that is not the service's words is not hidden", async () => {
    h.configureError = new Error("database is down");
    await expect(siteHandlers.synap_configure_site!(ctx("synap_configure_site", { projectId: PROJECT, config: CONFIG }))).rejects.toThrow("database is down");
  });

  it("refuses a short id, a missing config and a read-only key before any call", async () => {
    const short = await siteHandlers.synap_configure_site!(ctx("synap_configure_site", { projectId: "22222222", config: CONFIG }));
    expect(short.isError).toBe(true);
    expect(text(short as never)).toContain("36-character UUID");
    const noConfig = await siteHandlers.synap_configure_site!(ctx("synap_configure_site", { projectId: PROJECT }));
    expect(noConfig.isError).toBe(true);
    await expect(
      siteHandlers.synap_configure_site!(ctx("synap_configure_site", { projectId: PROJECT, config: CONFIG }, { apiKeyScopes: ["mcp.read"] })),
    ).rejects.toThrow();
    expect(h.configureCalls).toHaveLength(0);
  });
});

describe("synap_get_site", () => {
  it("reads the project's site through the service, as the same actor", async () => {
    h.statusResult = { siteId: "s1", projectId: PROJECT, state: "draft", live: false, hasToken: false, tokenPrefix: null, config: CONFIG };
    const res = await siteHandlers.synap_get_site!(ctx("synap_get_site", { projectId: PROJECT }));
    expect(res.isError).toBeFalsy();
    expect(h.statusCalls[0]!.req).toEqual({ projectId: PROJECT });
    expect(h.statusCalls[0]!.actor).toMatchObject({ userId: "person-1", agentUserId: "agent-1", keyType: "agent" });
    const body = JSON.parse(text(res as never));
    expect(body.live).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/"token":|tokenHash/);
  });

  it("says a project has no site instead of returning an empty answer", async () => {
    const res = await siteHandlers.synap_get_site!(ctx("synap_get_site", { projectId: PROJECT }));
    const body = JSON.parse(text(res as never));
    expect(body.site).toBeNull();
    expect(body.message).toContain("synap_configure_site");
  });
});
