/**
 * The console's needs-you reads kept live (`attention-live.ts`, decision
 * 9e1e17fb), driven through a fake socket.io socket.
 *
 * Rows, each ruling out a wrong outcome:
 *  - each of `notification:new`, `proposal:reviewed`, `focus_session:updated`
 *    refreshes `signals.count`, `signals.list` and `proposals.list` once
 *    (rules out "one of the four is missed", the browser's frozen-badge
 *    defect); another event refreshes nothing;
 *  - a burst folds into one leading and one trailing refresh a second
 *    (rules out "a refresh per push" and "the last push is dropped");
 *  - a push while one of the four reads is in flight waits for it, then
 *    refreshes once (rules out the restart-mid-read storm, finding 4d658ace);
 *  - a reconnect refreshes, the first connect does not;
 *  - every connect asks a FRESH presence ticket (`auth` is a function) and
 *    hands `{ userId, token }`; a failed or unusable ticket hands an empty
 *    auth (the pod refuses that attempt), never a throw;
 *  - a refused handshake is tried again later, after a FULL-jitter pause under
 *    a ceiling of 15 s doubling to 60 s (never under 1 s), back to the first
 *    ceiling once a connection held a minute (rules out "every tab retries
 *    at the same instant" and "the back-off never comes down"); a transport
 *    failure socket.io retries itself is left to it;
 *  - the pod closing the socket (its 10-minute max age; socket.io does not
 *    come back by itself) reconnects at once with a FRESH ticket; a pod that
 *    closes it again within a minute is asked on the back-off, never in a
 *    loop; a transport drop is left to socket.io;
 *  - stopping disconnects and refreshes nothing after.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ATTENTION_EVENTS,
  ATTENTION_READ_PATHS,
  ATTENTION_REFRESH_WINDOW_MS,
  ATTENTION_RETRY_CAP_MS,
  attentionRetryCeiling,
  attentionRetryDelay,
  startAttentionLive,
  type AttentionCaches,
  type AttentionSocket,
} from "./attention-live";

type AuthCallback = (data: Record<string, unknown>) => void;

class FakeSocket implements AttentionSocket {
  handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  active = true;
  connect = vi.fn();
  disconnect = vi.fn();
  on(event: string, listener: (...args: unknown[]) => void) {
    const list = this.handlers.get(event) ?? [];
    list.push(listener);
    this.handlers.set(event, list);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const l of this.handlers.get(event) ?? []) l(...args);
  }
}

function caches() {
  const count = vi.fn();
  const list = vi.fn();
  const byProject = vi.fn();
  const proposals = vi.fn();
  const bag: AttentionCaches = {
    signals: {
      count: { invalidate: count },
      list: { invalidate: list },
      countByProject: { invalidate: byProject },
    },
    proposals: { list: { invalidate: proposals } },
  };
  /** How many times each of the four reads was refreshed. */
  const refreshed = () => [
    count.mock.calls.length,
    list.mock.calls.length,
    byProject.mock.calls.length,
    proposals.mock.calls.length,
  ];
  return { bag, refreshed };
}

/** The jitter draw the tests pin (the top of each window, unless a test says). */
const TOP = () => 0.999_999;

async function start(
  askTicket: () => Promise<unknown> = async () => ({
    ticket: "synap_pt_abc",
    userId: "person-1",
  }),
  random: () => number = TOP
) {
  const socket = new FakeSocket();
  const c = caches();
  let auth: ((cb: AuthCallback) => void) | null = null;
  const ask = vi.fn(askTicket);
  const stop = startAttentionLive({
    askTicket: ask,
    caches: c.bag,
    random,
    open: (a) => {
      auth = a;
      return socket;
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  return { socket, ...c, stop, ask, auth: () => auth! };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("startAttentionLive", () => {
  it("opens the socket and connects it once wired", async () => {
    const { socket } = await start();
    expect(socket.connect).toHaveBeenCalledTimes(1);
    for (const event of ATTENTION_EVENTS)
      expect(socket.handlers.has(event), event).toBe(true);
  });

  it.each(ATTENTION_EVENTS)(
    "%s refreshes the four needs-you reads once",
    async (event) => {
      const { socket, refreshed } = await start();
      socket.emit(event, { any: "payload" });
      expect(refreshed()).toEqual([1, 1, 1, 1]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(refreshed()).toEqual([1, 1, 1, 1]);
    }
  );

  it("CONTROL: another event refreshes nothing", async () => {
    const { socket, refreshed } = await start();
    socket.emit("chat:message", {});
    socket.emit("presence:init", {});
    expect(refreshed()).toEqual([0, 0, 0, 0]);
  });

  it("a burst folds into one leading and one trailing refresh a window", async () => {
    const { socket, refreshed } = await start();
    for (let i = 0; i < 5; i++) socket.emit("notification:new", {});
    socket.emit("focus_session:updated", {});
    expect(refreshed()).toEqual([1, 1, 1, 1]);
    await vi.advanceTimersByTimeAsync(ATTENTION_REFRESH_WINDOW_MS - 1);
    expect(refreshed()).toEqual([1, 1, 1, 1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(refreshed()).toEqual([2, 2, 2, 2]);
    await vi.advanceTimersByTimeAsync(ATTENTION_REFRESH_WINDOW_MS * 2);
    expect(refreshed()).toEqual([2, 2, 2, 2]);
    // A later push, after the window: at once again.
    socket.emit("proposal:reviewed", {});
    expect(refreshed()).toEqual([3, 3, 3, 3]);
  });

  it("a push while a read is in flight waits for it, then refreshes once", async () => {
    const socket = new FakeSocket();
    const c = caches();
    let reading = false;
    const stop = startAttentionLive({
      askTicket: async () => ({ ticket: "synap_pt_abc", userId: "person-1" }),
      caches: c.bag,
      random: TOP,
      busy: () => reading,
      open: () => socket,
    });
    await vi.advanceTimersByTimeAsync(0);
    socket.emit("notification:new", {});
    expect(c.refreshed()).toEqual([1, 1, 1, 1]);
    reading = true; // the refresh started the reads, slower than a window
    socket.emit("focus_session:updated", {});
    // Still reading when the window ends, twice: the refresh keeps waiting.
    await vi.advanceTimersByTimeAsync(ATTENTION_REFRESH_WINDOW_MS * 2);
    expect(c.refreshed()).toEqual([1, 1, 1, 1]);
    reading = false;
    await vi.advanceTimersByTimeAsync(ATTENTION_REFRESH_WINDOW_MS);
    expect(c.refreshed()).toEqual([2, 2, 2, 2]);
    stop();
  });

  it("the in-flight check names the four reads it refreshes", () => {
    const { bag } = caches();
    expect(
      ATTENTION_READ_PATHS.map(
        ([router, proc]) =>
          typeof (bag as unknown as Record<string, Record<string, unknown>>)[
            router
          ]?.[proc]
      )
    ).toEqual(["object", "object", "object", "object"]);
    expect(ATTENTION_READ_PATHS).toHaveLength(4);
  });

  it("a reconnect refreshes; the first connect does not", async () => {
    const { socket, refreshed } = await start();
    socket.emit("connect");
    expect(refreshed()).toEqual([0, 0, 0, 0]);
    socket.emit("disconnect", "transport close");
    socket.emit("connect");
    expect(refreshed()).toEqual([1, 1, 1, 1]);
  });

  it("every connect asks a fresh ticket and hands { userId, token }", async () => {
    const { auth, ask } = await start();
    const first = vi.fn();
    const second = vi.fn();
    auth()(first);
    auth()(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenCalledWith({
      userId: "person-1",
      token: "synap_pt_abc",
    });
    expect(second).toHaveBeenCalledWith({
      userId: "person-1",
      token: "synap_pt_abc",
    });
  });

  it("a failed or unusable ticket hands an empty auth, never a throw", async () => {
    for (const askTicket of [
      async () => {
        throw new Error("TOO_MANY_REQUESTS");
      },
      async () => ({ ticket: "synap_rt_room", userId: "person-1" }),
      async () => null,
    ]) {
      const { auth } = await start(askTicket);
      const cb = vi.fn();
      auth()(cb);
      await vi.advanceTimersByTimeAsync(0);
      expect(cb).toHaveBeenCalledWith({});
    }
  });

  it("a refused handshake is tried again later; a transport failure is socket.io's", async () => {
    const { socket } = await start();
    expect(socket.connect).toHaveBeenCalledTimes(1);
    // Transport failure: socket.io is still retrying by itself.
    socket.emit("connect_error", new Error("xhr poll error"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    // The pod refused the handshake: socket.io stops; we ask again later.
    socket.active = false;
    socket.emit("connect_error", new Error("Realtime auth: invalid session"));
    await vi.advanceTimersByTimeAsync(attentionRetryDelay(0, TOP) - 1);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.connect).toHaveBeenCalledTimes(2);
    socket.emit("connect_error", new Error("refused again"));
    await vi.advanceTimersByTimeAsync(attentionRetryDelay(1, TOP));
    expect(socket.connect).toHaveBeenCalledTimes(3);
  });

  it("the ceiling doubles from 15 s and stops at 60 s", () => {
    expect([0, 1, 2, 3, 20].map(attentionRetryCeiling)).toEqual([
      15_000, 30_000, 60_000, 60_000, 60_000,
    ]);
    expect(ATTENTION_RETRY_CAP_MS).toBe(60_000);
  });

  it("full jitter: the pause is a draw under the ceiling, never under 1 s", () => {
    expect(attentionRetryDelay(1, () => 0.5)).toBe(15_000);
    expect(attentionRetryDelay(2, () => 0.25)).toBe(15_000);
    expect(attentionRetryDelay(5, TOP)).toBeLessThan(60_000);
    expect(attentionRetryDelay(0, () => 0)).toBe(1_000);
  });

  it("two tabs refused at the same instant retry at different times", async () => {
    const early = await start(undefined, () => 0.1);
    const late = await start(undefined, () => 0.9);
    for (const t of [early, late]) {
      t.socket.active = false;
      t.socket.emit("connect_error", new Error("Realtime auth: busy"));
    }
    // 0.1 × 15 s = 1.5 s; 0.9 × 15 s = 13.5 s.
    await vi.advanceTimersByTimeAsync(1_500);
    expect(early.socket.connect).toHaveBeenCalledTimes(2);
    expect(late.socket.connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(late.socket.connect).toHaveBeenCalledTimes(2);
  });

  it("a pod refusing over and over is asked at least once a minute", async () => {
    const { socket } = await start();
    socket.active = false;
    for (let i = 0; i < 8; i++) {
      socket.emit("connect_error", new Error("Realtime auth: busy"));
      await vi.advanceTimersByTimeAsync(ATTENTION_RETRY_CAP_MS);
      expect(socket.connect).toHaveBeenCalledTimes(2 + i);
    }
  });

  it("a connection that held a minute starts the back-off over", async () => {
    const { socket } = await start();
    socket.active = false;
    // Three refusals: the next ceiling would be 60 s.
    for (let i = 0; i < 3; i++) {
      socket.emit("connect_error", new Error("Realtime auth: busy"));
      await vi.advanceTimersByTimeAsync(ATTENTION_RETRY_CAP_MS);
    }
    expect(socket.connect).toHaveBeenCalledTimes(4);
    // Then it connects and holds; a transport drop, then a refusal.
    socket.emit("connect");
    await vi.advanceTimersByTimeAsync(61_000);
    socket.emit("disconnect", "transport close");
    socket.emit("connect_error", new Error("Realtime auth: busy"));
    // Back at the first ceiling (15 s), not the 60 s it had reached.
    await vi.advanceTimersByTimeAsync(attentionRetryDelay(0, TOP));
    expect(socket.connect).toHaveBeenCalledTimes(5);
  });

  it("reconnects at once with a FRESH ticket after the pod closes the socket at its max age", async () => {
    let n = 0;
    const { socket, auth, ask, refreshed } = await start(async () => ({
      ticket: `synap_pt_${++n}`,
      userId: "person-1",
    }));
    // From here, socket.io's connect calls `auth` (as it does on each attempt).
    const handshakes: Record<string, unknown>[] = [];
    socket.connect.mockImplementation(() =>
      auth()((d) => {
        handshakes.push(d);
      })
    );
    socket.emit("connect");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    socket.emit("disconnect", "io server disconnect");
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.connect).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(handshakes).toEqual([{ userId: "person-1", token: "synap_pt_1" }]);
    // Back: what changed meanwhile is refreshed once.
    socket.emit("connect");
    expect(refreshed()).toEqual([1, 1, 1, 1]);
    // The next max age: another fresh ticket, never the spent one.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    socket.emit("disconnect", "io server disconnect");
    await vi.advanceTimersByTimeAsync(0);
    expect(handshakes.at(-1)).toEqual({
      userId: "person-1",
      token: "synap_pt_2",
    });
  });

  it("a pod that closes the socket again within a minute is asked on the back-off, never in a loop", async () => {
    const { socket } = await start();
    socket.emit("connect");
    await vi.advanceTimersByTimeAsync(5_000);
    socket.emit("disconnect", "io server disconnect");
    await vi.advanceTimersByTimeAsync(attentionRetryDelay(0, TOP) - 1);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.connect).toHaveBeenCalledTimes(2);
  });

  it("CONTROL: a transport drop is left to socket.io's own reconnection", async () => {
    const { socket } = await start();
    socket.emit("connect");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    socket.emit("disconnect", "transport close");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(socket.connect).toHaveBeenCalledTimes(1);
  });

  it("stopping disconnects, and nothing refreshes after", async () => {
    const { socket, refreshed, stop } = await start();
    socket.emit("notification:new", {});
    socket.emit("notification:new", {});
    stop();
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    socket.emit("notification:new", {});
    expect(refreshed()).toEqual([1, 1, 1, 1]);
  });
});
