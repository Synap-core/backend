/**
 * POST /api/hub/chat/turns (+ events, cancel): an app's durable chat turn.
 *
 * Driven through the real routes, the real turn door (`turn-door.ts`: frame
 * sequencer, journal writes, replay), the real chat-turn observer and the real
 * request-grant scope (`runWithGrant`). Mocked at the boundaries: the turn
 * store (an in-memory journal), `channels.sendMessage` (it broadcasts a start
 * and a delta through the real observer, then resolves), the chat target
 * resolver, the channel read and the Synap AI gate.
 *
 * What it pins:
 *   - a started turn streams AI-SDK v1 frames and journals each one;
 *   - `appTurn` is set in the tRPC context by the door, never by the body, and
 *     the body cannot pick another channel, agent or parent;
 *   - after a disconnect, the events door replays what the reader missed, and
 *     the same `clientRequestId` reconnects instead of running the model again;
 *   - cancel reaches the durable turn;
 *   - a grant without `chat.stream` in the workspace is refused before any
 *     turn starts, and cannot follow or cancel a turn there;
 *   - a group room and a borrowed `clientRequestId` are refused;
 *   - an OUTSIDE AI's key (decision 4) starts a turn: the context carries the
 *     agent and ITS grant (the hub bounds the turn by ceiling ∩ that grant),
 *     only in a conversation it alone speaks in (a new one when it names
 *     none, the same one on a retry), at most 3 per 10 minutes; the AI
 *     service's own key and Synap AI's own key never start one; `/chat/stream`
 *     refuses an agent;
 *   - that grant is the key's within the AI's ONE limit (decision 5): an AI
 *     HELD on its capabilities with a legacy `*` key carries only its
 *     capabilities into the turn, so ceiling ∩ grant (the hub's bound) never
 *     permits a write past them.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  type Turn = {
    id: string;
    channelId: string;
    userId: string;
    requestId: string;
    status: string;
    cancelRequested: boolean;
  };
  return {
    turns: new Map<string, Turn>(),
    events: [] as Array<{ turnId: string; seq: number; payload: unknown }>,
    channel: undefined as
      | { userId: string; channelType: string; workspaceId: string | null }
      | undefined,
    calls: [] as Array<{
      ctx: Record<string, unknown>;
      input: Record<string, unknown>;
    }>,
    release: Promise.resolve() as Promise<void>,
    gate: vi.fn(async () => ({ open: true }) as Record<string, unknown>),
    abort: vi.fn(() => true),
    createThread: vi.fn(async () => true),
    target: vi.fn(),
    // An outside AI's conversation rule and turn cap (DB reads, stubbed).
    ownConversation: vi.fn(async () => true),
    recentTurns: vi.fn(async () => 0),
    // The outside AI's ONE limit (`readAgentLimit`, a DB read, stubbed).
    limit: vi.fn(
      async () =>
        ({ source: "grant", permissions: ["*"] }) as {
          source: "grant" | "capabilities";
          permissions: string[];
        }
    ),
  };
});

vi.mock("@synap/database", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  db: { query: { channels: { findFirst: async () => h.channel } } },
  getDb: async () => ({}),
}));
vi.mock("../../../services/synap-ai-ceiling.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  synapAiGate: (...a: unknown[]) =>
    (h.gate as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("../../../utils/resolve-chat-target.js", () => ({
  resolveChatTarget: (...a: unknown[]) => h.target(...a),
  createChatThread: (...a: unknown[]) =>
    (h.createThread as (...x: unknown[]) => unknown)(...a),
  chatThreadTitle: (q: string) => q,
}));
vi.mock("../../../services/chat-turns/outside-agent-turn.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isOutsideAgentConversation: (...a: unknown[]) =>
    (h.ownConversation as (...x: unknown[]) => unknown)(...a),
  countRecentOutsideAgentTurns: (...a: unknown[]) =>
    (h.recentTurns as (...x: unknown[]) => unknown)(...a),
  readOutsideAgentLimit: (...a: unknown[]) =>
    (h.limit as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("../../../services/agent-dispatch/binding-call.js", () => ({
  agentDisplayName: async () => "Claude Code",
  fenceUntrustedData: (text: string) => text,
}));
vi.mock("../../../services/messaging/turn-principal.js", () => ({
  // The person's own Synap AI.
  resolveTurnAgentUserId: async () => "99999999-9999-4999-8999-999999999999",
}));
vi.mock("../../../services/chat-turns/chat-turn-runtime.js", () => ({
  abortActiveChatTurn: (...a: unknown[]) =>
    (h.abort as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("../../../services/chat-turns/chat-turn-store.js", () => ({
  appendChatTurnEvent: async (e: { turnId: string; payload: unknown }) => {
    const seq = h.events.filter((x) => x.turnId === e.turnId).length + 1;
    h.events.push({ turnId: e.turnId, seq, payload: e.payload });
  },
  getChatTurnEvents: async (q: { turnId: string; afterSeq?: number }) =>
    h.events.filter(
      (e) =>
        e.turnId === q.turnId &&
        (q.afterSeq === undefined || e.seq > q.afterSeq)
    ),
  getChatTurnForUser: async (q: { turnId: string; userId: string }) => {
    const t = h.turns.get(q.turnId);
    return t && t.userId === q.userId ? t : undefined;
  },
  getChatTurnByRequest: async (q: { userId: string; requestId: string }) =>
    [...h.turns.values()].find(
      (t) => t.userId === q.userId && t.requestId === q.requestId
    ),
  requestChatTurnCancellation: async (q: {
    turnId: string;
    userId: string;
  }) => {
    const t = h.turns.get(q.turnId);
    if (!t || t.userId !== q.userId || t.status !== "running") return undefined;
    t.cancelRequested = true;
    return t;
  },
}));
// `channels.sendMessage` as the turn engine behaves for the door: it reserves
// the turn, broadcasts start and a delta through the observer, then resolves.
vi.mock("../../channels.js", async () => {
  const { notifyChatTurnObserver } =
    await import("../../../utils/chat-turn-observer.js");
  const { EventNames } = await import("@synap-core/types/events");
  return {
    channelsRouter: {
      createCaller: (ctx: Record<string, unknown>) => ({
        sendMessage: async (input: Record<string, unknown>) => {
          h.calls.push({ ctx, input });
          const prior = [...h.turns.values()].find(
            (t) => t.requestId === input.clientRequestId
          );
          if (prior) {
            return {
              channelId: prior.channelId,
              messageId: "m-ai",
              turnId: prior.id,
              reused: true,
            };
          }
          const channelId = input.channelId as string;
          h.turns.set(TURN, {
            id: TURN,
            channelId,
            userId: ctx.userId as string,
            requestId: input.clientRequestId as string,
            status: "running",
            cancelRequested: false,
          });
          notifyChatTurnObserver({
            event: EventNames.CHAT_STREAM,
            data: {
              type: "start",
              triggerMessageId: "m-user",
              turnId: TURN,
              threadId: channelId,
              assistantMessageId: "m-ai",
            },
          });
          await h.release;
          notifyChatTurnObserver({
            event: EventNames.CHAT_STREAM,
            data: { type: "delta", content: "Hello from the pod" },
          });
          h.turns.get(TURN)!.status = "completed";
          return {
            channelId,
            messageId: "m-ai",
            turnId: TURN,
            userMessageId: "m-user",
            assistantMessageId: "m-ai",
            content: "Hello from the pod",
          };
        },
      }),
    },
  };
});

const USER = "11111111-1111-4111-8111-111111111111";
const WS_A = "22222222-2222-4222-8222-222222222222";
const WS_B = "33333333-3333-4333-8333-333333333333";
const CHANNEL = "44444444-4444-4444-8444-444444444444";
const TURN = "55555555-5555-4555-8555-555555555555";
const REQUEST = "66666666-6666-4666-8666-666666666666";

import { runWithGrant, type KeyGrant } from "@synap/database";
import { permits } from "@synap/governance-policy/grants";
import { intersectKeyGrants } from "../../../services/grant-intersection.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { registerChatRoutes } from "./chat.js";

function app(opts: { agentUserId?: string; keyType?: string } = {}): HubHono {
  const a: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  a.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.write", "hub-protocol.read"]);
    c.set("userId", USER);
    if (opts.agentUserId) c.set("agentUserId", opts.agentUserId);
    if (opts.keyType) c.set("keyType", opts.keyType);
    await next();
  });
  registerChatRoutes(a);
  return a;
}

const grantIn = (workspaceIds: string[] | null): KeyGrant => ({
  scopes: [
    {
      permissions: ["chat.stream"],
      workspaceIds,
      projectIds: null,
      entityIds: null,
    },
  ],
  clientId: "app-1",
});

function call(
  grant: KeyGrant,
  path: string,
  init: { method: string; body?: unknown },
  a: HubHono = app()
): Promise<Response> {
  return runWithGrant(grant, () =>
    Promise.resolve(
      a.request(`https://pod.test${path}`, {
        method: init.method,
        headers: { "content-type": "application/json" },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    )
  );
}

const startBody = (extra: Record<string, unknown> = {}) => ({
  clientRequestId: REQUEST,
  content: "hello",
  channelId: CHANNEL,
  workspaceId: WS_A,
  ...extra,
});

function journalOf(turnId: string) {
  return h.events.filter((e) => e.turnId === turnId);
}

beforeEach(() => {
  h.turns.clear();
  h.events.length = 0;
  h.calls.length = 0;
  h.release = Promise.resolve();
  h.channel = { userId: USER, channelType: "thread", workspaceId: WS_A };
  h.gate.mockReset().mockResolvedValue({ open: true });
  h.abort.mockClear();
  h.createThread.mockClear();
  h.ownConversation.mockReset().mockResolvedValue(true);
  h.recentTurns.mockReset().mockResolvedValue(0);
  h.limit
    .mockReset()
    .mockResolvedValue({ source: "grant", permissions: ["*"] });
  h.target
    .mockReset()
    .mockResolvedValue({ ok: true, workspaceId: WS_A, channelId: CHANNEL });
});

describe("POST /api/hub/chat/turns: an app runs a durable turn", () => {
  it("streams AI-SDK v1 frames, journals each one, and runs as the person with appTurn set by the door", async () => {
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      // The body cannot set appTurn, nor reach another channel, agent or parent.
      body: startBody({
        appTurn: false,
        agentHandle: "cto",
        parentChannelId: WS_B,
        onboardingSkill: "onboard",
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    const text = await res.text();
    expect(text).toContain('"type":"text-delta"');
    expect(text).toContain("Hello from the pod");
    expect(text).toContain('"type":"finish"');

    expect(
      journalOf(TURN).map((e) => (e.payload as { type: string }).type)
    ).toEqual(["start", "delta", "complete"]);
    expect(h.calls).toHaveLength(1);
    const { ctx, input } = h.calls[0]!;
    expect(ctx).toMatchObject({
      userId: USER,
      authenticated: true,
      appTurn: true,
      workspaceId: WS_A,
    });
    expect(ctx.isHubProtocol).toBeUndefined();
    expect(input).toMatchObject({
      clientRequestId: REQUEST,
      content: "hello",
      channelId: CHANNEL,
      workspaceId: WS_A,
    });
    for (const key of [
      "appTurn",
      "agentHandle",
      "parentChannelId",
      "onboardingSkill",
    ]) {
      expect(input).not.toHaveProperty(key);
    }
  });

  it("requires clientRequestId: a retry must never run the model twice", async () => {
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: { content: "hello", workspaceId: WS_A },
    });
    expect(res.status).toBe(400);
    expect(h.calls).toHaveLength(0);
  });
});

describe("after a disconnect, the app replays the turn", () => {
  it("the events door returns what the reader missed, and the same clientRequestId reconnects without a second model run", async () => {
    let release!: () => void;
    h.release = new Promise<void>((r) => (release = r));
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain('"type":"text-start"');
    expect(first).not.toContain("Hello from the pod");
    // The tab closes; the turn runs on and keeps journaling.
    await reader.cancel();
    release();
    await vi.waitFor(() => expect(journalOf(TURN)).toHaveLength(3));

    const replay = await call(
      grantIn([WS_A]),
      `/chat/turns/${TURN}/events?after=1`,
      { method: "GET" }
    );
    expect(replay.status).toBe(200);
    expect(replay.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    const missed = await replay.text();
    expect(missed).toContain("Hello from the pod");
    expect(missed).toContain('"type":"finish"');
    expect(missed).not.toContain('"type":"text-start"');

    const again = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    expect(again.status).toBe(200);
    expect(await again.text()).toContain("Hello from the pod");
    // The reconnect reads the journal; the store holds one turn, one journal.
    expect(h.turns.size).toBe(1);
    expect(journalOf(TURN)).toHaveLength(3);
  });

  it("a bad `after` is a 400", async () => {
    const res = await call(
      grantIn([WS_A]),
      `/chat/turns/${TURN}/events?after=-1`,
      {
        method: "GET",
      }
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /api/hub/chat/turns/:turnId/cancel", () => {
  it("marks the running turn cancelled and aborts its AI call", async () => {
    h.turns.set(TURN, {
      id: TURN,
      channelId: CHANNEL,
      userId: USER,
      requestId: REQUEST,
      status: "running",
      cancelRequested: false,
    });
    const res = await call(grantIn([WS_A]), `/chat/turns/${TURN}/cancel`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ turnId: TURN, cancelled: true });
    expect(h.turns.get(TURN)!.cancelRequested).toBe(true);
    expect(h.abort).toHaveBeenCalledWith(TURN);
  });
});

describe("the app's grant decides whether it may start or follow a turn", () => {
  it("no chat.stream in the turn's workspace: 403, no gate, no turn", async () => {
    const res = await call(grantIn([WS_B]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    expect(res.status).toBe(403);
    expect(h.gate).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(0);
    expect(h.turns.size).toBe(0);
  });

  it("a conversation whose own workspace is outside the grant: 403", async () => {
    h.channel = { userId: USER, channelType: "thread", workspaceId: WS_B };
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    expect(res.status).toBe(403);
    expect(h.calls).toHaveLength(0);
  });

  it("cannot replay or cancel a turn in a workspace outside the grant", async () => {
    h.turns.set(TURN, {
      id: TURN,
      channelId: CHANNEL,
      userId: USER,
      requestId: REQUEST,
      status: "running",
      cancelRequested: false,
    });
    h.events.push({ turnId: TURN, seq: 1, payload: { type: "start" } });
    const events = await call(grantIn([WS_B]), `/chat/turns/${TURN}/events`, {
      method: "GET",
    });
    expect(events.status).toBe(404);
    const cancel = await call(grantIn([WS_B]), `/chat/turns/${TURN}/cancel`, {
      method: "POST",
    });
    expect(cancel.status).toBe(404);
    expect(h.turns.get(TURN)!.cancelRequested).toBe(false);
  });

  it("the person's pod-wide AI thread: followed by any grant that may chat somewhere", async () => {
    h.channel = { userId: USER, channelType: "personal", workspaceId: null };
    h.turns.set(TURN, {
      id: TURN,
      channelId: CHANNEL,
      userId: USER,
      requestId: REQUEST,
      status: "completed",
      cancelRequested: false,
    });
    const ok = await call(grantIn([WS_B]), `/chat/turns/${TURN}/events`, {
      method: "GET",
    });
    expect(ok.status).toBe(200);
    const none: KeyGrant = {
      scopes: [
        {
          permissions: ["entity.read"],
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: "app-1",
    };
    const refused = await call(none, `/chat/turns/${TURN}/events`, {
      method: "GET",
    });
    expect(refused.status).toBe(404);
  });
});

const AGENT = "77777777-7777-4777-8777-777777777777";
const SYNAP_AI = "99999999-9999-4999-8999-999999999999";
/** An outside AI's key: a grant of its own (not an app's). */
const agentGrant: KeyGrant = {
  scopes: [
    {
      permissions: ["chat.stream", "entity.note.read"],
      workspaceIds: [WS_A],
      projectIds: null,
      entityIds: null,
    },
  ],
  clientId: null,
};

describe("an outside AI runs a Synap AI turn (decision 4)", () => {
  it("starts the turn; the context carries the agent, its name and ITS grant beside appTurn, set by the door", async () => {
    const res = await call(
      agentGrant,
      "/chat/turns",
      // The body cannot claim to be someone else's turn.
      {
        method: "POST",
        body: startBody({ outsideAgentTurn: { agentUserId: SYNAP_AI } }),
      },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Hello from the pod");
    expect(h.calls).toHaveLength(1);
    const { ctx, input } = h.calls[0]!;
    expect(ctx).toMatchObject({
      userId: USER,
      appTurn: true,
      outsideAgentTurn: {
        agentUserId: AGENT,
        agentName: "Claude Code",
        callerGrant: agentGrant,
      },
    });
    expect(input).not.toHaveProperty("outsideAgentTurn");
    expect(h.ownConversation).toHaveBeenCalledWith({
      channelId: CHANNEL,
      agentUserId: AGENT,
    });
  });

  it("a HELD AI's legacy `*` key: the turn carries its capabilities, so a write past them is outside the turn's grant", async () => {
    h.limit.mockResolvedValue({
      source: "capabilities",
      permissions: ["chat.stream", "entity.note.create"],
    });
    const star: KeyGrant = {
      scopes: [
        {
          permissions: ["*"],
          workspaceIds: null,
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    };
    const res = await call(
      star,
      "/chat/turns",
      { method: "POST", body: startBody() },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    expect(res.status).toBe(200);
    await res.text();
    expect(h.limit).toHaveBeenCalledWith(AGENT);
    const carried = (
      h.calls[0]!.ctx.outsideAgentTurn as { callerGrant: KeyGrant | null }
    ).callerGrant!;
    // What every call of the turn is bounded by: Synap AI's ceiling (here
    // unbounded) ∩ the carried grant, as hub auth computes it.
    const turn = intersectKeyGrants(star, carried);
    const write = (action: string) =>
      turn.scopes.some((scope) =>
        permits(scope, {
          subject: "entity",
          qualifier: "note",
          action,
          workspaceId: WS_A,
        })
      );
    expect(write("create")).toBe(true);
    expect(write("update")).toBe(false);
    expect(write("delete")).toBe(false);
  });

  it("a person's own turn (no agent) carries no outsideAgentTurn", async () => {
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    expect(res.status).toBe(200);
    await res.text();
    expect(h.calls[0]!.ctx).not.toHaveProperty("outsideAgentTurn");
    expect(h.ownConversation).not.toHaveBeenCalled();
  });

  it("only the turn that makes its conversation says it is new, and the body cannot say it", async () => {
    const existing = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody({ newThread: true }),
    });
    expect(existing.status).toBe(200);
    await existing.text();
    expect(h.calls.at(-1)!.ctx).not.toHaveProperty("newThread");
    expect(h.calls.at(-1)!.input).not.toHaveProperty("newThread");

    h.turns.clear();
    h.target.mockResolvedValueOnce({
      ok: true,
      workspaceId: WS_A,
      channelId: CHANNEL,
      create: true,
    });
    const made = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: {
        clientRequestId: "5b0f7c1e-6d1f-4c52-9a55-0d2f6a1f9c11",
        content: "hello",
        workspaceId: WS_A,
        newChannelId: CHANNEL,
      },
    });
    expect(made.status).toBe(200);
    await made.text();
    expect(h.calls).toHaveLength(2);
    expect(h.calls.at(-1)!.ctx).toMatchObject({
      appTurn: true,
      newThread: true,
    });
  });

  it("naming no conversation starts its OWN new one (never the person's AI thread), the same one on a retry", async () => {
    const body = {
      clientRequestId: REQUEST,
      content: "hello",
      workspaceId: WS_A,
    };
    const first = await call(
      agentGrant,
      "/chat/turns",
      { method: "POST", body },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    await first.text();
    const second = await call(
      agentGrant,
      "/chat/turns",
      { method: "POST", body },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    await second.text();
    const asked = h.target.mock.calls.map(
      (args) => (args as unknown[])[2] as Record<string, unknown>
    );
    expect(asked).toHaveLength(2);
    expect(asked[0]!.newChannelId).toMatch(/^[0-9a-f-]{36}$/);
    expect(asked[0]!.channelId).toBeUndefined();
    expect(asked[1]!.newChannelId).toBe(asked[0]!.newChannelId);
  });

  it("a conversation where anyone else spoke (the person's own): 403, no turn", async () => {
    h.ownConversation.mockResolvedValue(false);
    const res = await call(
      agentGrant,
      "/chat/turns",
      { method: "POST", body: startBody() },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    expect(res.status).toBe(403);
    expect(h.calls).toHaveLength(0);
  });

  it("past 3 turns in 10 minutes for this AI and person: 429, no turn", async () => {
    h.recentTurns.mockResolvedValue(3);
    const res = await call(
      agentGrant,
      "/chat/turns",
      { method: "POST", body: startBody() },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    expect(res.status).toBe(429);
    expect(h.recentTurns).toHaveBeenCalledWith({
      userId: USER,
      agentUserId: AGENT,
    });
    expect(h.calls).toHaveLength(0);
  });

  it("a grant without chat.stream in the turn's workspace: 403, as an app's", async () => {
    const res = await call(
      {
        ...agentGrant,
        scopes: [{ ...agentGrant.scopes[0]!, workspaceIds: [WS_B] }],
      },
      "/chat/turns",
      { method: "POST", body: startBody() },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    expect(res.status).toBe(403);
    expect(h.calls).toHaveLength(0);
  });

  it("the AI service's own key and Synap AI's own key never start a turn: 403", async () => {
    for (const a of [
      app({ agentUserId: SYNAP_AI, keyType: "is_internal" }),
      app({ keyType: "is_internal" }),
      app({ agentUserId: SYNAP_AI, keyType: "service" }),
    ]) {
      const res = await call(
        agentGrant,
        "/chat/turns",
        { method: "POST", body: startBody() },
        a
      );
      expect(res.status).toBe(403);
    }
    expect(h.calls).toHaveLength(0);
  });

  it("follows only its own turns: a turn in a conversation it does not own reads as not found", async () => {
    h.turns.set(TURN, {
      id: TURN,
      channelId: CHANNEL,
      userId: USER,
      requestId: REQUEST,
      status: "completed",
      cancelRequested: false,
    });
    h.ownConversation.mockResolvedValue(false);
    const res = await call(
      agentGrant,
      `/chat/turns/${TURN}/events`,
      { method: "GET" },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    expect(res.status).toBe(404);
  });

  it("the deprecated /chat/stream refuses an agent (it has none of these bounds)", async () => {
    const res = await call(
      agentGrant,
      "/chat/stream",
      { method: "POST", body: { content: "hello", workspaceId: WS_A } },
      app({ agentUserId: AGENT, keyType: "agent" })
    );
    expect(res.status).toBe(403);
  });
});

describe("what an app's turn never reaches", () => {
  it("a group room (other agents answer there): 404", async () => {
    h.channel = { userId: USER, channelType: "group", workspaceId: WS_A };
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    expect(res.status).toBe(404);
    expect(h.calls).toHaveLength(0);
  });

  it("a clientRequestId that names the person's turn in another chat: 409, nothing replayed", async () => {
    h.turns.set(TURN, {
      id: TURN,
      channelId: "88888888-8888-4888-8888-888888888888",
      userId: USER,
      requestId: REQUEST,
      status: "completed",
      cancelRequested: false,
    });
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    expect(res.status).toBe(409);
    expect(h.calls).toHaveLength(0);
  });

  it("Synap AI not connected: the gate's refusal, before any turn", async () => {
    h.gate.mockResolvedValue({
      open: false,
      status: 409,
      body: { error: "Connect Synap AI", code: "SYNAP_AI_NOT_CONNECTED" },
    });
    const res = await call(grantIn([WS_A]), "/chat/turns", {
      method: "POST",
      body: startBody(),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "SYNAP_AI_NOT_CONNECTED" });
    expect(h.calls).toHaveLength(0);
  });
});
