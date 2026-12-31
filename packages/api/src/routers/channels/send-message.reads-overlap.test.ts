/**
 * chat.sendMessage — the reads between the `start` frame and the request to the AI service run TOGETHER, in the order
 * the steps used to run when they fail, and never ahead of a write or a refusal that came before them.
 *
 * Driven through the REAL procedure (real input schema, real gate). Mocked at the edges, as in
 * `send-message.group-room.test.ts`: the IO edges, the AI service's choice, the personal AI, the personality, the tools
 * of the space and the agent's overrides are deferred reads the test answers by hand (no timers).
 *
 * What it pins:
 *  - the personal AI and the AI service's choice start together, and share ONE read of the personal AI;
 *  - the space's tools, the personality and the agent's overrides start together, after the first pair has answered;
 *  - NEGATIVE CONTROL: the personal AI's find-or-create (it may write) never starts before the user message is stored,
 *    and a refused personality pick stores nothing and starts none of these reads;
 *  - when two reads fail, the one that failed first before still decides the answer (the service's choice, then the
 *    overrides), whichever answers first;
 *  - a read that fails with nobody awaiting it is not an unhandled rejection;
 *  - the channel's assigned agent is read once, not twice (and read again when the first read failed).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  order: [] as string[],
  channel: null as Record<string, unknown> | null,
  ensure: vi.fn(),
  service: vi.fn(),
  mcp: vi.fn(),
  personality: vi.fn(),
  overrides: vi.fn(),
  agentById: vi.fn(),
  streamRequests: [] as Array<Record<string, unknown>>,
}));

// A person's team role (interaction acts) is not under test here: nobody's
// role says anything. Pinned in role-interaction.pglite.test.ts.
vi.mock("../../utils/role-interaction.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertRoleMayInteract: async () => undefined,
  assertRoleMayPostIn: async () => undefined,
  assertRoleMayPostToChannel: async () => undefined,
  assertRoleMayAnswerSession: async () => undefined,
}));
vi.mock("../../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../trpc.js")>();
  return { ...actual, protectedProcedure: actual.t.procedure };
});
vi.mock("../../middleware/ai-rate-limit.js", async (importOriginal) => {
  const { t } =
    await vi.importActual<typeof import("../../trpc.js")>("../../trpc.js");
  return {
    ...(await importOriginal<
      typeof import("../../middleware/ai-rate-limit.js")
    >()),
    aiRateLimitMiddleware: t.middleware(({ next }) => next()),
  };
});
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const chain = () => {
    const b: Record<string, unknown> = {};
    for (const k of ["from", "where", "limit", "innerJoin", "orderBy"]) {
      b[k] = () => b;
    }
    (b as { then: unknown }).then = (resolve: (v: unknown) => void) =>
      resolve([]);
    return b;
  };
  return {
    ...actual,
    agentOverridesForTurn: (...a: unknown[]) => m.overrides(...a),
    AgentRepository: class {
      getById(id: string) {
        return m.agentById(id);
      }
    },
    oweMessageEvent: vi.fn(async () => null),
    dispatchMessageEvent: vi.fn(async () => undefined),
    db: {
      async transaction(fn: (tx: unknown) => Promise<unknown>) {
        return fn(this);
      },
      query: {
        channels: { findFirst: vi.fn(async () => m.channel) },
        focusSessions: { findFirst: vi.fn(async () => undefined) },
      },
      select: vi.fn(() => chain()),
      insert: vi.fn(() => ({
        values: vi.fn(async (row: Record<string, unknown>) => {
          m.order.push("insert");
          m.inserted.push(row);
        }),
      })),
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  getBoss: vi.fn(),
  oweEvent: vi.fn(async () => ({
    id: "owed-1",
    type: "channel_message.created.completed",
    duplicate: false,
  })),
  dispatchOwed: vi.fn(async () => 0),
}));
vi.mock("../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/intelligence-routing.js")
  >()),
  resolveIntelligenceService: (...a: unknown[]) => m.service(...a),
}));
vi.mock("../../services/focus-sessions/session-answer.js", async (orig) => ({
  ...(await orig<
    typeof import("../../services/focus-sessions/session-answer.js")
  >()),
  recordOwnerRoomReply: vi.fn(async () => ({ status: "no_session" })),
}));
vi.mock("../../services/intake/capture-room.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../services/intake/capture-room.js")
  >()),
  planCaptureCommentTurn: vi.fn(async () => null),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/chat-realtime-broadcast.js")
  >()),
  emitChatEvent: vi.fn(),
}));
vi.mock(
  "../../services/chat-turns/chat-turn-store.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../services/chat-turns/chat-turn-store.js")
    >()),
    getChatTurnByRequest: vi.fn(async () => undefined),
    createOrGetChatTurnWithUserMessage: vi.fn(
      async (p: { turn: Record<string, unknown> }) => {
        m.order.push("insert");
        return {
          turn: { id: "turn-1", ...p.turn },
          created: true,
          owed: null,
          owedFacts: [],
        };
      }
    ),
    finishChatTurn: vi.fn(async () => undefined),
  })
);
vi.mock("../../utils/personal-agent-user.js", () => ({
  ensurePersonalAgentUser: (...a: unknown[]) => m.ensure(...a),
}));
vi.mock("../../services/personalities/personalities.js", () => ({
  resolveTurnPersonality: (...a: unknown[]) => m.personality(...a),
}));
vi.mock("./helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./helpers.js")>()),
  resolveAgentId: vi.fn(async () => "9b0f7a52-3c61-4d0e-8f7e-5a1c2b3c4d5e"),
  getMcpServersForWorkspace: (...a: unknown[]) => m.mcp(...a),
  usesInternalSessionBoundary: () => false,
}));

import { router } from "../../trpc.js";
import { ChannelType, ChannelStatus } from "@synap/database/schema";
import { sendMessageProcedure } from "./send-message.js";

const CHANNEL = "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";
const WS = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const AGENT = "a1b2c3d4-0000-4000-8000-0000000000aa";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((r) => setImmediate(r));

const send = (input: Record<string, unknown> = {}) =>
  router({ send: sendMessageProcedure })
    .createCaller({
      userId: "user-1",
      authenticated: true,
      workspaceId: null,
    } as never)
    .send({
      channelId: CHANNEL,
      content: "Bonjour",
      workspaceId: WS,
      clientRequestId: "6d1f7e0a-1b2c-4d3e-8f4a-5b6c7d8e9f01",
      ...input,
    } as never)
    .then(
      () => ({ error: undefined as unknown }),
      (error: unknown) => ({ error })
    );

type Pending = ReturnType<typeof arm>;
/** Every read answers when the test says so. */
function arm() {
  const d = {
    ensure: deferred<string>(),
    service: deferred<unknown>(),
    mcp: deferred<unknown[]>(),
    personality: deferred<unknown>(),
    overrides: deferred<unknown>(),
  };
  m.ensure.mockImplementation(() => {
    m.order.push("ensure");
    return d.ensure.promise;
  });
  m.service.mockReturnValue(d.service.promise);
  m.mcp.mockReturnValue(d.mcp.promise);
  m.personality.mockReturnValue(d.personality.promise);
  m.overrides.mockReturnValue(d.overrides.promise);
  return d;
}
const throwingService = () => ({
  client: {
    sendMessageStream: (req: Record<string, unknown>) => {
      m.streamRequests.push(req);
      throw new Error("stream not under test");
    },
    sendMessage: async () => {
      throw new Error("stream not under test");
    },
  },
  serviceId: "svc",
  agentUserId: "service-agent",
});
const answerFirstPair = (d: Pending) => {
  d.ensure.resolve("personal-ai");
  d.service.resolve(throwingService());
};
const answerSecondStage = (d: Pending) => {
  d.mcp.resolve([]);
  d.personality.resolve({ ok: true, personality: null });
  d.overrides.resolve(null);
};

beforeEach(() => {
  vi.clearAllMocks();
  m.inserted.length = 0;
  m.order.length = 0;
  m.streamRequests.length = 0;
  m.agentById.mockResolvedValue({
    id: AGENT,
    active: true,
    slug: "researcher",
  });
  // An app's-style own thread answered by an assigned agent.
  m.channel = {
    id: CHANNEL,
    userId: "user-1",
    workspaceId: WS,
    channelType: ChannelType.THREAD,
    status: ChannelStatus.ACTIVE,
    assignedAgentId: AGENT,
    senderAgentId: null,
    contextObjectType: null,
    contextObjectId: null,
    mcpServerIds: null,
  };
});

describe("chat.sendMessage — the reads before the request to the AI service", () => {
  it("overlap: the personal AI and the AI service's choice start together and share ONE read; the tools, personality and overrides start together after", async () => {
    const d = arm();
    const out = send();
    await tick();
    expect(m.ensure).toHaveBeenCalledTimes(1);
    expect(m.service).toHaveBeenCalledTimes(1);
    // Both asked before either answered; the service's choice got the SAME read.
    const ctx = m.service.mock.calls[0]![0] as {
      personalAgentUserId: Promise<string | undefined>;
    };
    expect(ctx).toMatchObject({ userId: "user-1", capability: "chat" });
    expect(ctx.personalAgentUserId).toBeInstanceOf(Promise);
    // ...and the second stage waits for the first pair, as the steps' outputs do.
    expect(m.mcp).not.toHaveBeenCalled();
    expect(m.overrides).not.toHaveBeenCalled();

    answerFirstPair(d);
    await tick();
    expect(m.mcp).toHaveBeenCalledTimes(1);
    expect(m.personality).toHaveBeenCalledTimes(1);
    expect(m.overrides).toHaveBeenCalledTimes(1);
    expect(m.overrides).toHaveBeenCalledWith({
      userId: "user-1",
      workspaceId: WS,
      agentType: "researcher",
    });
    expect(m.streamRequests).toHaveLength(0); // nothing answered yet

    answerSecondStage(d);
    await out;
    expect(m.streamRequests).toHaveLength(1);
  });

  it("the shared read is the personal AI's, and a failed find-or-create does not fail the turn", async () => {
    const d = arm();
    const out = send();
    await tick();
    const ctx = m.service.mock.calls[0]![0] as {
      personalAgentUserId: Promise<string | undefined>;
    };
    d.ensure.reject(new Error("db down"));
    await expect(ctx.personalAgentUserId).resolves.toBeUndefined();
    d.service.resolve(throwingService());
    await tick();
    answerSecondStage(d);
    await out;
    expect(m.streamRequests).toHaveLength(1); // the turn went on
  });

  it("NEGATIVE CONTROL: the personal AI's find-or-create (a write) starts after the user message is stored", async () => {
    const d = arm();
    const out = send();
    await tick();
    expect(m.order).toEqual(["insert", "ensure"]);
    answerFirstPair(d);
    await tick();
    answerSecondStage(d);
    await out;
  });

  it("NEGATIVE CONTROL: a refused personality pick stores nothing and starts none of these reads", async () => {
    arm();
    m.personality.mockResolvedValue({
      ok: false,
      error: "No such personality",
    });
    const { error } = await send({ personality: "nobody" });
    expect(error).toMatchObject({ code: "BAD_REQUEST" });
    expect(m.order).toEqual([]);
    expect(m.ensure).not.toHaveBeenCalled();
    expect(m.service).not.toHaveBeenCalled();
    expect(m.mcp).not.toHaveBeenCalled();
    expect(m.overrides).not.toHaveBeenCalled();
  });

  it("NEGATIVE CONTROL: a channel the person cannot see stores nothing and reads none of them", async () => {
    arm();
    m.channel = null;
    const { error } = await send();
    expect(error).toMatchObject({ code: "NOT_FOUND" });
    expect(m.order).toEqual([]);
    expect(m.ensure).not.toHaveBeenCalled();
    expect(m.service).not.toHaveBeenCalled();
  });

  it("two failures: the AI service's choice decides, though the overrides' failure came first", async () => {
    const d = arm();
    const out = send();
    await tick();
    d.ensure.resolve("personal-ai");
    // The service's choice fails LATE, but before anything else is read (it is the first stage).
    d.service.reject(new Error("service choice failed"));
    await tick();
    expect((await out).error).toMatchObject({
      message: "service choice failed",
    });
    expect(m.overrides).not.toHaveBeenCalled(); // never reached, as before
  });

  it("two failures in the second stage: the overrides' failure is the answer; a tools failure is swallowed", async () => {
    const d = arm();
    const out = send();
    await tick();
    answerFirstPair(d);
    await tick();
    d.overrides.reject(new Error("overrides failed")); // first to fail, nobody awaits it yet
    d.mcp.reject(new Error("tools failed")); // non-critical, as before
    d.personality.resolve({ ok: true, personality: null });
    expect((await out).error).toMatchObject({ message: "overrides failed" });
  });

  it("a read that fails while another is still awaited is not an unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const d = arm();
      const out = send();
      await tick();
      answerFirstPair(d);
      await tick();
      d.overrides.reject(new Error("overrides failed")); // nobody awaits it yet: the tools read comes first
      await tick();
      await tick();
      expect(unhandled).not.toHaveBeenCalled();
      d.mcp.resolve([]);
      d.personality.resolve({ ok: true, personality: null });
      expect((await out).error).toMatchObject({ message: "overrides failed" });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("the channel's assigned agent is read once; a first read that failed is read again", async () => {
    const d = arm();
    const out = send();
    await tick();
    answerFirstPair(d);
    await tick();
    answerSecondStage(d);
    await out;
    expect(m.agentById).toHaveBeenCalledTimes(1);
    expect(m.agentById).toHaveBeenCalledWith(AGENT);

    // The first read fails (non-fatal there): the later one still has to answer.
    m.agentById.mockReset();
    m.agentById
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValueOnce({ id: AGENT, active: true, slug: "critic" });
    const e = arm();
    const again = send({
      clientRequestId: "6d1f7e0a-1b2c-4d3e-8f4a-5b6c7d8e9f02",
    });
    await tick();
    answerFirstPair(e);
    await tick();
    answerSecondStage(e);
    await again;
    expect(m.agentById).toHaveBeenCalledTimes(2);
    expect(m.overrides).toHaveBeenLastCalledWith({
      userId: "user-1",
      workspaceId: WS,
      agentType: "critic",
    });
  });
});
