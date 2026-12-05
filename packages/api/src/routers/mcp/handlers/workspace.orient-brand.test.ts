/**
 * `synap_orient` carries the brand card of the project in focus as `brand`
 * (`services/brand/brand-card.ts`), and the reply cap never cuts it.
 *
 * Why: agents went searching for the brand at every start (founder, 4 Dec
 * 2026, option A). The handler hands the card reader orient's `projectId`,
 * the session and the agent; the reader decides the project and the card
 * (pinned in `brand-card.test.ts`). No project or no brand: no `brand` key.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  brand: undefined as unknown,
  brandCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../services/discover/discover.js", () => ({
  discover: async () => ({
    startHere: {
      open: Array.from({ length: 400 }, (_, i) => `row ${i} `.repeat(20)),
    },
  }),
}));

vi.mock("../../../services/ai-availability/read.js", () => ({
  readAiAvailabilityFor: async () => ({}),
}));
vi.mock("../../../services/ai-availability/for-agents.js", () => ({
  aiAvailabilityForAgents: () => ({ status: "available" }),
}));

vi.mock("../../../services/brand/brand-card.js", () => ({
  readOrientBrand: async (args: Record<string, unknown>) => {
    h.brandCalls.push(args);
    return h.brand;
  },
}));

import { workspaceHandlers } from "./workspace.js";
import { PROTECTED_REPLY_KEYS } from "../reply-cap.js";
import { fitReply } from "./fit-reply.js";
import type { McpToolContext } from "./shared.js";

const PROJECT = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const SESSION = "44444444-4444-4444-8444-444444444444";
const CARD = ["Brand: Synap", "Fonts: heading Fraunces, body Geist"].join("\n");

const orient = async (args: Record<string, unknown>) =>
  workspaceHandlers.synap_orient!({
    toolName: "synap_orient",
    args,
    userId: "u1",
    agentUserId: "agent-1",
    sessionId: SESSION,
    apiKeyScopes: ["mcp.read"],
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: false,
  } as McpToolContext);

const json = (res: Awaited<ReturnType<typeof orient>>) =>
  JSON.parse((res.content?.[0] as { text: string }).text) as Record<
    string,
    unknown
  >;

beforeEach(() => {
  h.brand = undefined;
  h.brandCalls = [];
});

describe("synap_orient's brand card", () => {
  it("returns the card of the project in focus as `brand`", async () => {
    h.brand = { projectId: PROJECT, from: "orient", card: CARD };
    const reply = json(await orient({ projectId: PROJECT }));
    expect(reply.brand).toEqual({
      projectId: PROJECT,
      from: "orient",
      card: CARD,
    });
    expect(h.brandCalls).toEqual([
      {
        userId: "u1",
        projectId: PROJECT,
        sessionId: SESSION,
        agentUserId: "agent-1",
      },
    ]);
  });

  it("no project or no brand: no `brand` key", async () => {
    const reply = json(await orient({}));
    expect(reply).not.toHaveProperty("brand");
    expect(h.brandCalls[0]).toMatchObject({ projectId: null });
  });

  it("the reply fit keeps the card whole while it cuts the briefing", () => {
    expect(PROTECTED_REPLY_KEYS.synap_orient).toContain("brand");
    const brand = { projectId: PROJECT, from: "orient", card: CARD.repeat(8) };
    const reply = {
      brand,
      projects: Array.from({ length: 3 }, (_, i) => ({
        id: i,
        name: "p".repeat(80),
      })),
    };
    const out = fitReply(reply, {
      budget: 200,
      protect: PROTECTED_REPLY_KEYS.synap_orient,
    });
    expect(out.brand).toEqual(brand);
    expect(out.fit?.omitted["projects"]).toBe(2);
    // Control: unguarded, the same fit clips the card.
    expect(fitReply(reply, { budget: 200 }).brand).not.toEqual(brand);
  });
});
