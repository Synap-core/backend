/**
 * The host's side of `chat.send` (frame contract 34): a frame's message is
 * sent as the person in THE PAGE's channel, and its turn relayed back event
 * by event, ending with one `done` or one `failed`.
 */
import { describe, expect, it, vi } from "vitest";
import type { FrameTurnHostMessage } from "@synap-core/types/cell-bridge";
import {
  createFrameTurnRelay,
  type FrameTurnDoors,
  type FrameTurnSend,
} from "./frame-turn-relay";

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const KEY = "req-1";

/** As `encodeAiSdkUiMessageStreamFrame` writes one turn event. */
const sse = (data: Record<string, unknown>) =>
  `data: ${JSON.stringify({ type: "data-synap-turn", id: "e", data })}\n\n`;
const ev = (
  type: string,
  seq: number,
  extra: Record<string, unknown> = {}
) => ({
  type,
  seq,
  turnId: "t1",
  channelId: CHANNEL,
  ...extra,
});

function streamOf(chunks: string[]): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(enc.encode(chunk));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
}

function harness(doors: Partial<FrameTurnDoors>) {
  const posted: FrameTurnHostMessage[] = [];
  const sent: FrameTurnSend[] = [];
  const onEnd = vi.fn();
  const relay = createFrameTurnRelay({
    channelId: CHANNEL,
    post: (m) => posted.push(m),
    onEnd,
    send: async (input, signal) => {
      sent.push(input);
      return doors.send
        ? doors.send(input, signal)
        : streamOf([sse(ev("start", 0)), sse(ev("complete", 1))]);
    },
    replay: doors.replay ?? (async () => new Response(null, { status: 404 })),
    cancel: doors.cancel ?? (async () => undefined),
  });
  const settled = () => new Promise((r) => setTimeout(r, 20));
  return { relay, posted, sent, onEnd, settled };
}

const send = (text = "Hello", clientRequestId = KEY) => ({
  type: "synap:turn:send",
  v: 1,
  clientRequestId,
  text,
});

describe("the turn relay", () => {
  it("ignores another protocol's message", () => {
    const { relay } = harness({});
    expect(relay.receive({ type: "synap:query", id: "q" })).toBe(false);
  });

  it("sends in the PAGE's channel, as the person's door takes it, and relays every event then done", async () => {
    const { relay, posted, sent, settled } = harness({
      send: async () =>
        streamOf([
          sse(ev("start", 0)),
          sse(ev("delta", 1, { content: "Hi" })),
          sse(ev("complete", 2)),
          "data: [DONE]\n\n",
        ]),
    });
    expect(relay.receive({ ...send(), channelId: "a-frame-word" })).toBe(true);
    await settled();
    expect(sent).toEqual([
      { channelId: CHANNEL, content: "Hello", clientRequestId: KEY },
    ]);
    expect(
      posted.map((m) => (m.type === "synap:turn:event" ? m.event.type : m.type))
    ).toEqual(["start", "delta", "complete", "synap:turn:done"]);
    expect(posted.every((m) => m.clientRequestId === KEY)).toBe(true);
  });

  it("answers a second send while one runs with busy, and runs nothing", async () => {
    let release!: () => void;
    const { relay, posted, sent, settled } = harness({
      send: () =>
        new Promise<Response>((r) => {
          release = () =>
            r(streamOf([sse(ev("start", 0)), sse(ev("complete", 1))]));
        }),
    });
    relay.receive(send("one", "k1"));
    await settled();
    relay.receive(send("two", "k2"));
    expect(posted).toContainEqual({
      type: "synap:turn:failed",
      v: 1,
      clientRequestId: "k2",
      reason: "busy",
    });
    release();
    await settled();
    expect(sent).toHaveLength(1);
  });

  it("says why the pod refused, with its words", async () => {
    const { relay, posted, settled } = harness({
      send: async () =>
        new Response(JSON.stringify({ error: "Not a member of this room" }), {
          status: 403,
        }),
    });
    relay.receive(send());
    await settled();
    expect(posted).toEqual([
      {
        type: "synap:turn:failed",
        v: 1,
        clientRequestId: KEY,
        reason: "no-access",
        message: "Not a member of this room",
      },
    ]);
  });

  it("a pod it could not reach is a network failure", async () => {
    const { relay, posted, settled } = harness({
      send: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    relay.receive(send());
    await settled();
    expect(posted).toEqual([
      {
        type: "synap:turn:failed",
        v: 1,
        clientRequestId: KEY,
        reason: "network",
      },
    ]);
  });

  it("a stream that stops early is read once from the journal, never twice the same event", async () => {
    const replay = vi.fn(async () =>
      streamOf([
        sse(ev("delta", 1, { content: "Hi" })),
        sse(ev("delta", 2)),
        sse(ev("complete", 3)),
      ])
    );
    const { relay, posted, settled } = harness({
      send: async () =>
        streamOf([sse(ev("start", 0)), sse(ev("delta", 1, { content: "Hi" }))]),
      replay,
    });
    relay.receive(send());
    await settled();
    expect(replay).toHaveBeenCalledWith("t1", 1, expect.anything());
    const seqs = posted.flatMap((m) =>
      m.type === "synap:turn:event" ? [m.event.seq] : []
    );
    expect(seqs).toEqual([0, 1, 2, 3]);
    expect(posted.at(-1)?.type).toBe("synap:turn:done");
  });

  it("a stream that stops early and cannot be read again is said interrupted", async () => {
    const { relay, posted, settled } = harness({
      send: async () => streamOf([sse(ev("start", 0))]),
    });
    relay.receive(send());
    await settled();
    expect(posted.at(-1)).toEqual({
      type: "synap:turn:failed",
      v: 1,
      clientRequestId: KEY,
      reason: "interrupted",
    });
  });

  it("a cancel of the running turn asks the pod to stop it", async () => {
    let more!: (chunk: string) => void;
    let close!: () => void;
    const enc = new TextEncoder();
    const cancel = vi.fn(async () => undefined);
    const { relay, posted, settled } = harness({
      send: async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(enc.encode(sse(ev("start", 0))));
              more = (chunk) => c.enqueue(enc.encode(chunk));
              close = () => c.close();
            },
          }),
          { status: 200 }
        ),
      cancel,
    });
    relay.receive(send());
    await settled();
    relay.receive({ type: "synap:turn:cancel", v: 1, clientRequestId: KEY });
    expect(cancel).toHaveBeenCalledWith("t1");
    more(sse(ev("error", 1, { message: "Cancelled" })));
    close();
    await settled();
    expect(posted.at(-1)?.type).toBe("synap:turn:done");
  });

  it("a malformed message ends the relay: said, never dropped in silence", async () => {
    const { relay, onEnd, sent, settled } = harness({});
    expect(
      relay.receive({
        type: "synap:turn:send",
        v: 1,
        clientRequestId: KEY,
        text: "",
      })
    ).toBe(true);
    expect(onEnd).toHaveBeenCalledWith({
      reason: "violation",
      violation: expect.stringContaining("text"),
    });
    relay.receive(send());
    await settled();
    expect(sent).toHaveLength(0);
  });
});
