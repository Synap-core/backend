/**
 * A chat turn on the Synap-native doors runs to its end when the app goes away (a person closed the page mid-answer),
 * and its answer is kept: what is asserted is what the AI service's stream sees and what the turn's finish hook gets.
 *  - `keepRunningWhenClientGoes`: the client cancels after the first frame; the upstream is still read to its last
 *    frame (never cancelled), the answer collected from every frame, the turn finished `completed` after `beforeFinish`.
 *  - without it (the OpenAI-compatible doors): the client's cancel cancels the upstream, the turn is finished `failed`.
 *  - the reply collector joins streamed pieces split anywhere, falls back to the `complete` frame's whole text, and
 *    marks an answer that never completed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return { finish: vi.fn() };
});

vi.mock("./chat-turn-store.js", () => ({
  createOrGetChatTurnWithUserMessage: vi.fn(),
  finishChatTurn: (...a: unknown[]) => spies.finish(...a),
}));

const { wrapUpstreamStreamWithTurnLifecycle } =
  await import("./external-durable-turn.js");
const { createSseReplyCollector } = await import("./sse-reply-collector.js");

const enc = new TextEncoder();
const frame = (f: unknown) => `data: ${JSON.stringify(f)}\n\n`;

/** An upstream that hands out its chunks one read at a time and records whether it was cancelled. */
function upstreamOf(chunks: string[]) {
  const seen = { pulled: 0, cancelled: false };
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((r) => setTimeout(r, 5));
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      seen.pulled++;
      controller.enqueue(enc.encode(chunks[i++]!));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { stream, seen };
}

const ANSWER = [
  frame({ type: "content", content: "Hel" }),
  frame({ type: "content", content: "lo" }),
  frame({ type: "complete", data: { content: "Hello" } }),
];

async function untilFinished() {
  for (let t = 0; t < 100 && spies.finish.mock.calls.length === 0; t++)
    await new Promise((r) => setTimeout(r, 10));
}

beforeEach(() => {
  spies.finish.mockReset().mockResolvedValue(undefined);
});

describe("a chat turn whose client goes away", () => {
  it("keepRunningWhenClientGoes: the upstream is read to its end and the answer kept before the turn finishes", async () => {
    const { stream: upstream, seen } = upstreamOf(ANSWER);
    const reply = createSseReplyCollector();
    const kept: { text: string; completed: boolean }[] = [];
    const body = wrapUpstreamStreamWithTurnLifecycle({
      upstream,
      turnId: "turn-1",
      leadingSseFrame: frame({
        type: "turn",
        turnId: "turn-1",
        channelId: "ch",
      }),
      keepRunningWhenClientGoes: true,
      onChunk: reply.feed,
      beforeFinish: async () => {
        kept.push(reply.result());
      },
    });
    const reader = body.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"channelId":"ch"');
    // The person closes the page.
    await reader.cancel();
    await untilFinished();
    expect(seen.cancelled).toBe(false);
    expect(seen.pulled).toBe(ANSWER.length);
    expect(kept).toEqual([{ text: "Hello", completed: true }]);
    expect(spies.finish).toHaveBeenCalledWith({
      turnId: "turn-1",
      status: "completed",
      error: undefined,
    });
  });

  it("without it: the client's cancel cancels the upstream and fails the turn", async () => {
    const { stream: upstream, seen } = upstreamOf(ANSWER);
    const beforeFinish = vi.fn(async () => undefined);
    const body = wrapUpstreamStreamWithTurnLifecycle({
      upstream,
      turnId: "turn-2",
      beforeFinish,
    });
    const reader = body.getReader();
    await reader.read();
    await reader.cancel();
    await untilFinished();
    expect(seen.cancelled).toBe(true);
    expect(seen.pulled).toBeLessThan(ANSWER.length);
    expect(spies.finish).toHaveBeenCalledWith({
      turnId: "turn-2",
      status: "failed",
      error: "client disconnected",
    });
  });

  it("a client that reads to the end gets every byte, then the answer is kept", async () => {
    const { stream: upstream } = upstreamOf(ANSWER);
    const reply = createSseReplyCollector();
    const kept: string[] = [];
    const body = wrapUpstreamStreamWithTurnLifecycle({
      upstream,
      turnId: "turn-3",
      keepRunningWhenClientGoes: true,
      onChunk: reply.feed,
      beforeFinish: async () => {
        kept.push(reply.result().text);
      },
    });
    const text = await new Response(body).text();
    expect(text).toBe(ANSWER.join(""));
    await untilFinished();
    expect(kept).toEqual(["Hello"]);
  });
});

describe("the reply collector", () => {
  const feedAll = (chunks: string[]) => {
    const r = createSseReplyCollector();
    for (const c of chunks) r.feed(enc.encode(c));
    return r.result();
  };

  it("joins streamed pieces split anywhere, even inside a frame", () => {
    const all = ANSWER.join("");
    expect(feedAll([all.slice(0, 7), all.slice(7, 40), all.slice(40)])).toEqual(
      { text: "Hello", completed: true }
    );
  });

  it("uses the complete frame's text when no piece was streamed", () => {
    expect(
      feedAll([
        frame({ type: "step", step: {} }),
        frame({ type: "complete", data: { content: "Whole" } }),
      ])
    ).toEqual({ text: "Whole", completed: true });
  });

  it("keeps an answer cut short, marked as not completed; skips what is not a JSON frame", () => {
    expect(
      feedAll([
        ": ping\n\n",
        "data: not json\n\n",
        frame({ type: "content", content: "Half" }),
        frame({ type: "error", error: "boom" }),
      ])
    ).toEqual({ text: "Half", completed: false });
  });
});
