/**
 * `/api/chat/stream` resolves the serving intelligence service through the ONE
 * capability-first door — never from the channel's assigned agent.
 *
 * The defect this pins: when a channel had an `assignedAgentId`, the route
 * called `resolveIntelligenceServiceByAgentId`, which read the legacy
 * `agents.intelligence_service_id` column and routed the turn to whichever IS
 * had published that persona — per-agent IS routing, breaking
 * "agentType ⟂ intelligenceServiceId". It also dropped `capability: "chat"` on
 * the no-agent branch, so the two branches did not even agree on the door.
 *
 * Driven through the real Hono route (`chatStreamApp`). Boundaries mocked: the
 * auth middleware (sets the user), the DB reads (membership, channel, agent
 * slug), the resolver module, and the outbound IS `fetch`. The legacy
 * per-agent resolver is still offered by the mock and points at a DIFFERENT
 * endpoint, so a regression to it is observable as the wrong IS URL.
 *
 * Also pinned here: the turn carries the person's overrides as the pod
 * resolved them (model: person > space > pod default), `null` when no row
 * shapes it, and nothing when the read failed.
 *
 * NOT covered, measured: the resolver's own precedence
 * (capability → workspace → user → default → env) — that is
 * `resolveIntelligenceService`'s contract, not this route's.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  assignedAgentId: null as string | null,
  canonical: vi.fn(async () => ({
    endpoint: "https://canonical-is.example",
    serviceApiKey: "canonical-key",
  })),
  legacyByAgent: vi.fn(async () => ({
    endpoint: "https://per-agent-is.example",
    serviceApiKey: "per-agent-key",
  })),
  fetch: vi.fn(async () => new Response("data: {}\n\n", { status: 200 })),
  overrides: vi.fn(async (): Promise<unknown> => null),
  personality: vi.fn(
    async (_opts: unknown, _onError: unknown): Promise<unknown> => ({
      ok: true,
      personality: null,
    })
  ),
}));

vi.mock("@synap/auth", () => ({
  authMiddleware: async (
    c: { set: (k: string, v: unknown) => void },
    next: () => Promise<void>
  ) => {
    c.set("userId", "user-1");
    await next();
  },
}));
vi.mock("../../access/guest-containment.js", () => ({
  refuseGuestSession: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const select = {
    select: () => select,
    from: () => select,
    where: () => select,
    limit: async () => [{ slug: "researcher" }],
  };
  return {
    ...(await importOriginal<typeof import("@synap/database")>()),
    agentOverridesForTurn: (...a: unknown[]) =>
      (h.overrides as (...x: unknown[]) => Promise<unknown>)(...a),
    db: {
      query: {
        workspaceMembers: {
          findFirst: async () => ({ workspaceId: "ws-1" }),
        },
        channels: {
          findFirst: async () => ({
            id: "chan-1",
            workspaceId: "ws-1",
            assignedAgentId: h.assignedAgentId,
          }),
        },
      },
      select: () => select,
    },
    eq: () => ({}),
    and: () => ({}),
  };
});
vi.mock("../../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: h.canonical,
  resolveIntelligenceServiceByAgentId: h.legacyByAgent,
}));
vi.mock("../../utils/pod-callback.js", () => ({ getPodCallback: () => ({}) }));
vi.mock("../../utils/personal-channel.js", () => ({
  ensureAgentThread: async () => ({ id: "chan-1" }),
  getAgentIdBySlug: async () => "orchestrator-id",
}));
vi.mock("../../utils/channel-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  channelVisibilityWhere: () => ({}),
}));
vi.mock("../../utils/user-default-workspace.js", () => ({
  findUserDefaultWorkspaceId: async () => "ws-1",
}));
// Other routes on this app — inert here.
vi.mock("../../context.js", () => ({ createContext: async () => ({}) }));
vi.mock("../channels.js", () => ({
  channelSendMessageInputSchema: { safeParse: () => ({ success: false }) },
  channelsRouter: {},
}));
vi.mock("../../services/chat-turns/chat-turn-store.js", () => ({}));
vi.mock("../../services/chat-turns/chat-turn-runtime.js", () => ({}));
vi.mock("../../utils/query-channel-messages.js", () => ({}));
vi.mock("../../services/personalities/personalities.js", () => ({
  resolveTurnPersonalityForDoor: (opts: unknown, onError: unknown) =>
    h.personality(opts, onError),
}));

import { chatStreamApp } from "../chat-stream.js";

async function stream(body: Record<string, unknown>): Promise<Response> {
  return chatStreamApp.request("/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  h.canonical.mockClear();
  h.legacyByAgent.mockClear();
  h.fetch.mockClear();
  h.overrides.mockReset().mockResolvedValue(null);
  h.personality.mockReset().mockResolvedValue({ ok: true, personality: null });
  vi.stubGlobal("fetch", h.fetch);
});

describe("/api/chat/stream — intelligence service resolution", () => {
  it("a channel with an assigned agent is served by the capability-first door, not the agent's IS", async () => {
    h.assignedAgentId = "agent-researcher";
    const res = await stream({
      query: "hi",
      channelId: "11111111-1111-4111-8111-111111111111",
    });
    expect(res.status).toBe(200);

    expect(h.legacyByAgent).not.toHaveBeenCalled();
    expect(h.canonical).toHaveBeenCalledTimes(1);
    expect(h.canonical).toHaveBeenCalledWith({
      userId: "user-1",
      workspaceId: "ws-1",
      capability: "chat",
    });

    const [url, init] = h.fetch.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ];
    expect(url).toBe("https://canonical-is.example/api/chat/stream");
    expect(init.headers["X-API-Key"]).toBe("canonical-key");
    // The agent still decides WHO answers (agentType), just not WHERE.
    expect(JSON.parse(init.body).agentType).toBe("researcher");
  });

  it("a channel with no assigned agent uses the SAME door with the same capability", async () => {
    h.assignedAgentId = null;
    const res = await stream({
      query: "hi",
      channelId: "11111111-1111-4111-8111-111111111111",
    });
    expect(res.status).toBe(200);
    expect(h.canonical).toHaveBeenCalledWith({
      userId: "user-1",
      workspaceId: "ws-1",
      capability: "chat",
    });
    const [url, init] = h.fetch.mock.calls[0] as unknown as [
      string,
      { body: string },
    ];
    expect(url).toBe("https://canonical-is.example/api/chat/stream");
    expect(JSON.parse(init.body).agentType).toBe("meta");
  });
});

// The model a turn runs on (person > space > pod default) is resolved by the
// pod and sent with the turn: the IS's own read knows no person or space row.
describe("/api/chat/stream — the turn carries the person's overrides", () => {
  const isBody = () =>
    JSON.parse(
      (h.fetch.mock.calls[0] as unknown as [string, { body: string }])[1].body
    );

  it("the resolved overrides ride the IS request, read for this person, space and agent", async () => {
    h.assignedAgentId = "agent-researcher";
    const resolved = {
      modelOverride: "openrouter/anthropic/claude-sonnet-4.5",
      promptAppend: null,
      extraToolIds: [],
      disabledToolIds: [],
      maxStepsOverride: null,
    };
    h.overrides.mockResolvedValue(resolved);
    const res = await stream({
      query: "hi",
      channelId: "11111111-1111-4111-8111-111111111111",
    });
    expect(res.status).toBe(200);
    expect(h.overrides).toHaveBeenCalledWith({
      userId: "user-1",
      workspaceId: "ws-1",
      agentType: "researcher",
    });
    expect(isBody().agentOverrides).toEqual(resolved);
  });

  it("no row shapes the turn: the IS is told there is none (null)", async () => {
    h.assignedAgentId = null;
    await stream({
      query: "hi",
      channelId: "11111111-1111-4111-8111-111111111111",
    });
    expect(isBody()).toHaveProperty("agentOverrides", null);
  });

  it("a failed read is omitted, never sent as 'no overrides'", async () => {
    h.assignedAgentId = null;
    h.overrides.mockResolvedValue(undefined);
    await stream({
      query: "hi",
      channelId: "11111111-1111-4111-8111-111111111111",
    });
    expect(isBody()).not.toHaveProperty("agentOverrides");
  });
});

// The personality the turn wears (design 880e6ec7 §4): resolved by the pod
// (pick › channel › space › none) and sent whole on the IS body.
describe("/api/chat/stream — the turn wears a stored personality", () => {
  const CHANNEL = "11111111-1111-4111-8111-111111111111";
  const CRITIC = {
    slug: "critic",
    name: "Critic",
    instructions: "Pressure-test every idea.",
    skills: [],
    contextRefs: [],
    toolEmphasis: [],
    modelTier: null,
  };
  const isBody = () =>
    JSON.parse(
      (h.fetch.mock.calls[0] as unknown as [string, { body: string }])[1].body
    );

  it("the pick is resolved for this person, channel and space and rides the IS body", async () => {
    h.assignedAgentId = null;
    h.personality.mockResolvedValue({ ok: true, personality: CRITIC });
    const res = await stream({
      query: "hi",
      channelId: CHANNEL,
      personality: "critic",
    });
    expect(res.status).toBe(200);
    expect(h.personality).toHaveBeenCalledWith(
      {
        userId: "user-1",
        pick: "critic",
        // The channel the ONE target resolver answered (the mocked row).
        channelId: "chan-1",
        workspaceId: "ws-1",
      },
      expect.any(Function)
    );
    expect(isBody().personality).toEqual(CRITIC);
  });

  it("none resolved: the IS body carries no personality", async () => {
    h.assignedAgentId = null;
    await stream({ query: "hi", channelId: CHANNEL });
    expect(isBody()).not.toHaveProperty("personality");
  });

  it("a refused pick is a 400 with its sentence; nothing reaches the IS", async () => {
    h.assignedAgentId = null;
    h.personality.mockResolvedValue({
      ok: false,
      status: 400,
      error: 'No personality "nope" is available to you',
    });
    const res = await stream({
      query: "hi",
      channelId: CHANNEL,
      personality: "nope",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('No personality "nope"');
    expect(h.fetch).not.toHaveBeenCalled();
  });
});
