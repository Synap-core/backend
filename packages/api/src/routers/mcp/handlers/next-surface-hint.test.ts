/**
 * `nextSurface` reaches the reply of the three doors that create data with no
 * look of its own (founder, 7 Dec 2026: no bento is made by default; the AI
 * that creates a kind, a project or a playbook is told which surface to
 * propose).
 *
 * SEAM: the REAL MCP handler → `ok()` → the JSON text an agent reads. Only
 * what needs a database is stubbed: the define door (`defineProfile`), the
 * projects router and the playbooks router.
 *
 * Seen failing with the handlers' `withNextSurface` calls reverted (the reply
 * then has no `nextSurface`). NOT covered: the hint's wording is free text;
 * this pins that each door carries ITS hint and that an error reply carries
 * none.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  defineOutcome: { ok: true, result: {} } as
    | { ok: true; result: Record<string, unknown> }
    | { ok: false; error: string },
}));

vi.mock("../../hub-protocol/define-profile.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  defineProfile: async () => h.defineOutcome,
}));

vi.mock("../../hub-protocol/utils.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createHubProtocolCallerContext: async () => ({}),
}));

vi.mock("../../projects.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  projectsRouter: {
    createCaller: () => ({
      create: async () => ({ status: "proposed", proposalId: "p-project" }),
    }),
  },
}));

vi.mock("../../playbooks.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  playbooksRouter: {
    createCaller: () => ({
      create: async () => ({ status: "proposed", proposalId: "p-playbook" }),
    }),
  },
}));

import { buildHandlers } from "./build.js";
import { capabilityHandlers } from "./capability.js";
import { workspaceHandlers } from "./workspace.js";
import { NEXT_SURFACE, type McpToolContext } from "./shared.js";

function ctx(toolName: string, args: Record<string, unknown>): McpToolContext {
  return {
    toolName,
    args,
    userId: "user-1",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: "00000000-0000-4000-8000-0000000000bb",
    requestedWorkspaceId: "00000000-0000-4000-8000-0000000000aa",
    workspaceAccessible: true,
    caller: {},
  } as unknown as McpToolContext;
}

function reply(result: unknown): Record<string, unknown> {
  const text = (result as { content: Array<{ text: string }> }).content[0]!
    .text;
  return JSON.parse(text) as Record<string, unknown>;
}

describe("nextSurface on the replies of the doors that create data", () => {
  beforeEach(() => {
    h.defineOutcome = {
      ok: true,
      result: { status: "proposed", proposalId: "p-kind" },
    };
  });

  it("synap_define_kind carries the kind's hint", async () => {
    const out = reply(
      await capabilityHandlers.synap_define_kind!(
        ctx("synap_define_kind", { slug: "podcast", displayName: "Podcast" })
      )
    );
    // NON-VACUITY: the door's own result reached the reply.
    expect(out.proposalId).toBe("p-kind");
    expect(out.nextSurface).toEqual(NEXT_SURFACE.defineKind);
  });

  it("synap_define_kind's error reply carries no hint", async () => {
    h.defineOutcome = { ok: false, error: "nope" };
    const out = reply(
      await capabilityHandlers.synap_define_kind!(
        ctx("synap_define_kind", { slug: "podcast", displayName: "Podcast" })
      )
    );
    expect(out.error).toBe("nope");
    expect(out).not.toHaveProperty("nextSurface");
  });

  it("synap_create_project carries the project's hint", async () => {
    const out = reply(
      await workspaceHandlers.synap_create_project!(
        ctx("synap_create_project", { name: "Launch" })
      )
    );
    expect(out.proposalId).toBe("p-project");
    expect(out.nextSurface).toEqual(NEXT_SURFACE.createProject);
  });

  it("synap_create_playbook carries the playbook's hint", async () => {
    const out = reply(
      await buildHandlers.synap_create_playbook!(
        ctx("synap_create_playbook", { name: "Weekly", goalTemplate: "Review" })
      )
    );
    expect(out.proposalId).toBe("p-playbook");
    expect(out.nextSurface).toEqual(NEXT_SURFACE.createPlaybook);
  });
});
