/**
 * The durable turn door writes ONE timing line per turn, with the marks it can see (the frames) and the ones code far
 * below it records through `currentTurnTimer()` (the request to the AI service). `channels.sendMessage` is a fake that
 * broadcasts through the real observer, as the real one does.
 */
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    lines: [] as Array<[Record<string, unknown>, string]>,
    clock: { t: 10_000 },
    sendMessage: vi.fn(),
  };
});

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: (o: Record<string, unknown>, m: string) => h.lines.push([o, m]),
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  }),
}));
vi.mock("../../routers/channels.js", () => ({
  channelSendMessageInputSchema: {},
  channelsRouter: {
    createCaller: () => ({
      sendMessage: (...a: unknown[]) => h.sendMessage(...a),
    }),
  },
}));
vi.mock("./chat-turn-store.js", () => ({
  appendChatTurnEvent: async () => undefined,
  getChatTurnEvents: async () => [],
  getChatTurnForUser: async () => undefined,
  requestChatTurnCancellation: async () => undefined,
}));
vi.mock("./chat-turn-runtime.js", () => ({ abortActiveChatTurn: () => true }));

const { streamChatTurn } = await import("./turn-door.js");
const { currentTurnTimer } = await import("./chat-turn-timing.js");
const { notifyChatTurnObserver } =
  await import("../../utils/chat-turn-observer.js");

const broadcast = (data: Record<string, unknown>) =>
  notifyChatTurnObserver({
    event: "chat:stream",
    data: { threadId: "chan-1", ...data },
    workspaceId: null,
    userId: "person",
    channelId: "chan-1",
  } as never);

async function runTurn(appTurn: boolean) {
  const app = new Hono();
  app.post("/turn", (c) =>
    streamChatTurn(c, {
      context: { appTurn } as never,
      input: {} as never,
      userId: "person",
      receivedAt: h.clock.t,
    })
  );
  const res = await app.request("/turn", { method: "POST" });
  return res.text();
}

beforeEach(() => {
  h.lines.length = 0;
  h.sendMessage.mockReset();
  h.clock.t = 10_000;
  vi.spyOn(Date, "now").mockImplementation(() => h.clock.t);
});

describe("the turn door's timing line", () => {
  it("one line per turn: the door's marks, the frames' and the service call's, in milliseconds", async () => {
    h.sendMessage.mockImplementation(async () => {
      const timer = currentTurnTimer()!;
      h.clock.t += 120;
      broadcast({
        type: "start",
        triggerMessageId: "m1",
        turnId: "turn-1",
        assistantMessageId: "m2",
      });
      h.clock.t += 300;
      timer.mark("is_sent");
      h.clock.t += 400;
      timer.mark("is_headers");
      h.clock.t += 50;
      broadcast({ type: "step", step: { name: "Assembling context..." } });
      h.clock.t += 1_000;
      broadcast({ type: "delta", content: "Bon" });
      h.clock.t += 100;
      broadcast({ type: "delta", content: "jour" });
      return {
        channelId: "chan-1",
        messageId: "m2",
        content: "Bonjour",
        entities: [],
        aiSteps: [],
        createdProposals: [],
      };
    });
    const body = await runTurn(true);
    expect(body).toContain("Bon");

    expect(h.lines).toHaveLength(1);
    const [fields, message] = h.lines[0]!;
    expect(message).toBe("chat turn timing");
    expect(fields).toEqual({
      door: "app",
      outcome: "completed",
      turnId: "turn-1",
      channelId: "chan-1",
      ms: {
        request_received: 0,
        checks_done: 0,
        start_frame: 120,
        is_sent: 420,
        is_headers: 820,
        first_step: 870,
        first_word: 1_870,
        last_word: 1_970,
        stored: 1_970,
      },
    });
    // Nothing from the question or the answer is in the line.
    expect(JSON.stringify(fields)).not.toMatch(/Bonjour|Assembling/);
  });

  it("a failed turn still writes its line, with the marks it reached", async () => {
    h.sendMessage.mockImplementation(async () => {
      h.clock.t += 40;
      throw new Error("The model is down");
    });
    await runTurn(false);
    expect(h.lines).toHaveLength(1);
    expect(h.lines[0]![0]).toEqual({
      door: "person",
      outcome: "failed",
      ms: { request_received: 0, checks_done: 0, stored: 40 },
    });
  });
});
