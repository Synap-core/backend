/**
 * An app's chat is ONE pod conversation per chat, and its answer is the pod's to keep. Driven through the real handler
 * and the real stream wrapper; what is asserted is what reaches the client, the channel door and the message writer:
 *  - `newChannelId` that does not exist yet: the thread is made (titled from the message) only once the turn is cleared
 *    to run, before the turn is reserved; made by someone else meanwhile: 404 and nothing reserved;
 *  - `channelId` and `newChannelId` together: 400;
 *  - the turn's first frame names the channel it runs in;
 *  - the AI's answer is written in that channel as the reply to the person's message (its reserved id), after the stream.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const spies = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    begin: vi.fn(),
    target: vi.fn(),
    create: vi.fn(),
    persist: vi.fn(),
    fetch: vi.fn(),
    finish: vi.fn(),
  };
});

vi.mock("../synap-ai-ceiling.js", () => ({
  synapAiGate: async () => ({ open: true }),
}));
vi.mock("../../utils/resolve-chat-target.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveChatTarget: (...a: unknown[]) => spies.target(...a),
  createChatThread: (...a: unknown[]) => spies.create(...a),
}));
vi.mock("../../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: async () => ({
    endpoint: "https://is.test",
    serviceApiKey: "is-key",
  }),
}));
vi.mock("../../utils/pod-callback.js", () => ({ getPodCallback: () => ({}) }));
vi.mock("../../utils/personal-agent-user.js", () => ({
  ensurePersonalAgentUser: async () => "synap-ai",
}));
// The turn's personality is not under test here (stream-chat-request.model.test.ts).
vi.mock("../personalities/personalities.js", () => ({
  resolveTurnPersonalityForDoor: async () => ({ ok: true, personality: null }),
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  agentOverridesForTurn: async () => null,
  isDelegationHeaders: () => ({}),
  persistAssistantReply: (...a: unknown[]) => spies.persist(...a),
}));
vi.mock("./chat-turn-store.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  finishChatTurn: (...a: unknown[]) => spies.finish(...a),
}));
vi.mock("./external-durable-turn.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  beginExternalDurableTurn: (...a: unknown[]) => spies.begin(...a),
}));

const { handleChatStream } = await import("./stream-chat-request.js");

const NEW = "6f0c1a52-8f1e-4a55-9a43-2f6f1c0e7b11";
const EXISTING = "0b7d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c4";
const frame = (f: unknown) => `data: ${JSON.stringify(f)}\n\n`;

async function post(body: Record<string, unknown>) {
  const app = new Hono();
  app.post("/chat/stream", (c) => handleChatStream(c, { userId: "person" }));
  return app.request("https://pod.test/chat/stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "Plan my week\nwith details", ...body }),
  });
}

beforeEach(() => {
  spies.begin.mockReset().mockResolvedValue({
    created: true,
    turn: {
      id: "turn-1",
      requestId: "req-1",
      status: "running",
      userMessageId: "user-msg",
      assistantMessageId: "ai-msg",
    },
  });
  spies.target.mockReset().mockResolvedValue({
    ok: true,
    workspaceId: "ws",
    channelId: NEW,
    create: true,
  });
  spies.create.mockReset().mockResolvedValue(true);
  spies.persist
    .mockReset()
    .mockResolvedValue({ assistantId: "ai-msg", previousHash: "p", hash: "h" });
  spies.finish.mockReset().mockResolvedValue(undefined);
  spies.fetch
    .mockReset()
    .mockImplementation(
      async () =>
        new Response(
          new Blob([
            frame({ type: "content", content: "Mon" }),
            frame({ type: "content", content: "day: rest" }),
            frame({ type: "complete", data: { content: "Monday: rest" } }),
          ]).stream(),
          { status: 200 }
        )
    );
  vi.stubGlobal("fetch", spies.fetch);
});

describe("an app chat is one pod conversation", () => {
  it("a new conversation is made before the turn is reserved, and the first frame names it", async () => {
    const res = await post({
      newChannelId: NEW,
      workspaceId: "11111111-1111-4111-8111-111111111111",
    });
    expect(res.status).toBe(200);
    expect(spies.target).toHaveBeenCalledWith(
      expect.anything(),
      "person",
      expect.objectContaining({ newChannelId: NEW })
    );
    expect(spies.create).toHaveBeenCalledWith(expect.anything(), {
      id: NEW,
      userId: "person",
      workspaceId: "ws",
      title: "Plan my week",
    });
    expect(spies.create.mock.invocationCallOrder[0]).toBeLessThan(
      spies.begin.mock.invocationCallOrder[0]!
    );
    expect(spies.begin).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: NEW })
    );
    const text = await res.text();
    const first = JSON.parse(text.split("\n\n")[0]!.slice("data: ".length));
    expect(first).toMatchObject({
      type: "turn",
      turnId: "turn-1",
      channelId: NEW,
    });
  });

  it("the IS answer is written in the conversation as the reply to the person's message", async () => {
    const res = await post({ newChannelId: NEW });
    await res.text();
    for (let t = 0; t < 50 && spies.persist.mock.calls.length === 0; t++)
      await new Promise((r) => setTimeout(r, 10));
    expect(spies.persist).toHaveBeenCalledTimes(1);
    expect(spies.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        assistantId: "ai-msg",
        channelId: NEW,
        userMessageId: "user-msg",
        triggerContent: "Plan my week\nwith details",
        content: "Monday: rest",
        userId: "person",
      })
    );
    expect(spies.persist.mock.calls[0]![0].metadata).not.toHaveProperty(
      "incomplete"
    );
  });

  it("an existing conversation is continued, never made again", async () => {
    spies.target.mockResolvedValue({
      ok: true,
      workspaceId: "ws",
      channelId: EXISTING,
    });
    const res = await post({ newChannelId: EXISTING });
    await res.body?.cancel();
    expect(res.status).toBe(200);
    expect(spies.create).not.toHaveBeenCalled();
    expect(spies.begin).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: EXISTING })
    );
  });

  it("an id taken meanwhile by a channel that is not the person's thread: 404, nothing reserved", async () => {
    spies.create.mockResolvedValue(false);
    const res = await post({ newChannelId: NEW });
    // A body the test does not read is cancelled: an unread stream would hold the worker open.
    await res.body?.cancel();
    expect(res.status).toBe(404);
    expect(spies.begin).not.toHaveBeenCalled();
    expect(spies.fetch).not.toHaveBeenCalled();
  });

  it("channelId and newChannelId together: 400 before anything is resolved", async () => {
    const res = await post({ newChannelId: NEW, channelId: EXISTING });
    await res.body?.cancel();
    expect(res.status).toBe(400);
    expect(spies.target).not.toHaveBeenCalled();
  });

  it("an answer with no text writes nothing", async () => {
    spies.fetch.mockImplementation(
      async () =>
        new Response(
          new Blob([frame({ type: "error", error: "boom" })]).stream(),
          { status: 200 }
        )
    );
    const res = await post({ newChannelId: NEW });
    await res.text();
    for (let t = 0; t < 30 && spies.finish.mock.calls.length === 0; t++)
      await new Promise((r) => setTimeout(r, 10));
    expect(spies.finish).toHaveBeenCalled();
    expect(spies.persist).not.toHaveBeenCalled();
  });
});
